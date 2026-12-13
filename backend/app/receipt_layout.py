import re
from collections.abc import Sequence
from dataclasses import dataclass

from app.receipt_parser import ParsedServiceLine, decimal_from_line, is_measurement_unit, normalize_label, service_code


PERIOD_LABEL = r"(?:расчетный период|текущий месяц|период)\b"
NAME_HEADERS = {"вид платежа", "вид услуги", "виды услуг", "наименование услуги", "наименование услуг"}
UNIT_HEADERS = {"ед", "ед.изм", "ед. изм"}


@dataclass(frozen=True)
class TextBox:
    index: int
    text: str
    left: float
    top: float
    right: float
    bottom: float

    @property
    def height(self) -> float:
        return max(self.bottom - self.top, 1)

    @property
    def center_x(self) -> float:
        return (self.left + self.right) / 2

    @property
    def center_y(self) -> float:
        return (self.top + self.bottom) / 2


def header_continuation(items: list[TextBox], header: TextBox, pattern: str) -> TextBox | None:
    return next((item for item in items
                 if 0 < item.top - header.top < 2 * header.height
                 and abs(item.center_x - header.center_x) < header.height
                 and re.match(pattern, normalize_label(item.text))), None)


def text_boxes(texts: Sequence[str], boxes: Sequence[Sequence[Sequence[float]]]) -> list[TextBox]:
    return [
        TextBox(index, text, min(point[0] for point in box), min(point[1] for point in box),
                max(point[0] for point in box), max(point[1] for point in box))
        for index, (text, box) in enumerate(zip(texts, boxes)) if box
    ]


def extract_address(texts: Sequence[str], boxes: Sequence[Sequence[Sequence[float]]]) -> str | None:
    """Восстанавливает разнесённые по ячейкам части адреса из текстового слоя."""
    if len(texts) != len(boxes):
        return None
    items = text_boxes(texts, boxes)
    labels = [item for item in items if normalize_label(item.text) == "адрес"]
    house = r"\b(?:д\.|дом)\s*\d"
    for label in sorted(labels, key=lambda item: (item.top, item.left)):
        fields = [item for item in items if 0 <= item.left - label.right <= label.height * 3
                  and abs(item.center_y - label.center_y) < label.height * 0.6]
        if not fields:
            continue
        first = min(fields, key=lambda item: item.left)
        if re.search(house, normalize_label(first.text)):
            return first.text
        following = next((item for item in items
                          if abs(item.left - first.left) < first.height
                          and 0 < item.top - first.top < first.height * 2
                          and re.match(house, normalize_label(item.text))), None)
        if following is not None:
            return f"{first.text} {following.text}"
    return None


