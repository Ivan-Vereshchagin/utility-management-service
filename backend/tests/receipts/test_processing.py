from io import BytesIO
from types import SimpleNamespace

import pytest
from pypdf import PdfWriter

from app import receipts
from app.receipt_parser import ParsedServiceLine


SCANNED_TEXT = """Счет за октябрь 2026
Адрес: г. Примерный, ул. Жилая, д. 1
Начислено: 150.00
Виды услуг
Холодное водоснабжение
куб.м
10.00
30.00
0.00
0.00
30.00
Горячее водоснабжение
куб.м
40.00
120.00
0.00
0.00
120.00
Итого:
150.00
"""


def upload(client, content):
    return client.post("/receipts/inspect-pdf", files={"file": ("sample.pdf", content, "application/pdf")})


def stub_recognition(monkeypatch, *, text=SCANNED_TEXT, lines=None, rotation=90):
    def recognize(document, index):
        return receipts.RecognizedPage(text, 5, 20, rotation, lines)

    monkeypatch.setattr(receipts, "recognize_page", recognize)


def test_scanned_document_returns_rotation_fields_categories_and_timings(authorized_client, pdf_bytes, monkeypatch):
    stub_recognition(monkeypatch)
    response = upload(authorized_client, pdf_bytes())
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ocr_used"
    assert body["pages"] == [{"number": 1, "text": SCANNED_TEXT, "source": "ocr", "rotation": 90}]
    assert body["timings_ms"]["rendering"] == 5
    assert body["timings_ms"]["recognition"] == 20
    assert body["parsed"]["address"] == "г. Примерный, ул. Жилая, д. 1"
    assert body["parsed"]["period_start"] == "2026-10-01"
    assert body["parsed"]["period_end"] == "2026-10-31"
    assert body["parsed"]["total_amount"] == "150.00"
    assert body["parsed"]["category_totals"]["cold_water"] == "30.00"
    assert body["parsed"]["category_totals"]["hot_water"] == "120.00"
    assert body["parsed"]["unallocated_amount"] == "0.00"


def test_mixed_document_keeps_embedded_text_and_recognizes_only_scanned_page(authorized_client, pdf_bytes, monkeypatch):
    seen = []

    def recognize(document, index):
        seen.append(index)
        return receipts.RecognizedPage(SCANNED_TEXT, 5, 20, 0, None)

    monkeypatch.setattr(receipts, "recognize_page", recognize)
    writer = PdfWriter()
    writer.append(BytesIO(pdf_bytes([("Invoice", 100, 500)])))
    writer.append(BytesIO(pdf_bytes()))
    buffer = BytesIO()
    writer.write(buffer)
    response = upload(authorized_client, buffer.getvalue())
    assert response.status_code == 200
    body = response.json()
    assert seen == [1]
    assert body["page_count"] == 2
    assert [page["source"] for page in body["pages"]] == ["embedded", "ocr"]
    assert body["status"] == "ocr_used"
    assert body["parsed"]["total_amount"] == "150.00"
    assert len(body["parsed"]["lines"]) == 2


def test_geometric_lines_are_used_when_plain_text_has_no_parseable_table(authorized_client, pdf_bytes, monkeypatch):
    lines = [ParsedServiceLine(service_type_code="heating", description="Отопление", amount="150.00")]
    stub_recognition(monkeypatch, text="Начислено: 150.00", lines=lines)
    response = upload(authorized_client, pdf_bytes())
    assert response.status_code == 200
    parsed = response.json()["parsed"]
    assert parsed["lines"] == [line.model_dump() for line in lines]
    assert parsed["category_totals"]["heating"] == "150.00"
    assert parsed["unallocated_amount"] == "0.00"


def test_geometric_lines_from_multiple_pages_are_combined_once(authorized_client, pdf_bytes, monkeypatch):
    def recognize(document, index):
        amount = ["30.00", "20.00"][index]
        text = "Начислено: 100.00" if index == 0 else "Продолжение таблицы"
        lines = [ParsedServiceLine(service_type_code="heating", description="Отопление", amount=amount)]
        return receipts.RecognizedPage(text, 5, 20, 0, lines)

    monkeypatch.setattr(receipts, "recognize_page", recognize)
    response = upload(authorized_client, pdf_bytes(page_count=2))
    assert response.status_code == 200
    parsed = response.json()["parsed"]
    assert parsed["category_totals"]["heating"] == "50.00"
    assert parsed["unallocated_amount"] == "50.00"
    assert len(parsed["lines"]) == 2


