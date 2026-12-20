from datetime import datetime, timedelta, timezone

import jwt
import pytest
from starlette.requests import Request

from app import auth
from app.config import Settings


@pytest.fixture(autouse=True)
def auth_settings(monkeypatch):
    settings = Settings(
        _env_file=None,
        database_url=None,
        jwt_secret="ums-unit-tests-secret-that-is-never-used-outside-tests-0123456789-abcdef",
        refresh_cookie_secure=False,
    )
    monkeypatch.setattr(auth, "Settings", lambda: settings)

    def forbid_database(*args, **kwargs):
        pytest.fail("Этот этап тестов не должен обращаться к БД")

    monkeypatch.setattr(auth, "get_engine", forbid_database)
    monkeypatch.setattr(auth, "Session", forbid_database)
    return settings


@pytest.fixture
def signed_token(auth_settings):
    def create(updates=None, *, remove=(), key=None, algorithm="HS256"):
        now = datetime.now(timezone.utc)
        claims = {
            "sub": "42",
            "type": "access",
            "aud": "utility-management-api",
            "iss": "utility-management-api",
            "iat": now - timedelta(minutes=1),
            "exp": now + timedelta(minutes=15),
        }
        claims.update(updates or {})
        for field in remove:
            claims.pop(field, None)
        return jwt.encode(
            claims,
            auth_settings.jwt_secret if key is None else key,
            algorithm=algorithm,
        )

    return create


@pytest.fixture
def request_factory():
    def create(*, path="/auth/refresh", scheme="http", host="127.0.0.1:8765", headers=None, body=b""):
        request_headers = {"host": host, **(headers or {})}
        scope = {
            "type": "http",
            "http_version": "1.1",
            "method": "POST",
            "scheme": scheme,
            "path": path,
            "root_path": "",
            "query_string": b"",
            "headers": [(key.lower().encode("ascii"), value.encode("ascii")) for key, value in request_headers.items()],
            "server": ("127.0.0.1", 8765),
            "client": ("127.0.0.1", 12345),
        }
        delivered = False

        async def receive():
            nonlocal delivered
            if delivered:
                return {"type": "http.disconnect"}
            delivered = True
            return {"type": "http.request", "body": body, "more_body": False}

        return Request(scope, receive)

    return create
