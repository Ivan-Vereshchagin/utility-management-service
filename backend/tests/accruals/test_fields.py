from datetime import date

import pytest
from pydantic import ValidationError

from app.accruals import AccrualCreate, AccrualLineCreate


@pytest.mark.parametrize(("start", "end"), [
    ("2026-10-01", "2026-10-31"),
    ("2026-10-15", "2026-10-15"),
    ("2026-10-15", "2026-11-14"),
    ("2024-02-29", "2024-03-01"),
])
def test_month_arbitrary_interval_and_single_day_are_allowed(accrual_payload, start, end):
    accrual = AccrualCreate(**{**accrual_payload, "period_start": start, "period_end": end})
    assert accrual.period_start == date.fromisoformat(start)
    assert accrual.period_end == date.fromisoformat(end)


def test_reversed_period_is_rejected(accrual_payload):
    with pytest.raises(ValidationError) as error:
        AccrualCreate(**{**accrual_payload, "period_start": "2026-11-01"})
    assert "Начало периода не может быть позже" in str(error.value)


@pytest.mark.parametrize("field", ["period_start", "period_end"])
@pytest.mark.parametrize("value", ["2026-02-30", "not-a-date", "", None])
def test_invalid_or_empty_period_date_is_rejected(accrual_payload, field, value):
    with pytest.raises(ValidationError) as error:
        AccrualCreate(**{**accrual_payload, field: value})
    assert any(item["loc"] == (field,) for item in error.value.errors())


@pytest.mark.parametrize("field", ["period_start", "period_end", "total_amount"])
def test_required_accrual_fields_cannot_be_omitted(accrual_payload, field):
    accrual_payload.pop(field)
    with pytest.raises(ValidationError) as error:
        AccrualCreate(**accrual_payload)
    assert any(item["loc"] == (field,) and item["type"] == "missing" for item in error.value.errors())


@pytest.mark.parametrize("month", [None, "2026-10-01", "2026-09-01", "2027-01-01"])
def test_accounting_month_is_optional_and_can_differ_from_period(accrual_payload, month):
    accrual = AccrualCreate(**{**accrual_payload, "accounting_month": month})
    assert accrual.accounting_month == (None if month is None else date.fromisoformat(month))


@pytest.mark.parametrize("month", ["2026-10-02", "2026-10-31", "2024-02-29"])
def test_accounting_month_must_be_first_day(accrual_payload, month):
    with pytest.raises(ValidationError) as error:
        AccrualCreate(**{**accrual_payload, "accounting_month": month})
    assert "Месяц учёта нужно указывать первым числом" in str(error.value)


def test_optional_fields_and_service_breakdown_can_be_omitted(accrual_payload):
    accrual = AccrualCreate(**accrual_payload)
    assert accrual.accounting_month is None
    assert accrual.notes is None
    assert accrual.lines == []


@pytest.mark.parametrize(("field", "value", "expected"), [
    (field, value, expected)
    for field in ("notes", "description")
    for value, expected in [(None, None), ("", None), (" \t\n ", None), ("  Проверка\n", "Проверка")]
])
def test_optional_text_is_trimmed_and_empty_text_becomes_none(accrual_payload, line_payload, field, value, expected):
    model = (AccrualCreate(**{**accrual_payload, field: value}) if field == "notes"
             else AccrualLineCreate(**{**line_payload, field: value}))
    assert getattr(model, field) == expected


@pytest.mark.parametrize(("field", "limit"), [("notes", 1000), ("description", 255)])
def test_text_limits_apply_after_trimming(accrual_payload, line_payload, field, limit):
    model_type = AccrualCreate if field == "notes" else AccrualLineCreate
    payload = accrual_payload if field == "notes" else line_payload
    accepted = model_type(**{**payload, field: " " + "x" * limit + " "})
    assert len(getattr(accepted, field)) == limit
    with pytest.raises(ValidationError) as error:
        model_type(**{**payload, field: "x" * (limit + 1)})
    assert any(item["loc"] == (field,) for item in error.value.errors())


@pytest.mark.parametrize("code", ["", "x" * 41])
def test_service_code_length_limits(line_payload, code):
    with pytest.raises(ValidationError) as error:
        AccrualLineCreate(**{**line_payload, "service_type_code": code})
    assert any(item["loc"] == ("service_type_code",) for item in error.value.errors())


def test_code_validation_does_not_claim_to_check_database_catalog(line_payload):
    line = AccrualLineCreate(**{**line_payload, "service_type_code": "not_in_catalog"})
    assert line.service_type_code == "not_in_catalog"
