import pypdfium2 as pdfium

from app.receipt_layout import TextBox


def embedded_text_layout(document: pdfium.PdfDocument, index: int) -> tuple[list[str], list[list[list[float]]]]:
    """Получает геометрию встроенного текста, объединяя фрагменты внутри одной ячейки."""
    page = document[index]
    try:
        # У повёрнутого текстового PDF оставляем разбор по тексту до поддержки преобразования координат.
        if page.get_rotation() != 0:
            return [], []
        height = page.get_height()
        text_page = page.get_textpage()
        try:
            items = []
            for position in range(text_page.count_rects()):
                left, bottom, right, top = text_page.get_rect(position)
                text = text_page.get_text_bounded(left - 0.1, bottom - 0.1, right + 0.1, top + 0.1).strip()
                if text and len(text.splitlines()) == 1 and text.isprintable():
                    items.append(TextBox(position, text, left, height - top, right, height - bottom))
        finally:
            text_page.close()
    finally:
        page.close()

    rows: list[list[TextBox]] = []
    for item in sorted(items, key=lambda value: value.center_y):
        row = next((row for row in reversed(rows[-3:])
                    if abs(item.center_y - row[0].center_y) <= min(item.height, row[0].height) * 0.5), None)
        if row is None:
            rows.append([item])
        else:
            row.append(item)
    merged = []
    for row in rows:
        parts: list[TextBox] = []
        for item in sorted(row, key=lambda value: value.left):
            if parts and 0 <= item.left - parts[-1].right <= min(item.height, parts[-1].height) * 0.8:
                previous = parts.pop()
                separator = "" if item.left - previous.right < min(item.height, previous.height) * 0.25 else " "
                parts.append(TextBox(previous.index, previous.text + separator + item.text,
                                     previous.left, min(previous.top, item.top), item.right, max(previous.bottom, item.bottom)))
            else:
                parts.append(item)
        merged.extend(parts)
    return (
        [item.text for item in merged],
        [[[item.left, item.top], [item.right, item.top], [item.right, item.bottom], [item.left, item.bottom]] for item in merged],
    )