def extract_charge_lines(
    texts: Sequence[str], boxes: Sequence[Sequence[Sequence[float]]],
) -> list[ParsedServiceLine] | None:
    """Находит колонку начислений по заголовку и связывает её ячейки с услугами."""
    if len(texts) != len(boxes):
        return None
    items = text_boxes(texts, boxes)
    name_headers = [item for item in items if normalize_label(item.text) in NAME_HEADERS]
    charge_headers = []
    for item in items:
        label = re.sub(r"^(?:всего|итого)\s+", "", normalize_label(item.text))
        if not (label.startswith("начисл") or label == "числено"):
            continue
        tail = None
        if label in {"начислено", "начислено за"}:
            pattern = PERIOD_LABEL if label.endswith(" за") else rf"за\s+{PERIOD_LABEL}"
            tail = header_continuation(items, item, pattern)
        explicit = tail is not None or re.match(rf"начислено за\s+{PERIOD_LABEL}", label) is not None
        charge_headers.append((item, label, tail, explicit))
    charge_headers.sort(key=lambda candidate: not candidate[3])
    for header in name_headers:
        for charge, label, period_header_tail, explicit_period_charge in charge_headers:
            if charge.left <= header.right or abs(charge.center_y - header.center_y) > header.height * 5:
                continue
            if label == "числено":
                prefix = next((item for item in items if normalize_label(item.text).replace("-", "") == "всего на"
                               and abs((item.left + item.right - charge.left - charge.right) / 2) < charge.height
                               and 0 < charge.top - item.top < charge.height * 2), None)
                if prefix is None:
                    continue
            units = next((item for item in items if header.right < item.left < charge.left
                          and abs(item.center_y - header.center_y) < header.height * 3
                          and normalize_label(item.text) in UNIT_HEADERS), None)
            if units is None:
                continue
            sums = next((item for item in items if normalize_label(item.text) == "сумма"
                         and units.right < item.left < charge.left
                         and abs(item.center_y - header.center_y) < header.height * 3), None)
            recalculation = next((item for item in items if normalize_label(item.text).startswith("перерасч")
                                  and units.right < item.left < charge.left
                                  and abs(item.center_y - header.center_y) < header.height * 3), None)
            # Явное начисление за период имеет приоритет над неоднозначной колонкой «Сумма».
            value_header = charge if explicit_period_charge else sums or charge
            data_top = max(header.bottom, charge.bottom)
            if period_header_tail is not None:
                data_top = max(data_top, period_header_tail.bottom)
            endings = [item.top for item in items if item.top > data_top
                       and normalize_label(item.text).startswith(("итого", "всего начислено за", "к оплате за текущий месяц", "показания"))]
            data_bottom = min(endings, default=float("inf"))
            names = sorted((item for item in items if item.top >= data_top and item.top < data_bottom
                            and item.right < units.left
                            and service_code(item.text) is not None), key=lambda item: item.top)
            if not names:
                continue
            result = []
            for index, name in enumerate(names):
                cells = [item for item in items
                         if value_header.left - value_header.height * 0.75 <= (item.left + item.right) / 2 <= value_header.right + value_header.height * 0.75
                         and abs(item.center_y - name.center_y) < name.height * 0.55
                         and decimal_from_line(item.text) is not None]
                if len(cells) != 1:
                    continue
                amount = decimal_from_line(cells[0].text)
                if amount is None or amount <= 0:
                    continue
                if recalculation is not None and sums is None and not explicit_period_charge:
                    adjustments = [decimal_from_line(item.text) for item in items
                                   if recalculation.left <= (item.left + item.right) / 2 <= recalculation.right + recalculation.height * 0.75
                                   and abs(item.center_y - name.center_y) < name.height * 0.55]
                    if len(adjustments) != 1 or adjustments[0] != 0:
                        continue
                description = name.text
                following_top = names[index + 1].top if index + 1 < len(names) else data_bottom
                fragments = sorted((item for item in items if name.index != item.index
                                    and name.bottom - name.height * 0.2 < item.center_y < following_top
                                    and abs(item.left - name.left) < name.height
                                    and item.right < units.left), key=lambda item: item.top)
                previous = name
                for fragment in fragments:
                    if fragment.center_y - previous.center_y > max(previous.height, fragment.height) * 1.6:
                        break
                    combined = f"{description} {fragment.text}"
                    if service_code(combined) != service_code(name.text):
                        break
                    description = combined
                    previous = fragment
                result.append(ParsedServiceLine(service_type_code=service_code(name.text), description=description, amount=f"{amount:.2f}"))
            return result
    return None


def merge_service_names(
    texts: Sequence[str], boxes: Sequence[Sequence[Sequence[float]]],
) -> list[str]:
    """Объединяет переносы названий в одной ячейке таблицы по координатам OCR."""
    if len(texts) != len(boxes):
        return list(texts)
    items = text_boxes(texts, boxes)
    labels = next((item for item in items if normalize_label(item.text) in NAME_HEADERS), None)
    if labels is None:
        return list(texts)
    units_header = next((item for item in items if item.left > labels.right
                         and abs(item.center_y - labels.center_y) < 2 * labels.height
                         and normalize_label(item.text) in UNIT_HEADERS), None)
    if units_header is None:
        return list(texts)

    units = sorted((item for item in items if is_measurement_unit(item.text)
                    and item.top > units_header.bottom
                    and units_header.left - units_header.height / 2 <= item.left
                    and item.left <= units_header.right + units_header.height / 2), key=lambda item: item.top)
    replacements: dict[int, str] = {}
    removed: set[int] = set()
    for index, unit in enumerate(units):
        top = unit.top - unit.height * 0.35
        bottom = unit.bottom + unit.height * 3.2
        if index + 1 < len(units):
            following = units[index + 1]
            bottom = following.top - following.height * 0.35
        fragments = sorted((item for item in items
                            if labels.left - labels.height <= item.left
                            and item.right < units_header.left
                            and top <= item.center_y < bottom), key=lambda item: item.top)
        if len(fragments) < 2:
            continue

        # Продолжение должно находиться рядом и образовывать известное название услуги.
        parts = [fragments[0]]
        for fragment in fragments[1:]:
            previous = parts[-1]
            if (fragment.center_y - previous.center_y > max(previous.height, fragment.height) * 1.6
                    or abs(fragment.left - parts[0].left) > unit.height):
                break
            parts.append(fragment)
        for length in range(len(parts), 1, -1):
            name = " ".join(part.text.strip() for part in parts[:length])
            if service_code(name) is not None:
                replacements[parts[0].index] = name
                removed.update(part.index for part in parts[1:length])
                break
    return [replacements.get(index, text) for index, text in enumerate(texts) if index not in removed]
