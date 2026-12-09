from datetime import datetime, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import auth, receipts
from app.config import Settings


@pytest.fixture(autouse=True)
def isolate_receipt_api(monkeypatch):
    settings = Settings(
        _env_file=None, database_url=None,
        jwt_secret="ums-receipt-tests-secret-that-is-never-used-outside-tests-0123456789",
    )
    monkeypatch.setattr(auth, "Settings", lambda: settings)

    def forbid_database(*args, **kwargs):
        pytest.fail("HTTP-проверки квитанций не должны обращаться к БД")

    def forbid_model(*args, **kwargs):
        pytest.fail("HTTP-проверки не должны создавать настоящую OCR-модель")

    monkeypatch.setattr(auth, "get_engine", forbid_database)
    monkeypatch.setattr(auth, "Session", forbid_database)
    monkeypatch.setattr(receipts, "RapidOCR", forbid_model)
    monkeypatch.setattr(receipts, "_ocr_engine", None)


@pytest.fixture
def receipt_app():
    app = FastAPI()
    app.include_router(receipts.router)
    yield app
    app.dependency_overrides.clear()


@pytest.fixture
def client(receipt_app):
    with TestClient(receipt_app) as test_client:
        yield test_client


@pytest.fixture
def authorized_client(receipt_app):
    receipt_app.dependency_overrides[auth.get_current_user] = lambda: auth.RegisterResponse(
        id=7, email="receipt-tests@example.com", created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
    )
    with TestClient(receipt_app) as test_client:
        yield test_client
