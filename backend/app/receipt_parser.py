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
NUMBER_LINE = re.compile(r"-?\d+(?:[,.]\d+)?")
MONEY_LINE = re.compile(r"(\d+(?: \d{3})*(?:[,.]\d{1,2})?)\s*(?:р(?:уб)?\.?|p\.?|₽)?", re.IGNORECASE)
RUBLES_KOPEKS = re.compile(
    r"(\d+(?: \d{3})*)\s*(?:р(?:уб)?\.?|p\.?)\s*(\d{1,2})\s*(?:к(?:оп)?\.?)",
    re.IGNORECASE,
)
CONFUSABLES = str.maketrans({
    "x": "х", "b": "в", "c": "с", "o": "о", "a": "а",
    "e": "е", "k": "к", "m": "м", "p": "р", "t": "т", "y": "у", "i": "и",
})
INLINE_SERVICE_ROW = re.compile(
    r"(?P<label>.+?)\s+(?:м[23²³]|гкал|квт[-*· ]?ч|куб\.?\s*м|кв\.?\s*м|кв|чел|ед)\.?"
    r"\s+(?P<values>-?\d[\d.,\s-]*)",
    re.IGNORECASE,
)
SERVICE_ALIASES = {
    "cold_water": {"холодная вода", "холодное водоснабжение", "хвс"},
    "hot_water": {"горячая вода", "горячее водоснабжение", "гвс", "хвс на гвс", "хвс для гвс", "тэ на гвс", "подогрев воды", "подогрев гвс", "нагрев хвс для нужд гвс"},
    "sewerage": {"водоотведение", "отведение сточных вод", "отведение сточных вод хвс", "отведение сточных вод гвс", "канализация"},
    "electricity": {"электроэнергия", "электроснабжение"},
    "heating": {"отопление"},
    "gas": {"газ", "газоснабжение"},
    "waste": {"обращение с тко", "вывоз тко", "вывоз мусора"},
    "capital_repairs": {"капитальный ремонт", "взнос на капитальный ремонт"},
    "housing": {
        "содержание и текущий ремонт", "содержание и тек.рем", "текущий ремонт", "содержание общедомового имущества",
        "содержание жилого помещения", "обслуживание лифта",
        "содержание общего имущества в", "содержание общего имущества в мкд", "текущий ремонт общего",
        "текущий ремонт общего имущества", "эксплуатация опу электроэн", "эксплуатация опу хвс",
        "управление мкд", "санитарное содержание", "санитарное содержание придомовой территории",
        "содержание и ремонт систем", "содержание и ремонт систем пожарной сигнализации",
        "содержание и ремонт лифтов", "содержание и ремонт пзу", "обслуживание итп/уутэ",
        "то видеонаблюдения", "тревожная кнопка", "диспетчер", "замена ковров",
    },
}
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
    normalized = re.sub(r"\s+", "", line)
    if not NUMBER_LINE.fullmatch(normalized):
        return None
    try:
        return Decimal(normalized.replace(",", "."))
    except ArithmeticError:
        return None


def normalize_label(value: str) -> str:
    value = value.casefold().replace("ё", "е").translate(CONFUSABLES)
    return re.sub(r"\s+", " ", value).strip(" .:")


def is_measurement_unit(value: str) -> bool:
    unit = normalize_label(value).replace("6", "б")
    return re.fullmatch(r"(?:кв\.?м|куб\.?м|гкал|квт[-*· ]?ч|м[23²³]|кв)\.?", unit) is not None


def service_code(label: str) -> str | None:
    normalized = normalize_label(label)
    normalized = re.sub(r"\s*\((?:день|ночь)\)$", "", normalized)
    normalized = re.sub(r"^(?:сои|одн)\s*[-–—]?\s*", "", normalized)
    normalized = re.sub(r"\s+(?:на\s+)?(?:одн|сои)$", "", normalized)
    resource = re.fullmatch(r"ком\.?\s*ресурс\s+(.+?)\s+на\s+сод\.?\s*общ\.?\s*им[-.]ва", normalized)
    if resource:
        normalized = resource.group(1)
    for code, aliases in SERVICE_ALIASES.items():
        if normalized in aliases:
            return code
    return None


def parse_money(value: str) -> Decimal | None:
    value = re.sub(r"\s+", " ", value).strip()
    split = RUBLES_KOPEKS.fullmatch(value)
    if split:
        return Decimal(split.group(1).replace(" ", "")) + Decimal(split.group(2)) / 100
    match = MONEY_LINE.fullmatch(value)
    if match:
        return Decimal(match.group(1).replace(" ", "").replace(",", "."))
    return None