def test_empty_ocr_output_has_needs_ocr_status(authorized_client, pdf_bytes, monkeypatch):
    monkeypatch.setattr(receipts, "upright_image", lambda engine, image: (image, 0))
    monkeypatch.setattr(receipts, "_ocr_engine", lambda *args, **kwargs: SimpleNamespace(txts=(), boxes=None))
    response = upload(authorized_client, pdf_bytes())
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "needs_ocr"
    assert body["pages"][0]["text"] == ""
    assert body["parsed"]["total_amount"] is None
    assert body["parsed"]["lines"] == []


@pytest.mark.parametrize("error_type", [RuntimeError, TimeoutError])
def test_ocr_runtime_failure_returns_service_unavailable(authorized_client, pdf_bytes, monkeypatch, error_type):
    def fail(*args, **kwargs):
        raise error_type("internal-ocr-error-not-for-client")

    monkeypatch.setattr(receipts, "upright_image", lambda engine, image: (image, 0))
    monkeypatch.setattr(receipts, "_ocr_engine", fail)
    response = upload(authorized_client, pdf_bytes())
    assert response.status_code == 503
    assert response.json()["detail"] == "Не удалось распознать страницу PDF"
    assert "internal-ocr-error-not-for-client" not in response.text


def test_ocr_initialization_failure_returns_service_unavailable(authorized_client, pdf_bytes, monkeypatch):
    def fail(*args, **kwargs):
        raise RuntimeError("model-unavailable")

    monkeypatch.setattr(receipts, "RapidOCR", fail)
    response = upload(authorized_client, pdf_bytes())
    assert response.status_code == 503
    assert response.json()["detail"] == "Не удалось распознать страницу PDF"


def test_oversized_page_is_rejected_before_rendering_or_ocr(authorized_client, pdf_bytes):
    response = upload(authorized_client, pdf_bytes(page_size=(2000, 2000)))
    assert response.status_code == 422
    assert response.json()["detail"] == "Страница PDF слишком велика для распознавания"


def test_native_pdf_layout_failure_returns_validation_error(authorized_client, pdf_bytes, monkeypatch):
    def fail(*args, **kwargs):
        raise receipts.pdfium.PdfiumError("invalid-page-data")

    monkeypatch.setattr(receipts, "embedded_text_layout", fail)
    response = upload(authorized_client, pdf_bytes([("Invoice", 100, 500)]))
    assert response.status_code == 422
    assert response.json()["detail"] == "Не удалось прочитать PDF"


def test_long_embedded_text_is_truncated_at_global_limit(authorized_client, pdf_bytes):
    text = "x" * (receipts.MAX_TEXT_CHARS + 100)
    response = upload(authorized_client, pdf_bytes([(text, 10, 500)]))
    assert response.status_code == 200
    body = response.json()
    assert body["truncated"] is True
    assert len(body["pages"][0]["text"]) == receipts.MAX_TEXT_CHARS


def test_truncated_ocr_does_not_keep_lines_from_unreturned_text(authorized_client, pdf_bytes, monkeypatch):
    text = "Начислено: 100.00\n" + "x" * receipts.MAX_TEXT_CHARS
    lines = [ParsedServiceLine(service_type_code="heating", description="Невидимая строка", amount="100.00")]
    stub_recognition(monkeypatch, text=text, lines=lines)
    response = upload(authorized_client, pdf_bytes())
    assert response.status_code == 200
    body = response.json()
    assert body["truncated"] is True
    assert len(body["pages"][0]["text"]) == receipts.MAX_TEXT_CHARS
    assert body["parsed"]["lines"] == []
    assert body["parsed"]["unallocated_amount"] == "100.00"


def test_reaching_text_limit_skips_remaining_pages(authorized_client, pdf_bytes, monkeypatch):
    seen = []

    def recognize(document, index):
        seen.append(index)
        return receipts.RecognizedPage("x" * receipts.MAX_TEXT_CHARS, 5, 20, 0, None)

    monkeypatch.setattr(receipts, "recognize_page", recognize)
    response = upload(authorized_client, pdf_bytes(page_count=3))
    assert response.status_code == 200
    body = response.json()
    assert body["page_count"] == 3
    assert body["truncated"] is True
    assert len(body["pages"]) == 1
    assert seen == [0]
