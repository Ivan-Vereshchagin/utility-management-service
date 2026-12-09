import json
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from http.cookies import SimpleCookie

import pytest
from fastapi import Response

from app import auth


def refresh_cookie(response):
    cookies = SimpleCookie()
    cookies.load(response.headers["set-cookie"])
    return cookies["ums_refresh_token"]


@pytest.mark.parametrize("secure", [False, True])
def test_refresh_cookie_has_expected_scope_and_security_attributes(auth_settings, secure):
    auth_settings.refresh_cookie_secure = secure
    response = Response()
    expires = datetime(2030, 1, 2, 12, 30, tzinfo=timezone(timedelta(hours=3)))
    auth.set_refresh_cookie(response, "test-refresh-value", expires)
    cookie = refresh_cookie(response)

    assert cookie.value == "test-refresh-value"
    assert cookie["path"] == "/auth"
    assert cookie["httponly"] is True
    assert cookie["samesite"] == "lax"
    assert bool(cookie["secure"]) is secure
    assert cookie["domain"] == ""
    assert parsedate_to_datetime(cookie["expires"]) == expires.astimezone(timezone.utc)
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("secure", [False, True])
def test_clearing_cookie_uses_same_scope_and_disables_caching(auth_settings, secure):
    auth_settings.refresh_cookie_secure = secure
    response = Response()
    auth.clear_refresh_cookie(response)
    cookie = refresh_cookie(response)

    assert cookie.value == ""
    assert cookie["max-age"] == "0"
    assert cookie["path"] == "/auth"
    assert cookie["httponly"] is True
    assert cookie["samesite"] == "lax"
    assert bool(cookie["secure"]) is secure
    assert response.headers["cache-control"] == "no-store"


def test_invalid_refresh_response_clears_cookie_and_returns_unauthorized():
    response = auth.invalid_refresh_response()
    assert response.status_code == 401
    assert json.loads(response.body)["detail"]
    assert refresh_cookie(response)["max-age"] == "0"
    assert response.headers["cache-control"] == "no-store"


def test_refresh_without_cookie_does_not_need_database_or_jwt_key(request_factory, auth_settings):
    auth_settings.jwt_secret = None
    response = auth.refresh(request_factory(), Response())
    assert response.status_code == 401
    assert refresh_cookie(response)["max-age"] == "0"


def test_logout_without_cookie_still_clears_browser_cookie(request_factory):
    response = Response()
    auth.logout(request_factory(path="/auth/logout"), response)
    assert refresh_cookie(response)["max-age"] == "0"
    assert response.headers["cache-control"] == "no-store"