def find_total(lines: list[str]) -> str | None:
    inline: list[Decimal] = []
    adjacent: list[Decimal] = []
    month_names = "|".join(MONTHS)
    period_services = r"за период по (?:услугам(?:\s*/\s*взносам)?|взносам)"
    for index, line in enumerate(lines):
        match = re.fullmatch(
            rf"(?:(?:всего\s+|итого\s+)?начислено\s+{period_services}|{period_services}\s*(?=:)|"
            rf"начислено(?:\s+за\s+(?:текущий месяц|расч[её]тный период|(?:{month_names})\s+\d{{4}}))?|"
            r"к оплате за текущий месяц)\s*:?\s*(.*)",
            line, re.IGNORECASE,
        )
        if not match:
            continue
        if match.group(1):
            amount = parse_money(match.group(1))
            if amount is not None:
                inline.append(amount)
        elif index + 1 < len(lines):
            amount = parse_money(lines[index + 1])
            if amount is not None:
                adjacent.append(amount)
    candidates = inline or adjacent
    if candidates and len(set(candidates)) == 1:
        return f"{candidates[0]:.2f}"
    return None


def find_address(lines: list[str]) -> str | None:
    candidates: list[tuple[int, str]] = []
    payer_context = False
    provider_context = False
    for index, line in enumerate(lines):
        normalized = normalize_label(line)
        if "плательщик" in normalized:
            payer_context, provider_context = True, False
        elif "получатель" in normalized or "исполнитель" in normalized:
            payer_context, provider_context = False, True
        match = re.fullmatch(r"адрес\b(?:\s+(плательщика|помещения|объекта))?\s*(?::\s*(.*))?", line, re.IGNORECASE)
        if not match:
            continue
        address = (match.group(2) or "").strip()
        if not address and index + 1 < len(lines):
            address = lines[index + 1]
        if normalize_label(address).startswith(("к оплате", "итого к оплате")):
            continue
        if address and (match.group(1) or not provider_context):
            completeness = 2 if re.search(r"\b(?:ул\.?|улица|пр-кт|проспект|д\.)\s", address, re.IGNORECASE) else 0
            candidates.append((completeness + (2 if match.group(1) else int(payer_context)), address))
    if candidates:
        return max(candidates, key=lambda item: item[0])[1]
    return None


def find_period(lines: list[str]) -> tuple[date | None, date | None]:
    month_names = "|".join(MONTHS)
    # Сначала ищем явно указанный период, затем отдельный заголовок месяца.
    for pattern in (
        rf"\b(?:за\s+период|расч[её]тный\s+период)\s*:\s*({month_names})\s+(\d{{4}})\b",
        rf"\bза\s+({month_names})\s+(\d{{4}})\b",
        rf"^({month_names})\s+(\d{{4}})(?:\s*г\.?)?$",
    ):
        for line in lines:
            match = re.search(pattern, line, re.IGNORECASE)
            if match:
                month = MONTHS[match.group(1).casefold()]
                year = int(match.group(2))
                if 1900 <= year <= 2100:
                    return date(year, month, 1), date(year, month, calendar.monthrange(year, month)[1])
    return None, None


def billing_table(lines: list[str]) -> list[str]:
    payment_section = next((index for index, line in enumerate(lines) if normalize_label(line) in {
        "расчет размера оплаты", "расчет размера платы",
    }), 0)
    start = next((index + 1 for index, line in enumerate(lines) if index >= payment_section and normalize_label(line) in {
        "вид платежа", "виды услуг", "наименование услуги", "наименование услуг",
    }), None)
    if start is None:
        return []
    table: list[str] = []
    for line in lines[start:]:
        normalized = normalize_label(line)
        if re.match(r"^итого(?:$|\s*:\s*|\s+\d)", normalized):
            break
        if normalized.startswith(("показания", "суммарный объем", "сведения о перерасчетах", "предоставление рассрочки")):
            break
        table.append(line)
    return table


def parse_service_lines(table: list[str]) -> list[ParsedServiceLine]:
    result: list[ParsedServiceLine] = []
    for index, line in enumerate(table):
        inline = INLINE_SERVICE_ROW.fullmatch(line)
        if inline:
            label = inline.group("label").strip()
            values = [decimal_from_line(value) for value in inline.group("values").split()]
            if len(values) != 5 or any(value is None for value in values):
                continue
            # Объём, тариф, размер платы, перерасчёт, итог к оплате.
            amount = values[2]
        else:
            label = line
            if service_code(label) is None:
                continue
            # В OCR единица измерения может занимать отдельную строку.
            start = index + 1
            if start < len(table) and decimal_from_line(table[start]) is None:
                if is_measurement_unit(table[start]):
                    start += 1
            values = []
            for candidate in table[start:]:
                value = decimal_from_line(candidate)
                if value is None:
                    break
                values.append(value)
            if len(values) not in (5, 6):
                continue
            # Тариф, необязательный расход, начисление, льгота, перерасчёт, итог.
            amount = values[-4]
        code = service_code(label)
        if code is not None and amount is not None and amount > 0:
            result.append(ParsedServiceLine(service_type_code=code, description=label, amount=f"{amount:.2f}"))
    return result


def parse_receipt_text(text: str, service_lines: list[ParsedServiceLine] | None = None) -> ParsedReceipt:
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    period_start, period_end = find_period(lines)
    result = ParsedReceipt(
        address=find_address(lines),
        period_start=period_start,
        period_end=period_end,
        total_amount=find_total(lines),
        lines=service_lines if service_lines is not None else parse_service_lines(billing_table(lines)),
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
