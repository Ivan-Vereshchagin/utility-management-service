import calendar
import re
from datetime import date
from decimal import Decimal

from pydantic import BaseModel, Field


MONTHS = {
    "январь": 1, "января": 1,
    "февраль": 2, "февраля": 2,
    "март": 3, "марта": 3,
    "апрель": 4, "апреля": 4,
    "май": 5, "мая": 5,
    "июнь": 6, "июня": 6,
    "июль": 7, "июля": 7,
    "август": 8, "августа": 8,
    "сентябрь": 9, "сентября": 9,
    "октябрь": 10, "октября": 10,
    "ноябрь": 11, "ноября": 11,
    "декабрь": 12, "декабря": 12,
}
NUMBER_LINE = re.compile(r"\d[\d\s\u00a0]*[,.]\d+|0")
MONEY_LINE = re.compile(r"(\d[\d\s\u00a0]*[,.]\d{2})\s*(?:[рp](?:уб)?\.?|₽)?", re.IGNORECASE)
CONFUSABLES = str.maketrans({"x": "х", "b": "в", "c": "с", "o": "о", "a": "а"})
SERVICE_TYPE_CODES = (
    "cold_water", "hot_water", "sewerage", "electricity", "heating",
    "gas", "housing", "capital_repairs", "waste", "other",
)


class ParsedServiceLine(BaseModel):
    service_type_code: str
    description: str
    amount: str


class ParsedReceipt(BaseModel):
    address: str | None = None
    period_start: date | None = None
    period_end: date | None = None
    total_amount: str | None = None
    lines: list[ParsedServiceLine] = Field(default_factory=list)
    category_totals: dict[str, str] = Field(
        default_factory=lambda: {code: "0.00" for code in SERVICE_TYPE_CODES},
        description="Суммы распознанных строк по категориям. Ноль не подтверждает отсутствие услуги в квитанции.",
    )
    unallocated_amount: str | None = None


def decimal_from_line(line: str) -> Decimal | None:
    normalized = line.replace("\u00a0", " ").strip()
    if not NUMBER_LINE.fullmatch(normalized):
        return None
    try:
        return Decimal(normalized.replace(" ", "").replace(",", "."))
    except ArithmeticError:
        return None


def service_code(label: str) -> str | None:
    normalized = label.casefold().translate(CONFUSABLES)
    if normalized.startswith("сои") and "электроэнергия" in normalized:
        return "electricity"
    if normalized in {"хвс на гвс", "тэ на гвс"}:
        return "hot_water"
    if normalized == "отопление":
        return "heating"
    return None


def parse_receipt_text(text: str) -> ParsedReceipt:
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    result = ParsedReceipt()

    period_match = re.search(r"\bза\s+([а-яё]+)\s+(\d{4})\b", text, re.IGNORECASE)
    if period_match:
        month = MONTHS.get(period_match.group(1).casefold())
        year = int(period_match.group(2))
        if month and 1900 <= year <= 2100:
            result.period_start = date(year, month, 1)
            result.period_end = date(year, month, calendar.monthrange(year, month)[1])

    for index, line in enumerate(lines):
        if line.casefold() == "адрес" and index + 1 < len(lines):
            result.address = lines[index + 1]
            break

    for index, line in enumerate(lines):
        if line.casefold() != "начислено":
            continue
        if index + 1 < len(lines):
            amount_match = MONEY_LINE.fullmatch(lines[index + 1])
            if amount_match:
                amount = amount_match.group(1).replace(" ", "").replace(",", ".")
                result.total_amount = f"{Decimal(amount):.2f}"
        break

    for index, line in enumerate(lines):
        code = service_code(line)
        if code is None:
            continue
        start = next(
            (position for position in range(index + 1, min(index + 5, len(lines)))
             if decimal_from_line(lines[position]) is not None),
            None,
        )
        if start is None:
            continue
        values: list[Decimal] = []
        for candidate in lines[start:]:
            value = decimal_from_line(candidate)
            if value is None:
                break
            values.append(value)
        if len(values) < 4:
            continue
        amount = values[-1]
        if amount > 0:
            result.lines.append(
                ParsedServiceLine(service_type_code=code, description=line, amount=f"{amount:.2f}")
            )

    totals = {code: Decimal("0") for code in SERVICE_TYPE_CODES}
    for line in result.lines:
        totals[line.service_type_code] += Decimal(line.amount)
    result.category_totals = {code: f"{amount:.2f}" for code, amount in totals.items()}

    if result.total_amount is not None:
        remainder = Decimal(result.total_amount) - sum(
            (Decimal(line.amount) for line in result.lines), Decimal("0")
        )
        if remainder >= 0:
            result.unallocated_amount = f"{remainder:.2f}"
    return result
