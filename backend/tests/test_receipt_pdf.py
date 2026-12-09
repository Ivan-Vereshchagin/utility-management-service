from decimal import Decimal

import pytest

from app.receipt_parser import decimal_from_line
from app.receipt_pdf import embedded_text_layout


def test_fragments_form_one_amount_but_neighboring_cells_stay_separate(pdf_document):
    document = pdf_document([
        ("1", 100, 500), ("885.08", 107, 500), ("70.23", 220, 500),
        ("100.00", 100, 470),
    ])
    texts, boxes = embedded_text_layout(document, 0)
    amounts = [decimal_from_line(text) for text in texts]

    assert amounts == [Decimal("1885.08"), Decimal("70.23"), Decimal("100.00")]
    assert len(boxes) == 3
    assert boxes[0][1][0] < boxes[1][0][0]
    assert boxes[0][0][1] < boxes[2][0][1]


def test_adjacent_letters_are_joined_without_adding_a_space(pdf_document):
    document = pdf_document([("A", 100, 500), ("ntenna", 107, 500)])
    texts, _ = embedded_text_layout(document, 0)
    assert texts == ["Antenna"]


def test_empty_pdf_has_no_text_layout(pdf_document):
    assert embedded_text_layout(pdf_document(), 0) == ([], [])


@pytest.mark.parametrize("rotation", [90, 180, 270])
def test_rotated_text_pdf_requests_text_fallback(pdf_document, rotation):
    document = pdf_document([("100.00", 100, 500)], rotation=rotation)
    assert embedded_text_layout(document, 0) == ([], [])
