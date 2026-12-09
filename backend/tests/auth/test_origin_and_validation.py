import asyncio

import pytest
from fastapi import HTTPException, Response
from pydantic import ValidationError

from app import auth


@pytest.mark.parametrize("headers", [
    {},
    {"origin": "http://127.0.0.1:8765"},
    {"origin": "http://127.0.0.1:8765", "sec-fetch-site": "same-origin"},
    {"sec-fetch-site": "none"},
])
def test_same_origin_and_nonbrowser_requests_are_allowed(request_factory, headers):
    auth.require_same_origin(request_factory(headers=headers))


@pytest.mark.parametrize("headers", [
    {"origin": "https://external.example"},
    {"origin": "http://127.0.0.1:5173"},
    {"origin": "https://127.0.0.1:8765"},
    {"origin": "null"},
    {"sec-fetch-site": "cross-site"},
    {"origin": "http://127.0.0.1:8765", "sec-fetch-site": "cross-site"},
    {"origin": "https://external.example", "sec-fetch-site": "same-site"},
])
def test_foreign_origins_and_cross_site_requests_are_forbidden(request_factory, headers):
    with pytest.raises(HTTPException) as error:
        auth.require_same_origin(request_factory(headers=headers))
    assert error.value.status_code == 403


def test_origin_check_uses_the_actual_host_and_scheme(request_factory):
    auth.require_same_origin(request_factory(
        host="utility.example", scheme="https", headers={"origin": "https://utility.example"},
    ))


@pytest.mark.parametrize("email", ["not-an-email", "user@", "@example.com"])
def test_registration_rejects_invalid_email(email):
    with pytest.raises(ValidationError):
        auth.RegisterRequest(email=email, password="TestPassword123!")


@pytest.mark.parametrize("length", [0, 7, 129])
def test_registration_rejects_password_outside_allowed_length(length):
    with pytest.raises(ValidationError):
        auth.RegisterRequest(email="tests@example.com", password="x" * length)


@pytest.mark.parametrize("length", [8, 128])
def test_registration_accepts_password_length_boundaries(length):
    payload = auth.RegisterRequest(email="tests@example.com", password="x" * length)
    assert len(payload.password) == length


@pytest.mark.parametrize("payload", [
    {}, {"email": "tests@example.com"}, {"password": "TestPassword123!"},
    {"email": "invalid", "password": "TestPassword123!"},
])
def test_login_requires_both_credentials_and_valid_email(payload):
    with pytest.raises(ValidationError):
        auth.LoginRequest(**payload)


@pytest.mark.parametrize("content_type", ["application/json", "text/plain", "multipart/form-data"])
def test_docs_login_rejects_unsupported_request_format(request_factory, content_type):
    request = request_factory(path="/auth/token", headers={"content-type": content_type}, body=b"{}")
    with pytest.raises(HTTPException) as error:
        asyncio.run(auth.login_for_docs(request, Response()))
    assert error.value.status_code == 415


@pytest.mark.parametrize("body", [
    b"", b"username=tests%40example.com", b"password=secret",
    b"username=&password=secret",
    b"username=one&username=two&password=secret",
    b"username=one&password=secret&password=another",
    b"\xff",
])
def test_docs_login_rejects_incomplete_ambiguous_or_invalid_form(request_factory, body):
    request = request_factory(
        path="/auth/token", headers={"content-type": "application/x-www-form-urlencoded"}, body=body,
    )
    with pytest.raises(HTTPException) as error:
        asyncio.run(auth.login_for_docs(request, Response()))
    assert error.value.status_code == 422


def test_docs_login_decodes_form_and_delegates_credentials_without_database(request_factory, monkeypatch):
    captured = {}
    expected = auth.AccessTokenResponse(access_token="test-access-token")

    def capture_credentials(email, password, response):
        captured.update(email=email, password=password)
        return expected

    monkeypatch.setattr(auth, "issue_tokens", capture_credentials)
    request = request_factory(
        path="/auth/token",
        headers={"content-type": "application/x-www-form-urlencoded; charset=UTF-8"},
        body=b"username=tests%2Bdocs%40example.com&password=Test%2BPassword%21",
    )
    response = asyncio.run(auth.login_for_docs(request, Response()))
    assert response is expected
    assert captured == {"email": "tests+docs@example.com", "password": "Test+Password!"}
