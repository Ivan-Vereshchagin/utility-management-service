from datetime import datetime, timedelta, timezone
from uuid import UUID

import jwt
import pytest
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials

from app import auth


def reject_token(token):
    credentials = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)
    with pytest.raises(HTTPException) as error:
        auth.get_current_user(credentials, None)
    assert error.value.status_code == 401
    assert error.value.headers == {"WWW-Authenticate": "Bearer"}


def test_access_token_identifies_user_has_expected_audience_and_lifetime(auth_settings):
    before = int(datetime.now(timezone.utc).timestamp())
    token = auth.create_access_token(42, auth_settings.jwt_secret)
    after = int(datetime.now(timezone.utc).timestamp())
    claims = jwt.decode(
        token, auth_settings.jwt_secret, algorithms=["HS256"],
        audience="utility-management-api", issuer="utility-management-api",
    )

    assert jwt.get_unverified_header(token)["alg"] == "HS256"
    assert claims["sub"] == "42"
    assert claims["type"] == "access"
    assert before <= claims["iat"] <= after
    assert claims["exp"] - claims["iat"] == 15 * 60
    assert UUID(claims["jti"]).version == 4
    assert not {"password", "password_hash", "refresh_token"} & claims.keys()


def test_tokens_created_for_same_user_have_different_identifiers(auth_settings):
    first = auth.create_access_token(42, auth_settings.jwt_secret)
    second = auth.create_access_token(42, auth_settings.jwt_secret)

    def decode(token):
        return jwt.decode(token, auth_settings.jwt_secret, algorithms=["HS256"], audience="utility-management-api")

    assert decode(first)["jti"] != decode(second)["jti"]


@pytest.mark.parametrize("missing", ["exp", "iat", "sub", "aud", "iss"])
def test_tokens_without_required_claims_are_rejected(signed_token, missing):
    reject_token(signed_token(remove=[missing]))


@pytest.mark.parametrize("updates", [
    {"type": "refresh"},
    {"type": None},
    {"aud": "another-service"},
    {"iss": "another-service"},
    {"sub": "0"},
    {"sub": "-1"},
    {"sub": "not-a-user-id"},
    {"sub": "1.5"},
    {"sub": None},
    {"sub": 42},
])
def test_invalid_identity_type_or_recipient_is_rejected(signed_token, updates):
    reject_token(signed_token(updates))


def test_token_without_access_type_is_rejected(signed_token):
    reject_token(signed_token(remove=["type"]))


@pytest.mark.parametrize("time_case", ["expired", "future-issued", "not-yet-valid"])
def test_invalid_token_time_is_rejected(signed_token, time_case):
    now = datetime.now(timezone.utc)
    updates = {
        "expired": {"iat": now - timedelta(hours=2), "exp": now - timedelta(hours=1)},
        "future-issued": {"iat": now + timedelta(hours=1), "exp": now + timedelta(hours=2)},
        "not-yet-valid": {"nbf": now + timedelta(hours=1)},
    }[time_case]
    reject_token(signed_token(updates))


def test_token_signed_with_another_key_is_rejected(signed_token):
    reject_token(signed_token(key="another-test-secret-that-does-not-match-the-configured-key-0123456789"))


@pytest.mark.parametrize("algorithm", ["HS384", "HS512", "none"])
def test_nonconfigured_signing_algorithm_is_rejected(signed_token, algorithm):
    reject_token(signed_token(algorithm=algorithm, key="" if algorithm == "none" else None))


@pytest.mark.parametrize("token", ["", "not-a-jwt", "a.b.c", "Bearer token", "eyJhbGciOiJIUzI1NiJ9.e30.invalid"])
def test_malformed_token_is_rejected(token):
    reject_token(token)


@pytest.mark.parametrize("scheme", [None, "Basic", "Digest"])
def test_missing_or_nonbearer_credentials_are_rejected(scheme):
    credentials = None if scheme is None else HTTPAuthorizationCredentials(scheme=scheme, credentials="unused")
    with pytest.raises(HTTPException) as error:
        auth.get_current_user(credentials, None)
    assert error.value.status_code == 401
    assert error.value.headers == {"WWW-Authenticate": "Bearer"}


def test_valid_jwt_reaches_database_availability_check(signed_token, monkeypatch):
    # Подтверждаем проверку JWT, но не подменяем получение реального пользователя.
    monkeypatch.setattr(auth, "get_engine", lambda: None)
    credentials = HTTPAuthorizationCredentials(scheme="bearer", credentials=signed_token())
    with pytest.raises(HTTPException) as error:
        auth.get_current_user(credentials, None)
    assert error.value.status_code == 503
    assert error.value.detail == "База данных не настроена"


@pytest.mark.parametrize("secret", [None, "", "x" * 31])
def test_missing_or_short_jwt_key_produces_configuration_error(auth_settings, secret):
    auth_settings.jwt_secret = secret
    with pytest.raises(HTTPException) as error:
        auth.get_jwt_secret()
    assert error.value.status_code == 503


def test_minimum_length_jwt_key_is_accepted(auth_settings):
    auth_settings.jwt_secret = "x" * 32
    assert auth.get_jwt_secret() == "x" * 32
