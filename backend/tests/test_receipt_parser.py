import unittest
from datetime import date
from decimal import Decimal

from app.receipt_parser import parse_receipt_text


TEXT_RECEIPT = """Счет-квитанция на оплату ЖКУ
Получатель: ООО Пример
Адрес: г. Примерный, ул. Служебная, д. 5
Плательщик: Тестовый пользователь
Адрес: г. Примерный, ул. Жилая, д. 1, кв. 2
Февраль 2022 г.
Долг: 100 руб. 00 коп
Начислено: 2573 р. 92 к
К оплате: 2673 руб. 92 коп
Начислено:
0 руб. 00 коп
2573 руб. 92 коп
Виды услуг
Итого к
оплате
Жилищные услуги
Содержание и текущий ремонт м2. 65.20 21.50 1401.80 0.00 1401.80
Ком.ресурс ХВС на сод.общ.им-ва м2. 65.20 0.47 30.64 0.00 30.64
Ком.ресурс ГВС на сод.общ.им-ва м2. 65.20 2.45 159.74 0.00 159.74
Ком.ресурс Отведение сточных вод на сод.общ.им-ва м2. 65.20 0.34 22.17 0.00 22.17
Ком.ресурс Электроэнергия на сод.общ.им-ва м2. 65.20 2.24 146.05 0.00 146.05
Обслуживание лифта м2. 65.20 2.00 130.40 0.00 130.40
Коммунальные услуги
Обращение с ТКО м3. 0.26667 393.75 105.00 0.00 105.00
Отопление ГКал 0.24033 2072.66 498.12 0.00 498.12
Прочее
Видеонаблюдение кв. 1.00 50.00 50.00 0.00 50.00
Домофон кв. 1.00 30.00 30.00 0.00 30.00
Показания/расход общедомовых приборов учета
Отопление ГКал 1.00 2.00 999.00 0.00 999.00
"""

OCR_RECEIPT = """СЧЁТ за декабрь 2024
Плательщик
Тестовый пользователь
Адрес
г. Примерный, ул. Жилая, д. 1
Начислено
3 505,37 p.
Вид платежа
Тариф
Расход
Начисл.
Содержание общего имущества в
KB.M
10,68
575,65
0,00
0,00
575,65
МКД
СОИ - Электроэнергия
кBт-ч
4,64
16,66047
77,30
0,00
0,00
77,30
СОИ - Электроэнергия (День)
кBт-ч
5,30
16,43866
87,12
0,00
0,00
87,12
СОИ - Электроэнергия (Ночь)
кBт-ч
2,90
4,63451
13,44
0,00
0,00
13,44
XBC на ГBC
ky6.M
36,54
5,63196
205,79
0,00
0,00
205,79
Отопление
Гкал
2111,40
0,84095
1775,59
0,00
0,00
1775,59
ТЭ на ГВC
Гкал
2111,40
0,33792
713,48
0,00
0,00
713,48
Радио
KB.
57,00
57,00
0,00
0,00
57,00
ИТОГО:
3505,37
"""


class ReceiptParserTests(unittest.TestCase):
    def assert_balanced(self, parsed):
        allocated = sum(map(Decimal, parsed.category_totals.values()), Decimal("0"))
        self.assertEqual(allocated + Decimal(parsed.unallocated_amount), Decimal(parsed.total_amount))

    def test_text_receipt_fields_and_categories(self):
        parsed = parse_receipt_text(TEXT_RECEIPT)
        self.assertEqual(parsed.address, "г. Примерный, ул. Жилая, д. 1, кв. 2")
        self.assertEqual((parsed.period_start, parsed.period_end), (date(2022, 2, 1), date(2022, 2, 28)))
        self.assertEqual(parsed.total_amount, "2573.92")
        self.assertEqual(parsed.category_totals, {
            "cold_water": "30.64", "hot_water": "159.74", "sewerage": "22.17",
            "electricity": "146.05", "heating": "498.12", "gas": "0.00",
            "housing": "1532.20", "capital_repairs": "0.00", "waste": "105.00", "other": "0.00",
        })
        self.assertEqual(parsed.unallocated_amount, "80.00")
        self.assert_balanced(parsed)

    def test_ocr_receipt_keeps_components_and_sums_categories(self):
        parsed = parse_receipt_text(OCR_RECEIPT)
        self.assertEqual(parsed.period_start, date(2024, 12, 1))
        self.assertEqual(parsed.total_amount, "3505.37")
        self.assertEqual(parsed.category_totals["hot_water"], "919.27")
        self.assertEqual(parsed.category_totals["electricity"], "177.86")
        self.assertEqual(parsed.category_totals["housing"], "575.65")
        self.assertEqual(parsed.category_totals["other"], "0.00")
        self.assertEqual(parsed.unallocated_amount, "57.00")
        self.assert_balanced(parsed)

    def test_uses_current_charge_instead_of_final_amount(self):
        for row in (
            "Отопление Гкал 1.00 500.00 500.00 100.00 600.00",
            "Отопление\nГкал\n500,00\n1\n500,00\n0,00\n100,00\n600,00",
        ):
            with self.subTest(row=row):
                parsed = parse_receipt_text(f"Начислено: 500,00\nВиды услуг\n{row}")
                self.assertEqual(parsed.category_totals["heating"], "500.00")

    def test_does_not_turn_meter_readings_into_charges(self):
        parsed = parse_receipt_text("Показания счетчиков\nОтопление Гкал 1.00 2.00 900.00 0.00 900.00")
        self.assertEqual(parsed.lines, [])

    def test_service_aliases_have_the_same_category(self):
        for name in ("Горячее водоснабжение", "ГВС", "Подогрев воды", "ТЭ на ГВC"):
            with self.subTest(name=name):
                parsed = parse_receipt_text(f"Виды услуг\n{name} м3. 1.00 100.00 100.00 0.00 100.00")
                self.assertEqual(parsed.category_totals["hot_water"], "100.00")

    def test_missing_and_conflicting_totals_remain_unknown(self):
        for text in ("", "К оплате: 100,00", "Начислено: 100,00\nНачислено: 200,00"):
            with self.subTest(text=text):
                self.assertIsNone(parse_receipt_text(text).total_amount)

    def test_current_month_total_does_not_include_arrears_or_penalties(self):
        parsed = parse_receipt_text("К оплате за текущий месяц:\n8041.32\nДолг: 100.00\nПеня: 50.00\nИтого к оплате: 8191.32")
        self.assertEqual(parsed.total_amount, "8041.32")

    def test_prefers_complete_address_to_repeated_city_only(self):
        parsed = parse_receipt_text("Адрес: г. Примерный УЛ. ТЕСТОВАЯ Д. 1 КВ. 2\nПлательщик: Тест\nАдрес: г. Примерный")
        self.assertEqual(parsed.address, "г. Примерный УЛ. ТЕСТОВАЯ Д. 1 КВ. 2")


if __name__ == "__main__":
    unittest.main()
