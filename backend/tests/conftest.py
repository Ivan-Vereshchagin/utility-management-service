from io import BytesIO

import pypdfium2 as pdfium
import pytest
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject


@pytest.fixture
def pdf_document():
    """Создаёт небольшие PDF в памяти и освобождает их после проверки."""
    documents = []

    def create(blocks=(), rotation=0):
        writer = PdfWriter()
        page = writer.add_blank_page(width=600, height=800)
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
        buffer = BytesIO()
        writer.write(buffer)
        document = pdfium.PdfDocument(buffer.getvalue())
        documents.append(document)
        return document

    yield create

    for document in reversed(documents):
        document.close()
