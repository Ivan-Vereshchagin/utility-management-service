from io import BytesIO

import pypdfium2 as pdfium
import pytest
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject


@pytest.fixture
def pdf_bytes():
    """Создаёт PDF в памяти без исходных пользовательских документов."""
    def create(blocks=(), rotation=0, *, page_count=1, password=None, page_size=(600, 800), padding=0):
        writer = PdfWriter()
        for _ in range(page_count):
            page = writer.add_blank_page(width=page_size[0], height=page_size[1])
            page[NameObject("/Resources")] = DictionaryObject({
                NameObject("/Font"): DictionaryObject({
                    NameObject("/F1"): writer._add_object(DictionaryObject({
                        NameObject("/Type"): NameObject("/Font"),
                        NameObject("/Subtype"): NameObject("/Type1"),
                        NameObject("/BaseFont"): NameObject("/Helvetica"),
                    })),
                }),
            })
            commands = []
            for text, x, y in blocks:
                escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
                commands.append(f"BT /F1 10 Tf 1 0 0 1 {x} {y} Tm ({escaped}) Tj ET")
            content = DecodedStreamObject()
            content.set_data("\n".join(commands).encode("ascii"))
            page[NameObject("/Contents")] = writer._add_object(content)
            if rotation:
                page.rotate(rotation)
        if padding:
            writer.add_metadata({"/TestPadding": "x" * padding})
        if password is not None:
            writer.encrypt(password)
        buffer = BytesIO()
        writer.write(buffer)
        return buffer.getvalue()

    return create


@pytest.fixture
def pdf_document(pdf_bytes):
    """Освобождает созданные PDFium-документы после проверки."""
    documents = []

    def create(blocks=(), rotation=0):
        document = pdfium.PdfDocument(pdf_bytes(blocks, rotation))
        documents.append(document)
        return document

    yield create

    for document in reversed(documents):
        document.close()
