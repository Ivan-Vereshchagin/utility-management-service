from datetime import date
from decimal import Decimal

import pytest

from app.receipt_layout import extract_charge_lines
from app.receipt_parser import parse_receipt_text, service_code


@pytest.mark.parametrize("label", [
    "Начислено за апрель 2019: 2 833руб.55коп.",
    "Начислено за апрель 2019:\n2\u00a0833,55 ₽",
    "Начислено за апрель 2019:\n2833.55",
])
def test_monthly_charge_is_selected_instead_of_debt_and_final_payment(label):
    parsed = parse_receipt_text(f"""Плательщик: Тестовый пользователь
Адрес: г. Примерный, ул. Жилая, д. 1
Расчетный период апрель 2019
{label}
Долг/аванс на 01.04.2019: 2 833руб.55коп.
Поступило за апрель 2019: 0руб.00коп.
Итого к оплате: 5 667руб.10коп.
Пени: 25руб.00коп.
""")
    assert parsed.period_start == date(2019, 4, 1)
    assert parsed.period_end == date(2019, 4, 30)
    assert parsed.total_amount == "2833.55"
    assert parsed.unallocated_amount == "2833.55"
    assert parsed.address == "г. Примерный, ул. Жилая, д. 1"


@pytest.mark.parametrize("summary", [
    "за период по услугам/взносам: 200.00",
    "Всего начислено за период по услугам/взносам:\n200,00",
])
def test_recognizes_period_and_current_charges_in_epd_summary(summary):
    parsed = parse_receipt_text(f"""Поступило за апрель 2022: 100.00
Платёжный документ за период: май 2022
Адрес: К оплате: 500.00
{summary}
Долг: 290.00
Пени: 10.00
К оплате: 500.00
""")
    assert (parsed.period_start, parsed.period_end) == (date(2022, 5, 1), date(2022, 5, 31))
    assert parsed.total_amount == "200.00"
    assert parsed.address is None


@pytest.mark.parametrize(("name", "category"), [
    ("Водоотведение ОДН", "sewerage"),
    ("ОДН ХВС", "cold_water"),
    ("ОДН ХВС для ГВС", "hot_water"),
    ("ОДН подогрев ГВС", "hot_water"),
    ("ОДН электроэнергия", "electricity"),
    ("Содержание и тек.рем.", "housing"),
    ("Эксплуатация ОПУ ХВС", "housing"),
])
def test_shared_resource_names_and_equipment_maintenance_have_expected_categories(name, category):
    assert service_code(name) == category


@pytest.mark.parametrize("name", ["Антенна", "Найм", "Обслуживание домофона", "ТО ВКГО", "Радио"])
def test_ambiguous_services_are_not_automatically_classified_as_other(name):
    assert service_code(name) is None


def test_group_totals_are_not_counted_twice_and_unknown_services_remain_unallocated():
    texts, boxes = [], []

    def add(text, x, y, width=70):
        texts.append(text)
        boxes.append([[x, y], [x + width, y], [x + width, y + 10], [x, y + 10]])

    add("Виды услуг", 80, 0)
    add("Ед.изм.", 220, 0)
    add("начисл, за", 500, 0)
    add("Начисления за содержание жил. пом., в том числе:", 10, 30, 190)
    add("1971.81", 500, 30)
    for y, name, amount in [
        (60, "Водоотведение ОДН", "3.06"),
        (90, "ОДН ХВС", "1.88"),
        (120, "ОДН ХВС для ГВС", "1.88"),
        (150, "ОДН подогрев ГВС", "9.68"),
        (180, "ОДН электроэнергия", "70.23"),
        (210, "Содержание и тек.рем.", "1885.08"),
        (270, "Антенна", "174.00"),
        (300, "Найм", "564.74"),
        (330, "Обслуживание домофона", "32.00"),
        (360, "ТО ВКГО", "91.00"),
    ]:
        add(name, 10, y, 190)
        add(amount, 500, y)
        add(amount, 700, y)
    add("Начисления за коммунальные и иные услуги", 10, 240, 190)
    add("770.74", 500, 240)
    add("Итого к оплате за расчетный период:", 10, 390, 350)
    add("2833.55", 500, 390)
    add("Сведения по поставщикам", 10, 420)
    add("ОДН ХВС", 10, 450)
    add("9999.00", 500, 450)

    rows = extract_charge_lines(texts, boxes)
    assert rows is not None
    parsed = parse_receipt_text("Начислено за апрель 2019: 2 833руб.55коп.", service_lines=rows)
    assert len(parsed.lines) == 6
    assert parsed.category_totals == {
        "cold_water": "1.88", "hot_water": "11.56", "sewerage": "3.06",
        "electricity": "70.23", "heating": "0.00", "gas": "0.00",
        "housing": "1885.08", "capital_repairs": "0.00", "waste": "0.00", "other": "0.00",
    }
    assert parsed.unallocated_amount == "861.74"
    allocated = sum(map(Decimal, parsed.category_totals.values()), Decimal("0"))
    assert allocated + Decimal(parsed.unallocated_amount) == Decimal(parsed.total_amount)


@pytest.mark.parametrize(("month", "year", "last_day"), [("февраль", 2024, 29), ("февраль", 2023, 28), ("декабрь", 2024, 31)])
def test_month_boundaries_respect_calendar(month, year, last_day):
    parsed = parse_receipt_text(f"Счет за {month} {year}")
    assert parsed.period_start.day == 1
    assert parsed.period_end.day == last_day
    assert parsed.period_end.year == year
