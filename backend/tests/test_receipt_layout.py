import unittest

from app.receipt_layout import extract_charge_lines, merge_service_names
from app.receipt_parser import parse_receipt_text


def rectangle(left, top, right, bottom):
    return [[left, top], [right, top], [right, bottom], [left, bottom]]


class ReceiptLayoutTests(unittest.TestCase):
    def setUp(self):
        self.texts = [
            "Вид платежа", "Ед.", "Тариф", "Начисл.",
            "Содержание общего имущества в", "кв.м", "10,00", "100,00", "0,00", "0,00", "100,00",
            "Справочная информация", "МКД",
            "Отопление", "Гкал", "50,00", "2", "100,00", "0,00", "0,00", "100,00",
        ]
        self.boxes = [
            rectangle(10, 0, 100, 10), rectangle(220, 0, 240, 10),
            rectangle(270, 0, 300, 10), rectangle(500, 0, 540, 10),
            rectangle(10, 40, 200, 50), rectangle(220, 40, 245, 50),
            rectangle(270, 40, 300, 50), rectangle(330, 40, 370, 50),
            rectangle(390, 40, 420, 50), rectangle(450, 40, 480, 50), rectangle(500, 40, 540, 50),
            rectangle(580, 52, 750, 62), rectangle(10, 52, 40, 62),
            rectangle(10, 80, 90, 90), rectangle(220, 80, 245, 90),
            rectangle(270, 80, 300, 90), rectangle(310, 80, 320, 90), rectangle(330, 80, 370, 90),
            rectangle(390, 80, 420, 90), rectangle(450, 80, 480, 90), rectangle(500, 80, 540, 90),
        ]

    def test_joins_name_despite_interleaved_numbers_and_side_column(self):
        joined = merge_service_names(self.texts, self.boxes)
        self.assertIn("Содержание общего имущества в МКД", joined)
        self.assertNotIn("МКД", joined)
        self.assertIn("Справочная информация", joined)
        original = parse_receipt_text("\n".join(self.texts))
        parsed = parse_receipt_text("\n".join(joined))
        self.assertEqual(len(parsed.lines), 2)
        self.assertEqual(parsed.category_totals, original.category_totals)
        self.assertEqual(parsed.lines[0].description, "Содержание общего имущества в МКД")

    def test_joins_three_lines(self):
        texts = ["Вид платежа", "Ед.", "Содержание и ремонт", "кв.м", "систем пожарной", "сигнализации"]
        boxes = [rectangle(10, 0, 100, 10), rectangle(220, 0, 240, 10),
                 rectangle(10, 40, 150, 50), rectangle(220, 40, 245, 50),
                 rectangle(10, 52, 150, 62), rectangle(10, 64, 120, 74)]
        self.assertIn("Содержание и ремонт систем пожарной сигнализации", merge_service_names(texts, boxes))

    def test_does_not_join_next_service_or_unknown_text(self):
        texts = [*self.texts, "Контакты организации"]
        boxes = [*self.boxes, rectangle(10, 94, 170, 104)]
        joined = merge_service_names(texts, boxes)
        self.assertIn("Отопление", joined)
        self.assertIn("Контакты организации", joined)
        self.assertNotIn("Отопление Контакты организации", joined)

    def test_does_not_guess_without_table_headers_or_matching_boxes(self):
        self.assertEqual(merge_service_names(self.texts, []), self.texts)
        self.assertEqual(merge_service_names(self.texts[4:], self.boxes[4:]), self.texts[4:])

    def test_selects_charge_column_after_a_meter_table(self):
        texts, boxes = [], []

        def add(text, left, top, width=70):
            texts.append(text)
            boxes.append(rectangle(left, top, left + width, top + 10))

        add("Виды услуг", 80, 0)
        add("Отопление", 10, 40)
        add("9999.00", 500, 40)
        add("Виды услуг", 80, 200)
        add("Ед.изм", 220, 200)
        add("Всего на-", 500, 185)
        add("числено", 500, 200)
        add("за расчетный период", 480, 215)
        add("Санитарное содержание", 10, 250, 190)
        add("9.47", 300, 250)
        add("100.00", 500, 250)
        add("25.00", 600, 250)
        add("125.00", 700, 250)
        add("Электроснабжение", 10, 280, 190)
        add("500", 300, 280)
        add("200.00", 500, 280)
        add("300.00", 700, 280)
        add("К оплате за текущий месяц:", 400, 310)
        add("Отопление", 10, 350)
        add("9999.00", 500, 350)

        rows = extract_charge_lines(texts, boxes)
        self.assertIsNotNone(rows)
        self.assertEqual([(row.service_type_code, row.amount) for row in rows], [
            ("housing", "100.00"), ("electricity", "200.00"),
        ])

    def test_geometry_preserves_full_names_and_amounts(self):
        rows = extract_charge_lines(self.texts, self.boxes)
        self.assertEqual(rows[0].description, "Содержание общего имущества в МКД")
        self.assertEqual([row.amount for row in rows], ["100.00", "100.00"])

    def test_does_not_guess_a_charge_without_a_column_header(self):
        texts = [text if text != "Начисл." else "К оплате" for text in self.texts]
        self.assertIsNone(extract_charge_lines(texts, self.boxes))

    def test_prefers_amount_before_recalculation_or_leaves_it_unassigned(self):
        texts = list(self.texts)
        texts[9] = "25.00"
        texts[10] = "125.00"
        texts.append("Перерасч.")
        boxes = [*self.boxes, rectangle(450, 0, 480, 10)]
        rows = extract_charge_lines(texts, boxes)
        self.assertEqual([(row.service_type_code, row.amount) for row in rows], [("heating", "100.00")])
        texts.append("Сумма")
        boxes.append(rectangle(330, 0, 370, 10))
        rows = extract_charge_lines(texts, boxes)
        self.assertEqual([row.amount for row in rows], ["100.00", "100.00"])


if __name__ == "__main__":
    unittest.main()
