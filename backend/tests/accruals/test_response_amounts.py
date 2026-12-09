from datetime import date, datetime, timezone
from decimal import Decimal

import pytest

from app.accruals import AccrualLineCreate, build_lines, to_accrual_response
from app.models import Accrual


def test_build_lines_preserves_confirmed_categories_descriptions_and_decimal_amounts():
    payload = [
        AccrualLineCreate(service_type_code="hot_water", description=" Вода ", amount="0.10"),
        AccrualLineCreate(service_type_code="hot_water", description="  ", amount="0.20"),
    ]
    lines = build_lines(7, payload)

    assert [line.accrual_id for line in lines] == [7, 7]
    assert [line.service_type_code for line in lines] == ["hot_water", "hot_water"]
    assert [line.description for line in lines] == ["Вода", None]
    assert [line.amount for line in lines] == [Decimal("0.10"), Decimal("0.20")]
    assert all(isinstance(line.amount, Decimal) for line in lines)


def test_build_lines_can_create_an_accrual_without_breakdown():
    assert build_lines(7, []) == []


@pytest.mark.parametrize(("total", "amounts", "remaining"), [
    ("100", [], "100.00"),
    ("0", [], "0.00"),
    ("100.00", ["40", "25.25"], "34.75"),
    ("0.30", ["0.10", "0.20"], "0.00"),
    ("1", ["0.01"] * 100, "0.00"),
    ("999999999999.99", ["999999999999.98"], "0.01"),
])
def test_response_has_exact_unallocated_amount_and_money_with_two_decimal_places(total, amounts, remaining):
    # Объекты создаются только в памяти, без Session и запросов SQLAlchemy.
    item = Accrual(
        id=7,
        property_id=3,
        created_by_id=1,
        period_start=date(2026, 10, 15),
        period_end=date(2026, 11, 14),
        accounting_month=date(2026, 12, 1),
        total_amount=Decimal(total),
        notes="Тестовое начисление",
        created_at=datetime(2026, 11, 15, tzinfo=timezone.utc),
    )
    lines = build_lines(item.id, [
        AccrualLineCreate(service_type_code="hot_water", amount=amount) for amount in amounts
    ])
    for index, line in enumerate(lines, start=1):
        line.id = index

    response = to_accrual_response(item, lines)

    assert response.id == 7
    assert response.property_id == 3
    assert response.accounting_month == date(2026, 12, 1)
    assert response.total_amount == f"{Decimal(total):.2f}"
    assert response.unallocated_amount == remaining
    assert [line.amount for line in response.lines] == [f"{Decimal(amount):.2f}" for amount in amounts]
    assert [line.id for line in response.lines] == list(range(1, len(amounts) + 1))
    allocated = sum((Decimal(line.amount) for line in response.lines), Decimal("0"))
    assert allocated + Decimal(response.unallocated_amount) == Decimal(response.total_amount)
