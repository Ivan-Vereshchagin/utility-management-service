import pytest

from app import accruals


@pytest.fixture(autouse=True)
def forbid_accrual_database(monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail("Проверки валидации начислений не должны обращаться к БД")

    monkeypatch.setattr(accruals, "get_engine", forbidden)
    monkeypatch.setattr(accruals, "Session", forbidden)


@pytest.fixture
def accrual_payload():
    return {
        "period_start": "2026-10-01",
        "period_end": "2026-10-31",
        "total_amount": "100.00",
    }


@pytest.fixture
def line_payload():
    return {"service_type_code": "cold_water", "amount": "25.00"}
