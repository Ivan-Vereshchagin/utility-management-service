import logging
from dataclasses import dataclass
from io import BytesIO
from threading import Lock
from time import perf_counter
from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel
from pypdf import PdfReader
from pypdf.errors import PdfReadError
import pypdfium2 as pdfium
from rapidocr import ModelType, OCRVersion, RapidOCR

from app.auth import RegisterResponse, get_current_user
from app.receipt_layout import extract_address, extract_charge_lines, merge_service_names
from app.receipt_ocr import upright_image
from app.receipt_pdf import embedded_text_layout
from app.receipt_parser import ParsedReceipt, ParsedServiceLine, parse_receipt_text


router = APIRouter(prefix="/receipts", tags=["receipts"])
MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_PAGES = 10
MAX_TEXT_CHARS = 30_000
OCR_DPI = 200
MAX_OCR_PIXELS = 12_000_000
_ocr_lock = Lock()
_ocr_engine: RapidOCR | None = None
logger = logging.getLogger(__name__)


class PageText(BaseModel):
    number: int
    text: str
    source: Literal["embedded", "ocr"]
    rotation: int = 0


class PdfInspection(BaseModel):
    filename: str | None
    page_count: int
    pages: list[PageText]
    status: Literal["text_found", "ocr_used", "needs_ocr"]
    truncated: bool
    timings_ms: dict[str, int]
    parsed: ParsedReceipt


@dataclass
class RecognizedPage:
    text: str
    rendering_ms: int
    recognition_ms: int
    rotation: int
    lines: list[ParsedServiceLine] | None


def recognize_page(document: pdfium.PdfDocument, index: int) -> RecognizedPage:
    render_start = perf_counter()
    page = document[index]
    try:
        width, height = page.get_size()
        scale = OCR_DPI / 72
        if width * height * scale * scale > MAX_OCR_PIXELS:
            raise HTTPException(status_code=422, detail="Страница PDF слишком велика для распознавания")

        bitmap = page.render(scale=scale)
        try:
            image = bitmap.to_pil().copy()
        finally:
            bitmap.close()
    finally:
        page.close()
    render_ms = round((perf_counter() - render_start) * 1000)

    global _ocr_engine
    ocr_start = perf_counter()
    try:
        with _ocr_lock:
            if _ocr_engine is None:
                _ocr_engine = RapidOCR(
                    params={
                        "Rec.lang_type": "cyrillic",
                        "Rec.model_type": ModelType.MOBILE,
                        "Rec.ocr_version": OCRVersion.PPOCRV5,
                    }
                )
            image, rotation = upright_image(_ocr_engine, image)
            result = _ocr_engine(image, use_det=True, use_cls=True, use_rec=True)
    except Exception as exc:
        logger.exception("Не удалось распознать страницу PDF")
        raise HTTPException(status_code=503, detail="Не удалось распознать страницу PDF") from exc
    ocr_ms = round((perf_counter() - ocr_start) * 1000)
    texts = result.txts or ()
    lines = None
    if result.boxes is not None:
        lines = extract_charge_lines(texts, result.boxes.tolist())
        texts = merge_service_names(texts, result.boxes.tolist())
    return RecognizedPage("\n".join(texts), render_ms, ocr_ms, rotation, lines)


@router.post("/inspect-pdf", response_model=PdfInspection)
def inspect_pdf(
    file: UploadFile = File(...),
    _current_user: RegisterResponse = Depends(get_current_user),
) -> PdfInspection:
    """Извлекает текст PDF для проверки формата квитанции без сохранения файла."""
    request_start = perf_counter()
    content = file.file.read(MAX_FILE_BYTES + 1)
    if len(content) > MAX_FILE_BYTES:
        raise HTTPException(status_code=413, detail="PDF больше 10 МБ")
    if b"%PDF-" not in content[:1024]:
        raise HTTPException(status_code=422, detail="Загрузите PDF-файл")

    try:
        reader = PdfReader(BytesIO(content), strict=False)
        if reader.is_encrypted:
            raise HTTPException(status_code=422, detail="PDF защищён паролем")
        page_count = len(reader.pages)
        if page_count == 0 or page_count > MAX_PAGES:
            raise HTTPException(status_code=422, detail="PDF должен содержать от 1 до 10 страниц")

        pages: list[PageText] = []
        remaining = MAX_TEXT_CHARS
        truncated = False
        extraction_ms = 0
        rendering_ms = 0
        recognition_ms = 0
        service_lines: list[ParsedServiceLine] = []
        layout_address = None
        pdfium_document: pdfium.PdfDocument | None = None
        try:
            for number, page in enumerate(reader.pages, start=1):
                if remaining == 0:
                    truncated = True
                    break
                extraction_start = perf_counter()
                text = page.extract_text() or ""
                extraction_ms += round((perf_counter() - extraction_start) * 1000)
                source: Literal["embedded", "ocr"] = "embedded"
                rotation = 0
                layout_lines = None
                page_address = None
                if not text.strip():
                    if pdfium_document is None:
                        pdfium_document = pdfium.PdfDocument(content)
                    recognized = recognize_page(pdfium_document, number - 1)
                    text = recognized.text
                    rotation = recognized.rotation
                    layout_lines = recognized.lines
                    rendering_ms += recognized.rendering_ms
                    recognition_ms += recognized.recognition_ms
                    source = "ocr"
                else:
                    layout_start = perf_counter()
                    if pdfium_document is None:
                        pdfium_document = pdfium.PdfDocument(content)
                    layout_texts, layout_boxes = embedded_text_layout(pdfium_document, number - 1)
                    layout_lines = extract_charge_lines(layout_texts, layout_boxes)
                    if layout_address is None:
                        page_address = extract_address(layout_texts, layout_boxes)
                    extraction_ms += round((perf_counter() - layout_start) * 1000)
                if len(text) > remaining:
                    text = text[:remaining]
                    truncated = True
                    layout_lines = None
                    page_address = None
                layout_address = layout_address or page_address
                service_lines.extend(layout_lines if layout_lines is not None else parse_receipt_text(text).lines)
                pages.append(PageText(number=number, text=text, source=source, rotation=rotation))
                remaining -= len(text)
        finally:
            if pdfium_document is not None:
                pdfium_document.close()
    except HTTPException:
        raise
    except (PdfReadError, pdfium.PdfiumError, ValueError, TypeError, OSError) as exc:
        raise HTTPException(status_code=422, detail="Не удалось прочитать PDF") from exc

    parsed = parse_receipt_text("\n".join(page.text for page in pages), service_lines=service_lines)
    if parsed.address is None:
        parsed.address = layout_address
    total_ms = round((perf_counter() - request_start) * 1000)
    return PdfInspection(
        filename=file.filename,
        page_count=page_count,
        pages=pages,
        status=(
            "needs_ocr" if not any(page.text.strip() for page in pages)
            else "ocr_used" if any(page.source == "ocr" for page in pages)
            else "text_found"
        ),
        truncated=truncated,
        timings_ms={
            "text_extraction": extraction_ms,
            "rendering": rendering_ms,
            "recognition": recognition_ms,
            "total": total_ms,
        },
        parsed=parsed,
    )
