import pytest
from pydantic import ValidationError

from app.accruals import AccrualCreate, AccrualLineCreate


def validate_amount(target, amount, accrual_payload, line_payload):
    if target == "total":
        return AccrualCreate(**{**accrual_payload, "total_amount": amount}).total_amount
    return AccrualLineCreate(**{**line_payload, "amount": amount}).amount


@pytest.mark.parametrize("target", ["total", "line"])
@pytest.mark.parametrize("amount", ["0", "0.00", "0.01", "12", "12.3", "12.34", "999999999999.99"])
def test_money_accepts_zero_kopeks_and_maximum_supported_amount(target, amount, accrual_payload, line_payload):
    assert validate_amount(target, amount, accrual_payload, line_payload) == amount


@pytest.mark.parametrize("target", ["total", "line"])
@pytest.mark.parametrize("amount", [
    "-1.00", "-0.00", "+1", "1.001", "1,50", "1e3", "NaN", "Infinity", "",
    " 1.00", "1.00 ", "01.00", "1000000000000.00", 0, 1.2, True, None,
])
def test_money_rejects_negative_values_ambiguous_format_and_numeric_json(target, amount, accrual_payload, line_payload):
    with pytest.raises(ValidationError) as error:
        validate_amount(target, amount, accrual_payload, line_payload)
    field = "total_amount" if target == "total" else "amount"
    assert any(item["loc"] == (field,) for item in error.value.errors())


@pytest.mark.parametrize(("total", "amounts"), [
    ("0.00", []),
    ("100.00", []),
    ("0.00", ["0.00"]),
    ("100.00", ["25.00", "30.00"]),
    ("0.30", ["0.10", "0.20"]),
    ("1.00", ["0.01"] * 100),
    ("999999999999.99", ["999999999999.98", "0.01"]),
])
def test_unallocated_part_and_exact_decimal_totals_are_allowed(accrual_payload, total, amounts):
    payload = {
        **accrual_payload,
        "total_amount": total,
        "lines": [{"service_type_code": "hot_water", "amount": amount} for amount in amounts],
    }
    accrual = AccrualCreate(**payload)
    assert accrual.total_amount == total
    assert [line.amount for line in accrual.lines] == amounts


@pytest.mark.parametrize(("total", "amounts"), [
    ("0.00", ["0.01"]),
    ("100.00", ["100.01"]),
    ("0.30", ["0.10", "0.21"]),
    ("1.00", ["0.01"] * 101),
    ("999999999999.99", ["999999999999.99", "0.01"]),
])
def test_service_sum_cannot_exceed_total_even_by_one_kopek(accrual_payload, total, amounts):
    with pytest.raises(ValidationError) as error:
        AccrualCreate(**{
            **accrual_payload,
            "total_amount": total,
            "lines": [{"service_type_code": "hot_water", "amount": amount} for amount in amounts],
        })
    assert "Сумма строк услуг превышает" in str(error.value)


def test_components_of_one_service_can_be_separate_lines(accrual_payload):
    accrual = AccrualCreate(**{
        **accrual_payload,
        "total_amount": "919.27",
        "lines": [
            {"service_type_code": "hot_water", "description": "Вода", "amount": "205.79"},
            {"service_type_code": "hot_water", "description": "Подогрев", "amount": "713.48"},
        ],
    })
    assert len(accrual.lines) == 2
    assert [line.description for line in accrual.lines] == ["Вода", "Подогрев"]
