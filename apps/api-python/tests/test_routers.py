from datetime import UTC, datetime

import bcrypt
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, insert
from sqlmodel import Session, SQLModel, create_engine, select
from sqlmodel.pool import StaticPool

from app.config import AUTH_RATE_LIMIT_MAX
from app.database import get_session
from app.limiter import limiter
from app.main import app
from app.models.dbmodels import Message, Thread, ThreadMessage, User
from app.routers import auth as auth_router
from app.utilites.password import (
    create_access_token,
    create_refresh_token,
    decode_token,
    generate_hashed_password,
    token_claims,
)

_current_session = None


@pytest.fixture(name="session")
def session_fixture():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    global _current_session
    with Session(engine) as session:
        _current_session = session
        yield session
    _current_session = None


@pytest.fixture(name="client")
def client_fixture(session):
    def override_get_session():
        yield session

    limiter._storage.reset()
    app.dependency_overrides[get_session] = override_get_session
    yield TestClient(app)
    app.dependency_overrides.clear()


def make_user(session, username="alice", email="alice@example.com", password="secret"):
    user = User(
        username=username,
        email=email,
        first_name="Alice",
        last_name="Smith",
        device_address="aa:bb:cc:dd:ee:ff",
        password_hash=generate_hashed_password(password),
    )
    session.add(user)
    session.commit()
    session.refresh(user)
    return user


def auth_headers(username="alice"):
    user = _current_session.exec(select(User).where(User.username == username)).one()
    token = create_access_token(token_claims(user))
    return {"Authorization": f"Bearer {token}"}


def error_body(resp):
    """Error envelope with its per-request requestId removed, after checking it matches the X-Request-ID header."""
    body = resp.json()
    assert body["error"].pop("requestId") == resp.headers["x-request-id"]
    return body


def refresh_set_cookie(resp):
    """The mb_refresh_token Set-Cookie header from a response."""
    return next(h for h in resp.headers.get_list("set-cookie") if h.startswith("mb_refresh_token="))


def login_refresh_token(resp):
    return refresh_set_cookie(resp).split(";")[0].removeprefix("mb_refresh_token=")


def post_refresh(client, refresh_token):
    return client.post("/v1/auth/refresh", headers={"Cookie": f"mb_refresh_token={refresh_token}"})


# ── /users/auth ───────────────────────────────────────────────────────────────


def test_auth_returns_token(client, session):
    make_user(session)
    resp = client.post("/v1/auth", json={"username": "alice", "password": "secret"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["username"] == "alice"
    assert "token" in body
    assert "refreshToken" not in body
    assert body["token_type"] == "bearer"


def test_auth_sets_refresh_token_cookie(client, session):
    make_user(session)
    resp = client.post("/v1/auth", json={"username": "alice", "password": "secret"})
    cookie = refresh_set_cookie(resp)
    assert "HttpOnly" in cookie
    assert "Secure" in cookie
    assert "SameSite=strict" in cookie
    assert "Path=/v1/auth/refresh" in cookie
    assert "Max-Age=604800" in cookie
    assert decode_token(login_refresh_token(resp))["type"] == "refresh"


def test_auth_failure_sets_no_refresh_cookie(client, session):
    make_user(session)
    resp = client.post("/v1/auth", json={"username": "alice", "password": "wrong"})
    assert resp.status_code == 401
    assert "set-cookie" not in resp.headers


def test_logout_clears_refresh_token_cookie(client):
    resp = client.post("/v1/auth/logout")
    assert resp.status_code == 204
    cookie = refresh_set_cookie(resp)
    assert cookie.startswith('mb_refresh_token="";')
    assert "Max-Age=0" in cookie
    assert "Path=/v1/auth/refresh" in cookie


def test_cors_allows_credentials_from_frontend_origin(client):
    resp = client.post("/v1/auth/logout", headers={"Origin": "http://localhost"})
    assert resp.headers["access-control-allow-credentials"] == "true"
    assert resp.headers["access-control-allow-origin"] == "http://localhost"


def test_cors_rejects_an_unlisted_origin(client):
    resp = client.post("/v1/auth/logout", headers={"Origin": "https://evil.example.com"})
    assert "access-control-allow-origin" not in resp.headers


def test_auth_wrong_password(client, session):
    make_user(session)
    resp = client.post("/v1/auth", json={"username": "alice", "password": "wrong"})
    assert resp.status_code == 401


def test_auth_unknown_user(client, session):
    resp = client.post("/v1/auth", json={"username": "ghost", "password": "x"})
    assert resp.status_code == 401


def spy_compare_password(monkeypatch):
    calls = []
    original_compare_password = auth_router.compare_password

    def spy(password, hashed_password):
        calls.append((password, hashed_password))
        return original_compare_password(password, hashed_password)

    monkeypatch.setattr(auth_router, "compare_password", spy)
    return calls


def test_auth_unknown_user_same_response_as_wrong_password(client, session):
    make_user(session)
    wrong_password = client.post("/v1/auth", json={"username": "alice", "password": "wrong"})
    unknown_user = client.post("/v1/auth", json={"username": "ghost", "password": "wrong"})
    assert unknown_user.status_code == wrong_password.status_code == 401
    assert error_body(unknown_user) == error_body(wrong_password)


def test_auth_unknown_user_runs_bcrypt_against_dummy_hash(client, session, monkeypatch):
    calls = spy_compare_password(monkeypatch)
    resp = client.post("/v1/auth", json={"username": "ghost", "password": "x"})
    assert resp.status_code == 401
    assert calls == [("x", auth_router.DUMMY_PASSWORD_HASH)]


def test_auth_unknown_email_runs_bcrypt_against_dummy_hash(client, session, monkeypatch):
    make_user(session)
    calls = spy_compare_password(monkeypatch)
    resp = client.post("/v1/auth", json={"username": "ghost@example.com", "password": "x"})
    assert resp.status_code == 401
    assert calls == [("x", auth_router.DUMMY_PASSWORD_HASH)]


def test_auth_unknown_user_with_empty_password_runs_bcrypt(client, session, monkeypatch):
    calls = spy_compare_password(monkeypatch)
    resp = client.post("/v1/auth", json={"username": "", "password": ""})
    assert resp.status_code == 401
    assert calls == [("", auth_router.DUMMY_PASSWORD_HASH)]


def test_auth_existing_user_compares_against_real_hash_only(client, session, monkeypatch):
    user = make_user(session)
    calls = spy_compare_password(monkeypatch)
    resp = client.post("/v1/auth", json={"username": "alice", "password": "wrong"})
    assert resp.status_code == 401
    assert calls == [("wrong", user.password_hash)]


def test_auth_dummy_password_never_authenticates(client, session):
    resp = client.post("/v1/auth", json={"username": "ghost", "password": "dummy-password-for-timing-equalization"})
    assert resp.status_code == 401


def bcrypt_cost(password_hash):
    return int(password_hash.split("$")[2])


def test_dummy_hash_uses_same_bcrypt_cost_as_real_hashes():
    real_hash = generate_hashed_password("secret")
    assert bcrypt_cost(auth_router.DUMMY_PASSWORD_HASH) == bcrypt_cost(real_hash)


def test_dummy_hash_uses_same_bcrypt_cost_as_node_api_hashes():
    node_hash = bcrypt.hashpw(b"secret", bcrypt.gensalt(rounds=12)).decode("utf-8")
    assert bcrypt_cost(auth_router.DUMMY_PASSWORD_HASH) == bcrypt_cost(node_hash) == 12


def test_auth_with_node_api_style_hash(client, session):
    node_hash = bcrypt.hashpw(b"secret", bcrypt.gensalt(rounds=12)).decode("utf-8")
    make_user(session)
    user = session.exec(select(User).where(User.username == "alice")).one()
    user.password_hash = node_hash
    session.add(user)
    session.commit()
    assert client.post("/v1/auth", json={"username": "alice", "password": "secret"}).status_code == 200
    assert client.post("/v1/auth", json={"username": "alice", "password": "wrong"}).status_code == 401


def test_auth_password_over_72_bytes_returns_401(client, session):
    make_user(session)
    resp = client.post("/v1/auth", json={"username": "alice", "password": "a" * 73})
    assert resp.status_code == 401


def test_auth_multibyte_password_over_72_bytes_returns_401(client, session):
    make_user(session)
    resp = client.post("/v1/auth", json={"username": "alice", "password": "é" * 37})
    assert resp.status_code == 401


def test_auth_password_over_72_bytes_unknown_user_returns_401(client, session):
    resp = client.post("/v1/auth", json={"username": "ghost", "password": "a" * 1000})
    assert resp.status_code == 401


def test_auth_multibyte_password_over_72_bytes_unknown_user_returns_401(client, session):
    resp = client.post("/v1/auth", json={"username": "ghost", "password": "é" * 37})
    assert resp.status_code == 401


def test_auth_password_of_exactly_72_bytes_succeeds(client, session):
    make_user(session, password="a" * 72)
    resp = client.post("/v1/auth", json={"username": "alice", "password": "a" * 72})
    assert resp.status_code == 200


def test_auth_with_email(client, session):
    make_user(session, email="alice@example.com")
    resp = client.post("/v1/auth", json={"username": "alice@example.com", "password": "secret"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["username"] == "alice"
    assert "token" in body


def test_auth_rate_limit_blocks_after_max_attempts(client, session):
    limit = AUTH_RATE_LIMIT_MAX
    for i in range(limit):
        resp = client.post("/v1/auth", json={"username": "nobody", "password": "wrong"})
        assert resp.status_code != 429, f"request {i + 1} blocked too early"
    resp = client.post("/v1/auth", json={"username": "nobody", "password": "wrong"})
    assert resp.status_code == 429
    assert resp.json()["error"]["requestId"] == resp.headers["x-request-id"]


def test_auth_rate_limit_allows_valid_login_before_limit(client, session):
    make_user(session)
    resp = client.post("/v1/auth", json={"username": "alice", "password": "secret"})
    assert resp.status_code == 200
    assert "token" in resp.json()


def test_refresh_token_returns_new_access_token(client, session):
    make_user(session)
    login = client.post("/v1/auth", json={"username": "alice", "password": "secret"})
    resp = post_refresh(client, login_refresh_token(login))
    assert resp.status_code == 200
    assert "token" in resp.json()


def test_refresh_token_rejects_missing_cookie(client, session):
    user = make_user(session)
    resp = client.post("/v1/auth/refresh", json={"refreshToken": create_refresh_token(token_claims(user))})
    assert resp.status_code == 401


def test_refresh_token_rejects_invalid_token(client, session):
    resp = post_refresh(client, "not.a.valid.token")
    assert resp.status_code == 401


def test_refresh_token_rejects_access_token_as_refresh(client, session):
    make_user(session)
    login = client.post("/v1/auth", json={"username": "alice", "password": "secret"})
    access_token = login.json()["token"]
    resp = post_refresh(client, access_token)

    assert resp.status_code == 401


def test_refresh_token_rejected_as_access_token(client, session):
    make_user(session)
    login = client.post("/v1/auth", json={"username": "alice", "password": "secret"})
    refresh_token = login_refresh_token(login)
    resp = client.get("/v1/users/", headers={"Authorization": f"Bearer {refresh_token}"})

    assert resp.status_code == 401


# ── Token identity ────────────────────────────────────────────────────────────


def test_auth_token_subject_is_user_id(client, session):
    user = make_user(session)
    login = client.post("/v1/auth", json={"username": "alice", "password": "secret"})
    assert decode_token(login.json()["token"])["sub"] == str(user.id)
    assert decode_token(login_refresh_token(login))["sub"] == str(user.id)


def _signed_token(user, **overrides):
    from datetime import UTC, datetime, timedelta

    import jwt

    from app.config import JWT_AUDIENCE, JWT_ISSUER, JWT_SECRET

    claims = {
        **token_claims(user),
        "exp": datetime.now(UTC) + timedelta(minutes=5),
        "iss": JWT_ISSUER,
        "aud": JWT_AUDIENCE,
        **overrides,
    }
    claims = {k: v for k, v in claims.items() if v is not None}
    return jwt.encode(claims, JWT_SECRET, algorithm="HS256")


def test_issued_tokens_include_issuer_and_audience(client, session):
    from app.config import JWT_AUDIENCE, JWT_ISSUER

    make_user(session)
    login = client.post("/v1/auth", json={"username": "alice", "password": "secret"})
    for token in (login.json()["token"], login_refresh_token(login)):
        payload = decode_token(token)
        assert payload["iss"] == JWT_ISSUER
        assert payload["aud"] == JWT_AUDIENCE


def test_token_with_matching_issuer_and_audience_accepted(client, session):
    user = make_user(session)
    resp = client.get("/v1/users/", headers={"Authorization": f"Bearer {_signed_token(user)}"})
    assert resp.status_code == 200


@pytest.mark.parametrize(
    "overrides",
    [
        {"iss": None},
        {"aud": None},
        {"iss": "some-other-service"},
        {"aud": "some-other-audience"},
    ],
)
def test_token_with_missing_or_wrong_issuer_or_audience_rejected(client, session, overrides):
    user = make_user(session)
    token = _signed_token(user, **overrides)
    resp = client.get("/v1/users/", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 401
    assert decode_token(token) is None


def test_refresh_token_with_wrong_audience_rejected(client, session):
    user = make_user(session)
    token = _signed_token(user, type="refresh", aud="some-other-audience")
    resp = post_refresh(client, token)
    assert resp.status_code == 401


def test_legacy_username_subject_token_rejected(client, session):
    make_user(session)
    token = create_access_token({"sub": "alice"})
    resp = client.get("/v1/users/", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 401


def test_token_without_subject_rejected(client, session):
    make_user(session)
    token = create_access_token({})
    resp = client.get("/v1/users/", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 401


def test_deleted_user_token_rejected(client, session):
    user = make_user(session)
    headers = auth_headers()
    session.delete(user)
    session.commit()
    resp = client.get("/v1/users/", headers=headers)
    assert resp.status_code == 401


def test_deleted_user_token_does_not_authenticate_new_user_with_same_username(client, session):
    old_alice = make_user(session)
    make_user(session, username="bob", email="bob@example.com")
    old_headers = auth_headers()
    session.delete(old_alice)
    session.commit()
    new_alice = make_user(session)
    assert new_alice.id != old_alice.id
    resp = client.post(
        "/v1/users/update",
        headers=old_headers,
        json={"id": new_alice.id, "userUpdate": {"firstName": "Hijacked"}},
    )
    assert resp.status_code == 401
    session.refresh(new_alice)
    assert new_alice.first_name == "Alice"


def test_token_survives_username_change(client, session):
    user = make_user(session)
    headers = auth_headers()
    resp = client.post(
        "/v1/users/update",
        headers=headers,
        json={"id": user.id, "userUpdate": {"username": "alice2"}},
    )
    assert resp.status_code == 200
    resp = client.get("/v1/users/", headers=headers)
    assert resp.status_code == 200


def test_refresh_rejected_for_deleted_user(client, session):
    user = make_user(session)
    refresh_token = create_refresh_token(token_claims(user))
    session.delete(user)
    session.commit()
    resp = post_refresh(client, refresh_token)
    assert resp.status_code == 401


def test_refresh_rejects_legacy_username_subject(client, session):
    make_user(session)
    refresh_token = create_refresh_token({"sub": "alice"})
    resp = post_refresh(client, refresh_token)
    assert resp.status_code == 401


def test_password_change_revokes_access_token(client, session):
    user = make_user(session)
    headers = auth_headers()
    resp = client.post(
        "/v1/users/update",
        headers=headers,
        json={"id": user.id, "userUpdate": {"password": "new-secret"}},
    )
    assert resp.status_code == 200
    resp = client.get("/v1/users/", headers=headers)
    assert resp.status_code == 401


def test_password_change_revokes_refresh_token(client, session):
    user = make_user(session)
    refresh_token = create_refresh_token(token_claims(user))
    client.post(
        "/v1/users/update",
        headers=auth_headers(),
        json={"id": user.id, "userUpdate": {"password": "new-secret"}},
    )
    resp = post_refresh(client, refresh_token)
    assert resp.status_code == 401


def test_login_after_password_change_issues_working_token(client, session):
    user = make_user(session)
    client.post(
        "/v1/users/update",
        headers=auth_headers(),
        json={"id": user.id, "userUpdate": {"password": "new-secret"}},
    )
    login = client.post("/v1/auth", json={"username": "alice", "password": "new-secret"})
    token = login.json()["token"]
    resp = client.get("/v1/users/", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 200


def test_non_password_update_keeps_token_valid(client, session):
    user = make_user(session)
    headers = auth_headers()
    client.post(
        "/v1/users/update",
        headers=headers,
        json={"id": user.id, "userUpdate": {"firstName": "Alicia"}},
    )
    resp = client.get("/v1/users/", headers=headers)
    assert resp.status_code == 200


def test_token_without_password_fingerprint_rejected(client, session):
    user = make_user(session)
    token = create_access_token({"sub": str(user.id)})
    resp = client.get("/v1/users/", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 401


def test_reused_user_id_does_not_accept_old_token(client, session):
    old_alice = make_user(session)
    old_headers = auth_headers()
    session.delete(old_alice)
    session.commit()
    new_user = make_user(session, username="mallory", email="mallory@example.com", password="other")
    assert new_user.id == old_alice.id
    resp = client.get("/v1/users/", headers=old_headers)
    assert resp.status_code == 401


def test_refreshed_access_token_authenticates_same_user(client, session):
    user = make_user(session)
    refresh_token = create_refresh_token(token_claims(user))
    token = post_refresh(client, refresh_token).json()["token"]
    assert decode_token(token)["sub"] == str(user.id)
    resp = client.get("/v1/users/", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 200


# ── GET /users/ ───────────────────────────────────────────────────────────────


def test_get_all_users_returns_list(client, session):
    make_user(session, username="alice", email="alice@example.com")
    make_user(session, username="bob", email="bob@example.com")
    resp = client.get("/v1/users/", headers=auth_headers())
    assert resp.status_code == 200
    data = resp.json()
    assert len(data) == 2
    usernames = {u["username"] for u in data}
    assert usernames == {"alice", "bob"}


def test_get_all_users_no_password_hash(client, session):
    make_user(session)
    resp = client.get("/v1/users/", headers=auth_headers())
    assert resp.status_code == 200
    for user in resp.json():
        assert "password_hash" not in user


def test_get_all_users_requires_auth(client):
    resp = client.get("/v1/users/")
    assert resp.status_code == 401


def test_get_all_users_invalid_token(client):
    resp = client.get("/v1/users/", headers={"Authorization": "Bearer bad.token.here"})
    assert resp.status_code == 401


def test_get_all_users_limit(client, session):
    for i in range(5):
        make_user(session, username=f"user{i}", email=f"user{i}@example.com")
    resp = client.get("/v1/users/?limit=3", headers=auth_headers("user0"))
    assert resp.status_code == 200
    assert len(resp.json()) == 3


def test_get_all_users_offset(client, session):
    for i in range(5):
        make_user(session, username=f"user{i}", email=f"user{i}@example.com")
    resp = client.get("/v1/users/?offset=3", headers=auth_headers("user0"))
    assert resp.status_code == 200
    assert len(resp.json()) == 2


def test_get_all_users_offset_and_limit_bounds_accepted(client, session):
    make_user(session)
    make_user(session, username="bob", email="bob@example.com")
    resp = client.get("/v1/users/?offset=0&limit=1", headers=auth_headers())
    assert resp.status_code == 200
    assert len(resp.json()) == 1
    resp = client.get("/v1/users/?offset=1&limit=100", headers=auth_headers())
    assert resp.status_code == 200
    assert len(resp.json()) == 1


@pytest.mark.parametrize(
    "query",
    ["offset=-1", "limit=0", "limit=-5", "limit=101"],
)
def test_get_all_users_rejects_out_of_range_pagination(client, session, query):
    make_user(session)
    resp = client.get(f"/v1/users/?{query}", headers=auth_headers())
    assert resp.status_code == 400


# ── GET /users/{user_id} ──────────────────────────────────────────────────────


def test_get_user_by_id(client, session):
    user = make_user(session)
    resp = client.get(f"/v1/users/{user.id}", headers=auth_headers())
    assert resp.status_code == 200
    assert resp.json()["username"] == "alice"


def test_get_user_by_username(client, session):
    make_user(session)
    resp = client.get("/v1/users/alice", headers=auth_headers())
    assert resp.status_code == 200
    assert resp.json()["username"] == "alice"


def test_get_user_by_email(client, session):
    make_user(session, email="alice@example.com")
    resp = client.get("/v1/users/alice@example.com", headers=auth_headers())
    assert resp.status_code == 200
    assert resp.json()["username"] == "alice"


def test_get_user_returns_camel_case(client, session):
    make_user(session)
    resp = client.get("/v1/users/alice", headers=auth_headers())
    body = resp.json()
    assert "firstName" in body
    assert "lastName" in body
    assert "deviceAddress" in body


def test_get_user_by_id_not_found(client, session):
    make_user(session)
    resp = client.get("/v1/users/9999", headers=auth_headers())
    assert resp.status_code == 404
    assert error_body(resp) == {"error": {"message": "User not found"}}


def test_get_user_by_id_requires_auth(client, session):
    user = make_user(session)
    resp = client.get(f"/v1/users/{user.id}")
    assert resp.status_code == 401


def test_get_user_no_password_hash(client, session):
    user = make_user(session)
    resp = client.get(f"/v1/users/{user.id}", headers=auth_headers())
    assert "password_hash" not in resp.json()


# ── POST /users/register ──────────────────────────────────────────────────────


def test_register_new_user(client, session):
    make_user(session)
    resp = client.post(
        "/v1/users/register",
        headers=auth_headers(),
        json={
            "username": "newuser",
            "password": "password123",
            "first_name": "New",
            "last_name": "User",
            "email": "new@example.com",
        },
    )
    assert resp.status_code == 201
    assert resp.json()["username"] == "newuser"


def test_register_duplicate_username(client, session):
    make_user(session)
    resp = client.post(
        "/v1/users/register",
        headers=auth_headers(),
        json={
            "username": "alice",
            "password": "password123",
            "first_name": "A",
            "last_name": "B",
            "email": "other@example.com",
        },
    )
    assert resp.status_code == 409


def test_register_duplicate_email(client, session):
    make_user(session)
    resp = client.post(
        "/v1/users/register",
        headers=auth_headers(),
        json={
            "username": "other",
            "password": "password123",
            "first_name": "A",
            "last_name": "B",
            "email": "alice@example.com",
        },
    )
    assert resp.status_code == 409


def test_register_requires_auth(client):
    resp = client.post(
        "/v1/users/register",
        json={
            "username": "u",
            "password": "password123",
            "first_name": "F",
            "last_name": "L",
            "email": "u@example.com",
        },
    )
    assert resp.status_code == 401


def insert_user_before_next_flush(session, username, email):
    """Simulate a concurrent request that inserts a user after the duplicate checks pass."""

    def insert_conflicting_user(sess, flush_context, instances):
        sess.connection().execute(
            insert(User).values(
                username=username,
                email=email,
                first_name="Racer",
                last_name="Racer",
                password_hash="x",
            )
        )

    event.listen(session, "before_flush", insert_conflicting_user, once=True)


def test_register_duplicate_username_race_returns_409(client, session):
    make_user(session)
    headers = auth_headers()
    insert_user_before_next_flush(session, "newuser", "racer@example.com")
    resp = client.post("/v1/users/register", headers=headers, json=register_payload())
    assert resp.status_code == 409
    assert resp.json()["error"]["message"] == "Username or email already exists"


def test_register_duplicate_email_race_returns_409(client, session):
    make_user(session)
    headers = auth_headers()
    insert_user_before_next_flush(session, "racer", "new@example.com")
    resp = client.post("/v1/users/register", headers=headers, json=register_payload())
    assert resp.status_code == 409
    assert session.exec(select(User).where(User.username == "newuser")).first() is None


def test_update_username_race_returns_409_and_keeps_user_unchanged(client, session):
    user = make_user(session)
    headers = auth_headers()
    insert_user_before_next_flush(session, "alice2", "racer@example.com")
    resp = client.post(
        "/v1/users/update",
        headers=headers,
        json={"id": user.id, "userUpdate": {"username": "alice2"}},
    )
    assert resp.status_code == 409
    assert resp.json()["error"]["message"] == "Username or email already exists"
    session.refresh(user)
    assert user.username == "alice"


def test_session_usable_after_register_race(client, session):
    make_user(session)
    headers = auth_headers()
    insert_user_before_next_flush(session, "newuser", "racer@example.com")
    client.post("/v1/users/register", headers=headers, json=register_payload())
    resp = client.post(
        "/v1/users/register", headers=headers, json=register_payload(username="later", email="later@example.com")
    )
    assert resp.status_code == 201


def register_payload(**overrides):
    payload = {
        "username": "newuser",
        "password": "password123",
        "first_name": "New",
        "last_name": "User",
        "email": "new@example.com",
    }
    payload.update(overrides)
    return payload


def test_register_stores_valid_email(client, session):
    make_user(session)
    resp = client.post("/v1/users/register", headers=auth_headers(), json=register_payload())
    assert resp.status_code == 201
    assert resp.json()["email"] == "new@example.com"


@pytest.mark.parametrize("email", ["not-an-email", "missing-at.example.com", "user@", "@example.com", ""])
def test_register_invalid_email_rejected(client, session, email):
    make_user(session)
    resp = client.post("/v1/users/register", headers=auth_headers(), json=register_payload(email=email))
    assert resp.status_code == 400
    assert session.exec(select(User).where(User.username == "newuser")).first() is None


@pytest.mark.parametrize("password", ["", "1234567"])
def test_register_short_password_rejected(client, session, password):
    make_user(session)
    resp = client.post("/v1/users/register", headers=auth_headers(), json=register_payload(password=password))
    assert resp.status_code == 400


def test_register_password_min_length_accepted(client, session):
    make_user(session)
    resp = client.post("/v1/users/register", headers=auth_headers(), json=register_payload(password="12345678"))
    assert resp.status_code == 201


def test_register_password_72_bytes_accepted(client, session):
    make_user(session)
    resp = client.post("/v1/users/register", headers=auth_headers(), json=register_payload(password="a" * 72))
    assert resp.status_code == 201


def test_register_password_73_bytes_rejected(client, session):
    make_user(session)
    resp = client.post("/v1/users/register", headers=auth_headers(), json=register_payload(password="a" * 73))
    assert resp.status_code == 400


def test_register_multibyte_password_72_bytes_accepted(client, session):
    make_user(session)
    password = "é" * 36
    assert len(password.encode("utf-8")) == 72
    resp = client.post("/v1/users/register", headers=auth_headers(), json=register_payload(password=password))
    assert resp.status_code == 201


def test_register_multibyte_password_over_72_bytes_rejected(client, session):
    make_user(session)
    password = "é" * 36 + "a"
    assert len(password) == 37
    assert len(password.encode("utf-8")) == 73
    resp = client.post("/v1/users/register", headers=auth_headers(), json=register_payload(password=password))
    assert resp.status_code == 400


def test_register_rate_limit_uses_auth_limit(client, session):
    make_user(session)
    headers = auth_headers()
    limit = AUTH_RATE_LIMIT_MAX
    for i in range(limit):
        resp = client.post("/v1/users/register", headers=headers, json=register_payload())
        assert resp.status_code != 429, f"request {i + 1} blocked too early"
    resp = client.post("/v1/users/register", headers=headers, json=register_payload())
    assert resp.status_code == 429


@pytest.mark.parametrize("username", ["12345", "0", "+5", " 7 ", "bob@example.com", "@", "a@b"])
def test_register_rejects_numeric_or_email_like_username(client, session, username):
    make_user(session)
    resp = client.post(
        "/v1/users/register",
        headers=auth_headers(),
        json={
            "username": username,
            "password": "pw123",
            "first_name": "New",
            "last_name": "User",
            "email": "new@example.com",
        },
    )
    assert resp.status_code == 400
    assert session.exec(select(User).where(User.email == "new@example.com")).first() is None


@pytest.mark.parametrize("username", ["user1", "1user", "12a", "a.b-c"])
def test_register_accepts_username_with_digits_and_letters(client, session, username):
    make_user(session)
    resp = client.post(
        "/v1/users/register",
        headers=auth_headers(),
        json={
            "username": username,
            "password": "password123",
            "first_name": "New",
            "last_name": "User",
            "email": "new@example.com",
        },
    )
    assert resp.status_code == 201
    assert resp.json()["username"] == username


# ── GET /users/{limit}/{page} ─────────────────────────────────────────────────


def test_get_all_users_path_pagination_page1(client, session):
    for i in range(5):
        make_user(session, username=f"user{i}", email=f"user{i}@example.com")
    resp = client.get("/v1/users/3/1", headers=auth_headers("user0"))
    assert resp.status_code == 200
    assert len(resp.json()) == 3


def test_get_all_users_path_pagination_page2(client, session):
    for i in range(5):
        make_user(session, username=f"user{i}", email=f"user{i}@example.com")
    resp = client.get("/v1/users/3/2", headers=auth_headers("user0"))
    assert resp.status_code == 200
    assert len(resp.json()) == 2


def test_get_all_users_path_pagination_requires_auth(client, session):
    make_user(session)
    resp = client.get("/v1/users/10/1")
    assert resp.status_code == 401


# ── Users: private fields hidden for other users ──────────────────────────────

PRIVATE_USER_FIELDS = {"email", "deviceAddress", "dateCreated", "lastLogin"}
SUMMARY_USER_FIELDS = {"id", "username", "firstName", "lastName"}


def test_get_all_users_hides_private_fields_of_others(client, session, two_users):
    resp = client.get("/v1/users/", headers=auth_headers("alice"))
    assert resp.status_code == 200
    by_username = {u["username"]: u for u in resp.json()}
    assert set(by_username["bob"].keys()) == SUMMARY_USER_FIELDS
    assert by_username["bob"]["firstName"] == "Alice"


def test_get_all_users_keeps_own_full_record(client, session, two_users):
    resp = client.get("/v1/users/", headers=auth_headers("alice"))
    by_username = {u["username"]: u for u in resp.json()}
    assert set(by_username["alice"].keys()) >= PRIVATE_USER_FIELDS
    assert by_username["alice"]["email"] == "alice@example.com"
    assert by_username["alice"]["deviceAddress"] == "aa:bb:cc:dd:ee:ff"


def test_get_all_users_page_without_caller_is_all_summaries(client, session):
    for i in range(5):
        make_user(session, username=f"user{i}", email=f"user{i}@example.com")
    resp = client.get("/v1/users/?offset=1", headers=auth_headers("user0"))
    assert resp.status_code == 200
    data = resp.json()
    assert len(data) == 4
    for user in data:
        assert set(user.keys()) == SUMMARY_USER_FIELDS


def test_get_all_users_path_pagination_hides_private_fields_of_others(client, session, two_users):
    resp = client.get("/v1/users/10/1", headers=auth_headers("alice"))
    assert resp.status_code == 200
    by_username = {u["username"]: u for u in resp.json()}
    assert set(by_username["bob"].keys()) == SUMMARY_USER_FIELDS
    assert by_username["alice"]["email"] == "alice@example.com"


def test_get_all_users_path_pagination_other_page_is_all_summaries(client, session):
    for i in range(5):
        make_user(session, username=f"user{i}", email=f"user{i}@example.com")
    resp = client.get("/v1/users/3/2", headers=auth_headers("user0"))
    assert resp.status_code == 200
    data = resp.json()
    assert len(data) == 2
    for user in data:
        assert set(user.keys()) == SUMMARY_USER_FIELDS


def test_get_other_user_by_id_returns_summary(client, session, two_users):
    _, bob = two_users
    resp = client.get(f"/v1/users/{bob.id}", headers=auth_headers("alice"))
    assert resp.status_code == 200
    body = resp.json()
    assert set(body.keys()) == SUMMARY_USER_FIELDS
    assert body == {"id": bob.id, "username": "bob", "firstName": "Alice", "lastName": "Smith"}


def test_get_other_user_by_username_returns_summary(client, session, two_users):
    resp = client.get("/v1/users/bob", headers=auth_headers("alice"))
    assert resp.status_code == 200
    assert set(resp.json().keys()) == SUMMARY_USER_FIELDS


def test_get_other_user_by_email_returns_summary(client, session, two_users):
    resp = client.get("/v1/users/bob@example.com", headers=auth_headers("alice"))
    assert resp.status_code == 200
    body = resp.json()
    assert set(body.keys()) == SUMMARY_USER_FIELDS
    assert body["username"] == "bob"


def test_get_own_user_returns_full_record(client, session, two_users):
    alice, _ = two_users
    for lookup in (str(alice.id), "alice", "alice@example.com"):
        resp = client.get(f"/v1/users/{lookup}", headers=auth_headers("alice"))
        assert resp.status_code == 200
        body = resp.json()
        assert set(body.keys()) >= PRIVATE_USER_FIELDS
        assert body["email"] == "alice@example.com"
        assert body["deviceAddress"] == "aa:bb:cc:dd:ee:ff"


def test_get_other_user_not_found_still_404(client, session, two_users):
    resp = client.get("/v1/users/nobody@example.com", headers=auth_headers("alice"))
    assert resp.status_code == 404


# ── POST /users/update ────────────────────────────────────────────────────────


def test_update_user(client, session):
    user = make_user(session)
    resp = client.post(
        "/v1/users/update",
        headers=auth_headers(),
        json={"id": user.id, "userUpdate": {"firstName": "Bob"}},
    )
    assert resp.status_code == 200
    assert resp.json()["firstName"] == "Bob"


def test_update_user_not_found(client, session):
    # With ownership middleware, trying to update another user's id returns 403
    # before the handler even looks up the target (ownership check fires first).
    make_user(session)
    resp = client.post(
        "/v1/users/update",
        headers=auth_headers(),
        json={"id": 9999, "userUpdate": {"firstName": "X"}},
    )
    assert resp.status_code == 403


def test_update_user_requires_auth(client, session):
    user = make_user(session)
    resp = client.post("/v1/users/update", json={"id": user.id, "userUpdate": {}})
    assert resp.status_code == 401


def test_update_user_invalid_email_rejected(client, session):
    user = make_user(session)
    resp = client.post(
        "/v1/users/update",
        headers=auth_headers(),
        json={"id": user.id, "userUpdate": {"email": "not-an-email"}},
    )
    assert resp.status_code == 400
    session.refresh(user)
    assert user.email == "alice@example.com"


def test_update_user_valid_email_accepted(client, session):
    user = make_user(session)
    resp = client.post(
        "/v1/users/update",
        headers=auth_headers(),
        json={"id": user.id, "userUpdate": {"email": "alice2@example.com"}},
    )
    assert resp.status_code == 200
    assert resp.json()["email"] == "alice2@example.com"


@pytest.mark.parametrize("password", ["", "1234567", "a" * 73, "é" * 36 + "a"])
def test_update_user_invalid_password_rejected(client, session, password):
    user = make_user(session)
    old_hash = user.password_hash
    resp = client.post(
        "/v1/users/update",
        headers=auth_headers(),
        json={"id": user.id, "userUpdate": {"password": password}},
    )
    assert resp.status_code == 400
    session.refresh(user)
    assert user.password_hash == old_hash


@pytest.mark.parametrize("password", ["12345678", "a" * 72, "é" * 36])
def test_update_user_boundary_password_accepted(client, session, password):
    user = make_user(session)
    resp = client.post(
        "/v1/users/update",
        headers=auth_headers(),
        json={"id": user.id, "userUpdate": {"password": password}},
    )
    assert resp.status_code == 200


def test_update_username(client, session):
    user = make_user(session)
    resp = client.post(
        "/v1/users/update",
        headers=auth_headers(),
        json={"id": user.id, "userUpdate": {"username": "alice2"}},
    )
    assert resp.status_code == 200
    assert resp.json()["username"] == "alice2"


def test_update_username_taken_by_other_user(client, session):
    user = make_user(session)
    make_user(session, username="bob", email="bob@example.com")
    resp = client.post(
        "/v1/users/update",
        headers=auth_headers(),
        json={"id": user.id, "userUpdate": {"username": "bob"}},
    )
    assert resp.status_code == 409
    assert resp.json()["error"]["message"] == "Username already exists"
    session.refresh(user)
    assert user.username == "alice"


def test_update_email_taken_by_other_user(client, session):
    user = make_user(session)
    make_user(session, username="bob", email="bob@example.com")
    resp = client.post(
        "/v1/users/update",
        headers=auth_headers(),
        json={"id": user.id, "userUpdate": {"email": "bob@example.com"}},
    )
    assert resp.status_code == 409
    assert resp.json()["error"]["message"] == "Email already exists"
    session.refresh(user)
    assert user.email == "alice@example.com"


def test_update_taken_email_does_not_apply_other_fields(client, session):
    user = make_user(session)
    make_user(session, username="bob", email="bob@example.com")
    resp = client.post(
        "/v1/users/update",
        headers=auth_headers(),
        json={"id": user.id, "userUpdate": {"username": "alice2", "email": "bob@example.com"}},
    )
    assert resp.status_code == 409
    session.refresh(user)
    assert user.username == "alice"


def test_update_to_own_current_username_and_email(client, session):
    user = make_user(session)
    make_user(session, username="bob", email="bob@example.com")
    resp = client.post(
        "/v1/users/update",
        headers=auth_headers(),
        json={"id": user.id, "userUpdate": {"username": "alice", "email": "alice@example.com", "firstName": "Al"}},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["username"] == "alice"
    assert body["email"] == "alice@example.com"
    assert body["firstName"] == "Al"


@pytest.mark.parametrize("username", ["12345", "0", "+5", "bob@example.com", "@", "a@b"])
def test_update_rejects_numeric_or_email_like_username(client, session, username):
    user = make_user(session)
    resp = client.post(
        "/v1/users/update",
        headers=auth_headers(),
        json={"id": user.id, "userUpdate": {"username": username}},
    )
    assert resp.status_code == 400
    session.refresh(user)
    assert user.username == "alice"


def test_update_username_to_other_users_id_rejected(client, session):
    user = make_user(session)
    bob = make_user(session, username="bob", email="bob@example.com")
    resp = client.post(
        "/v1/users/update",
        headers=auth_headers(),
        json={"id": user.id, "userUpdate": {"username": str(bob.id)}},
    )
    assert resp.status_code == 400
    lookup = client.get(f"/v1/users/{bob.id}", headers=auth_headers())
    assert lookup.json()["username"] == "bob"


# ── DELETE /users/delete/{id} ─────────────────────────────────────────────────


def test_delete_user(client, session):
    user = make_user(session)
    make_user(session, username="bob", email="bob@example.com")
    resp = client.delete(f"/v1/users/delete/{user.id}", headers=auth_headers())
    assert resp.status_code == 200
    assert resp.json()["username"] == "alice"
    resp2 = client.get(f"/v1/users/{user.id}", headers=auth_headers("bob"))
    assert resp2.status_code == 404


def test_delete_user_keeps_messages_for_the_other_party(client, session):
    alice = make_user(session)
    bob = make_user(session, username="bob", email="bob@example.com")
    carol = make_user(session, username="carol", email="carol@example.com")
    sent = make_message(session, alice.id, bob.id)
    received = make_message(session, bob.id, alice.id)
    unrelated = make_message(session, bob.id, carol.id)

    resp = client.delete(f"/v1/users/delete/{alice.id}", headers=auth_headers())
    assert resp.status_code == 200

    session.expire_all()
    assert session.get(User, alice.id) is None
    assert (session.get(Message, sent.id).sender_id, session.get(Message, sent.id).recipient_id) == (None, bob.id)
    assert (session.get(Message, received.id).sender_id, session.get(Message, received.id).recipient_id) == (
        bob.id,
        None,
    )
    assert (session.get(Message, unrelated.id).sender_id, session.get(Message, unrelated.id).recipient_id) == (
        bob.id,
        carol.id,
    )


def test_message_from_deleted_user_shows_null_sender_in_inbox(client, session):
    alice = make_user(session)
    bob = make_user(session, username="bob", email="bob@example.com")
    msg = make_message(session, alice.id, bob.id)
    msg.client_message_id = f"{alice.id}:my-key"
    session.add(msg)
    session.commit()

    client.delete(f"/v1/users/delete/{alice.id}", headers=auth_headers())
    resp = client.get(f"/v1/messages/inbox?recipientId={bob.id}", headers=auth_headers("bob"))

    assert resp.status_code == 200
    (item,) = resp.json()["messages"]
    assert item["senderId"] is None
    assert item["senderName"] is None
    assert item["clientMessageId"] is None
    assert item["recipientId"] == bob.id


def test_delete_user_not_found(client, session):
    # With ownership middleware, trying to delete another user's id returns 403.
    make_user(session)
    resp = client.delete("/v1/users/delete/9999", headers=auth_headers())
    assert resp.status_code == 403


def test_delete_user_requires_auth(client, session):
    user = make_user(session)
    resp = client.delete(f"/v1/users/delete/{user.id}")
    assert resp.status_code == 401


def test_unhandled_exception_returns_500_error_envelope(client, session, monkeypatch):
    from app.services import message_service

    make_user(session)

    def boom(*args, **kwargs):
        raise RuntimeError("database password is hunter2")

    monkeypatch.setattr(message_service, "get_message_by_id", boom)
    safe_client = TestClient(app, raise_server_exceptions=False)
    resp = safe_client.get("/v1/messages/1", headers=auth_headers())
    assert resp.status_code == 500
    assert error_body(resp) == {"error": {"message": "Internal Server Error"}}
    assert "hunter2" not in resp.text


def test_unhandled_exception_of_another_type_returns_500_error_envelope(client, session, monkeypatch):
    from app.services import message_service

    make_user(session)
    monkeypatch.setattr(message_service, "get_message_by_id", lambda *a, **k: 1 / 0)
    safe_client = TestClient(app, raise_server_exceptions=False)
    resp = safe_client.get("/v1/messages/1", headers=auth_headers())
    assert resp.status_code == 500
    assert error_body(resp) == {"error": {"message": "Internal Server Error"}}


CLIENT_REQUEST_ID = "0b6f2c8e-3d4a-4c1b-9e7f-2a5d8c9b1e30"


def test_error_response_echoes_client_request_id(client, session):
    make_user(session)
    resp = client.get("/v1/users/9999", headers={**auth_headers(), "X-Request-ID": CLIENT_REQUEST_ID})
    assert resp.status_code == 404
    assert resp.headers["x-request-id"] == CLIENT_REQUEST_ID
    assert resp.json()["error"]["requestId"] == CLIENT_REQUEST_ID


def test_error_response_replaces_invalid_client_request_id(client, session):
    make_user(session)
    resp = client.get("/v1/users/9999", headers={**auth_headers(), "X-Request-ID": "not-a-uuid\nforged"})
    request_id = resp.json()["error"]["requestId"]
    assert request_id != "not-a-uuid\nforged"
    assert request_id == resp.headers["x-request-id"]


def test_validation_error_includes_request_id(client):
    resp = client.post("/v1/auth", json={}, headers={"X-Request-ID": CLIENT_REQUEST_ID})
    assert resp.status_code == 400
    assert resp.json()["error"]["requestId"] == CLIENT_REQUEST_ID
    assert resp.json()["error"]["details"]


def test_unhandled_exception_includes_client_request_id(client, session, monkeypatch):
    from app.services import message_service

    make_user(session)
    monkeypatch.setattr(message_service, "get_message_by_id", lambda *a, **k: 1 / 0)
    safe_client = TestClient(app, raise_server_exceptions=False)
    resp = safe_client.get("/v1/messages/1", headers={**auth_headers(), "X-Request-ID": CLIENT_REQUEST_ID})
    assert resp.status_code == 500
    assert resp.headers["x-request-id"] == CLIENT_REQUEST_ID
    assert resp.json()["error"]["requestId"] == CLIENT_REQUEST_ID


def test_success_response_body_has_no_request_id(client, session):
    make_user(session)
    resp = client.get("/v1/users/", headers=auth_headers())
    assert resp.status_code == 200
    assert "requestId" not in resp.text
    assert resp.headers["x-request-id"]


# ── GET /health ───────────────────────────────────────────────────────────────


def test_health(client):
    resp = client.get("/v1/health")
    assert resp.status_code == 200
    assert resp.json()["status"] == "ok"


# ── GET /users — camelCase response shape ─────────────────────────────────────


def test_get_user_includes_date_fields(client, session):
    make_user(session)
    resp = client.get("/v1/users/alice", headers=auth_headers())
    body = resp.json()
    assert "dateCreated" in body
    assert "lastLogin" in body


# ── Fixtures ──────────────────────────────────────────────────────────────────


@pytest.fixture(name="two_users")
def two_users_fixture(session):
    alice = make_user(session, username="alice", email="alice@example.com")
    bob = make_user(session, username="bob", email="bob@example.com")
    return alice, bob


def make_message(session, sender_id, recipient_id, **kwargs):
    msg = Message(
        sender_id=sender_id,
        recipient_id=recipient_id,
        subject=kwargs.get("subject", "Hello"),
        body=kwargs.get("body", "World"),
        sender_address="1.2.3.4",
    )
    session.add(msg)
    session.commit()
    session.refresh(msg)
    return msg


# ── GET /messages/{id} ────────────────────────────────────────────────────────


def test_get_message_by_id(client, session, two_users):
    alice, bob = two_users
    msg = make_message(session, alice.id, bob.id)
    resp = client.get(f"/v1/messages/{msg.id}", headers=auth_headers())
    assert resp.status_code == 200
    assert resp.json()["subject"] == "Hello"


def test_get_message_by_id_not_found(client, session):
    make_user(session)
    resp = client.get("/v1/messages/9999", headers=auth_headers())
    assert resp.status_code == 404


def test_get_message_non_party_response_matches_missing_message(client, session, two_users):
    alice, bob = two_users
    make_user(session, username="carol", email="carol@example.com")
    msg = make_message(session, alice.id, bob.id)
    other = client.get(f"/v1/messages/{msg.id}", headers=auth_headers("carol"))
    missing = client.get("/v1/messages/99999", headers=auth_headers("carol"))
    assert other.status_code == missing.status_code == 404
    assert error_body(other) == error_body(missing)


def test_get_message_by_id_requires_auth(client, session, two_users):
    alice, bob = two_users
    msg = make_message(session, alice.id, bob.id)
    resp = client.get(f"/v1/messages/{msg.id}")
    assert resp.status_code == 401


def test_get_message_by_id_not_found_for_non_party(client, session, two_users):
    alice, bob = two_users
    make_user(session, username="carol", email="carol@example.com")
    msg = make_message(session, alice.id, bob.id)
    resp = client.get(f"/v1/messages/{msg.id}", headers=auth_headers("carol"))
    assert resp.status_code == 404
    assert error_body(resp) == {"error": {"message": "Message not found"}}


# ── GET /messages/sent ────────────────────────────────────────────────────────


def test_get_sent_messages(client, session, two_users):
    alice, bob = two_users
    make_message(session, alice.id, bob.id, subject="msg1")
    make_message(session, alice.id, bob.id, subject="msg2")
    resp = client.get(f"/v1/messages/sent?senderId={alice.id}", headers=auth_headers())
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 2
    assert len(body["messages"]) == 2
    assert all(m["senderId"] == alice.id for m in body["messages"])


def test_get_sent_messages_empty(client, session, two_users):
    alice, bob = two_users
    resp = client.get(f"/v1/messages/sent?senderId={alice.id}", headers=auth_headers())
    assert resp.status_code == 200
    body = resp.json()
    assert body["messages"] == []
    assert body["total"] == 0


def test_get_sent_missing_sender_id(client, session):
    make_user(session)  # get_current_user needs the user to exist in the DB
    resp = client.get("/v1/messages/sent", headers=auth_headers())
    assert resp.status_code == 400


def test_get_sent_requires_auth(client, session, two_users):
    alice, bob = two_users
    resp = client.get(f"/v1/messages/sent?senderId={alice.id}")
    assert resp.status_code == 401


# ── GET /messages/inbox ───────────────────────────────────────────────────────


def test_get_inbox_messages(client, session, two_users):
    alice, bob = two_users
    make_message(session, alice.id, bob.id, subject="for bob")
    make_message(session, alice.id, alice.id, subject="for alice")
    resp = client.get(f"/v1/messages/inbox?recipientId={bob.id}", headers=auth_headers("bob"))
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 1
    assert body["messages"][0]["subject"] == "for bob"


def test_get_inbox_messages_empty(client, session, two_users):
    alice, bob = two_users
    resp = client.get(f"/v1/messages/inbox?recipientId={alice.id}", headers=auth_headers())
    assert resp.status_code == 200
    body = resp.json()
    assert body["messages"] == []
    assert body["total"] == 0
    assert body["unreadTotal"] == 0


def test_get_inbox_unread_total_counts_the_whole_inbox(client, session, two_users):
    alice, bob = two_users
    for i in range(3):
        make_message(session, alice.id, bob.id, subject=f"unread {i}")
    read = make_message(session, alice.id, bob.id, subject="read")
    read.read_at = datetime.now(UTC)
    deleted = make_message(session, alice.id, bob.id, subject="deleted")
    deleted.deleted_by_recipient = datetime.now(UTC)
    make_message(session, bob.id, alice.id, subject="sent by bob")
    session.add_all([read, deleted])
    session.commit()

    resp = client.get(f"/v1/messages/inbox?recipientId={bob.id}&limit=1&page=2", headers=auth_headers("bob"))

    assert resp.status_code == 200
    body = resp.json()
    assert len(body["messages"]) == 1
    assert body["total"] == 4
    assert body["unreadTotal"] == 3


def test_get_sent_has_no_unread_total(client, session, two_users):
    alice, bob = two_users
    make_message(session, alice.id, bob.id)
    resp = client.get(f"/v1/messages/sent?senderId={alice.id}", headers=auth_headers())
    assert resp.status_code == 200
    assert "unreadTotal" not in resp.json()


def test_get_inbox_missing_recipient_id(client, session):
    make_user(session)  # get_current_user needs the user to exist in the DB
    resp = client.get("/v1/messages/inbox", headers=auth_headers())
    assert resp.status_code == 400


def test_get_inbox_requires_auth(client, session, two_users):
    alice, bob = two_users
    resp = client.get(f"/v1/messages/inbox?recipientId={bob.id}")
    assert resp.status_code == 401


def _rename(session, user, first_name, last_name):
    user.first_name = first_name
    user.last_name = last_name
    session.add(user)
    session.commit()


def test_get_inbox_includes_sender_and_recipient_names(client, session, two_users):
    alice, bob = two_users
    _rename(session, bob, "Bob", "Jones")
    make_message(session, alice.id, bob.id)
    resp = client.get(f"/v1/messages/inbox?recipientId={bob.id}", headers=auth_headers("bob"))
    message = resp.json()["messages"][0]
    assert message["senderName"] == "Alice Smith"
    assert message["recipientName"] == "Bob Jones"


def test_get_sent_includes_recipient_name(client, session, two_users):
    alice, bob = two_users
    _rename(session, bob, "Bob", "Jones")
    make_message(session, alice.id, bob.id)
    resp = client.get(f"/v1/messages/sent?senderId={alice.id}", headers=auth_headers())
    message = resp.json()["messages"][0]
    assert message["recipientName"] == "Bob Jones"
    assert message["senderName"] == "Alice Smith"


def test_message_list_name_falls_back_to_username(client, session, two_users):
    alice, bob = two_users
    _rename(session, alice, "", "")
    make_message(session, alice.id, bob.id)
    resp = client.get(f"/v1/messages/inbox?recipientId={bob.id}", headers=auth_headers("bob"))
    assert resp.json()["messages"][0]["senderName"] == "alice"


def test_message_list_names_use_one_users_query(client, session, two_users):
    alice, bob = two_users
    carol = make_user(session, username="carol", email="carol@example.com")
    for sender in (alice, carol, alice, carol):
        make_message(session, sender.id, bob.id)

    from sqlalchemy import event

    user_queries = []

    def count_user_selects(conn, cursor, statement, parameters, context, executemany):
        if statement.lstrip().upper().startswith("SELECT") and "FROM users" in statement:
            user_queries.append(statement)

    engine = session.get_bind()
    headers = auth_headers("bob")
    event.listen(engine, "before_cursor_execute", count_user_selects)
    try:
        resp = client.get(f"/v1/messages/inbox?recipientId={bob.id}", headers=headers)
    finally:
        event.remove(engine, "before_cursor_execute", count_user_selects)

    assert resp.status_code == 200
    assert len(resp.json()["messages"]) == 4
    # Every name on the page comes from a single IN lookup, not one query per sender
    name_queries = [q for q in user_queries if " IN " in q]
    assert len(name_queries) == 1
    assert len(user_queries) <= 2


# ── POST /messages/post ───────────────────────────────────────────────────────


def test_create_message(client, session, two_users):
    alice, bob = two_users
    resp = client.post(
        "/v1/messages/post",
        headers=auth_headers(),
        json={
            "sender_id": alice.id,
            "recipient_id": bob.id,
            "subject": "Hello",
            "body": "World",
            "sender_address": "1.2.3.4",
        },
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["subject"] == "Hello"
    assert body["idempotencyReplayed"] is False


def test_create_message_idempotency_replay(client, session, two_users):
    alice, bob = two_users
    payload = {
        "sender_id": alice.id,
        "recipient_id": bob.id,
        "subject": "Hi",
        "body": "Test",
        "sender_address": "1.2.3.4",
        "client_message_id": "explicit-key-123",
    }
    resp1 = client.post("/v1/messages/post", headers=auth_headers(), json=payload)
    assert resp1.status_code == 201
    resp2 = client.post("/v1/messages/post", headers=auth_headers(), json=payload)
    assert resp2.status_code == 200
    assert resp2.json()["idempotencyReplayed"] is True


def test_create_message_idempotency_conflict(client, session, two_users):
    alice, bob = two_users
    client.post(
        "/v1/messages/post",
        headers=auth_headers(),
        json={
            "sender_id": alice.id,
            "recipient_id": bob.id,
            "subject": "First",
            "body": "Body",
            "sender_address": "1.2.3.4",
            "client_message_id": "conflict-key",
        },
    )
    resp = client.post(
        "/v1/messages/post",
        headers=auth_headers(),
        json={
            "sender_id": alice.id,
            "recipient_id": bob.id,
            "subject": "Different subject",
            "body": "Body",
            "sender_address": "1.2.3.4",
            "client_message_id": "conflict-key",
        },
    )
    assert resp.status_code == 409


def test_same_idempotency_key_from_different_senders_creates_separate_messages(client, session, two_users):
    alice, bob = two_users
    resp_alice = client.post(
        "/v1/messages/post",
        headers=auth_headers("alice"),
        json={"sender_id": alice.id, "recipient_id": bob.id, "body": "from alice", "client_message_id": "shared-key"},
    )
    resp_bob = client.post(
        "/v1/messages/post",
        headers=auth_headers("bob"),
        json={"sender_id": bob.id, "recipient_id": alice.id, "body": "from bob", "client_message_id": "shared-key"},
    )
    assert resp_alice.status_code == 201
    assert resp_bob.status_code == 201
    assert resp_bob.json()["idempotencyReplayed"] is False
    assert resp_alice.json()["id"] != resp_bob.json()["id"]


def test_idempotency_header_key_is_scoped_to_sender(client, session, two_users):
    alice, bob = two_users
    resp_alice = client.post(
        "/v1/messages/post",
        headers={**auth_headers("alice"), "Idempotency-Key": "header-key"},
        json={"sender_id": alice.id, "recipient_id": bob.id, "body": "from alice"},
    )
    resp_bob = client.post(
        "/v1/messages/post",
        headers={**auth_headers("bob"), "Idempotency-Key": "header-key"},
        json={"sender_id": bob.id, "recipient_id": alice.id, "body": "from bob"},
    )
    assert resp_alice.status_code == 201
    assert resp_bob.status_code == 201


def test_idempotency_key_stored_with_sender_prefix_and_returned_unprefixed(client, session, two_users):
    alice, bob = two_users
    resp = client.post(
        "/v1/messages/post",
        headers=auth_headers(),
        json={"sender_id": alice.id, "recipient_id": bob.id, "body": "hi", "client_message_id": "my-key"},
    )
    assert resp.status_code == 201
    assert resp.json()["clientMessageId"] == "my-key"
    stored = session.get(Message, resp.json()["id"])
    assert stored.client_message_id == f"{alice.id}:my-key"

    message_id = resp.json()["id"]
    assert client.get(f"/v1/messages/{message_id}", headers=auth_headers()).json()["clientMessageId"] == "my-key"
    inbox = client.get(f"/v1/messages/inbox?recipientId={bob.id}", headers=auth_headers("bob")).json()
    assert inbox["messages"][0]["clientMessageId"] == "my-key"
    thread = client.get(f"/v1/messages/{message_id}/thread", headers=auth_headers()).json()
    assert thread["messages"][0]["clientMessageId"] == "my-key"


def test_reply_idempotency_key_is_scoped_to_sender(client, session, two_users):
    alice, bob = two_users
    parent = make_message(session, alice.id, bob.id)
    resp_bob = client.post(
        "/v1/messages/reply",
        headers=auth_headers("bob"),
        json={
            "reply_to_id": parent.id,
            "sender_id": bob.id,
            "recipient_id": alice.id,
            "body": "bob reply",
            "client_message_id": "reply-shared",
        },
    )
    resp_alice = client.post(
        "/v1/messages/reply",
        headers=auth_headers("alice"),
        json={
            "reply_to_id": parent.id,
            "sender_id": alice.id,
            "recipient_id": bob.id,
            "body": "alice reply",
            "client_message_id": "reply-shared",
        },
    )
    assert resp_bob.status_code == 201
    assert resp_alice.status_code == 201
    assert resp_alice.json()["clientMessageId"] == "reply-shared"


def test_auto_idempotency_key_is_not_sender_prefixed(client, session, two_users):
    alice, bob = two_users
    resp = client.post(
        "/v1/messages/post",
        headers=auth_headers(),
        json={"sender_id": alice.id, "recipient_id": bob.id, "body": "no key"},
    )
    assert resp.status_code == 201
    assert resp.json()["clientMessageId"].startswith("auto:")


def test_create_message_requires_auth(client, session, two_users):
    alice, bob = two_users
    resp = client.post(
        "/v1/messages/post",
        json={"sender_id": alice.id, "recipient_id": bob.id, "body": "hi"},
    )
    assert resp.status_code == 401


# ── POST /messages/reply ──────────────────────────────────────────────────────


def test_reply_to_message(client, session, two_users):
    alice, bob = two_users
    parent = make_message(session, alice.id, bob.id)
    resp = client.post(
        "/v1/messages/reply",
        headers=auth_headers("bob"),
        json={
            "reply_to_id": parent.id,
            "sender_id": bob.id,
            "recipient_id": alice.id,
            "subject": "Re: Hello",
            "body": "Reply body",
            "sender_address": "1.2.3.4",
        },
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["threadId"] is not None
    assert body["replyTo"] == parent.id
    assert body["idempotencyReplayed"] is False


def test_reply_creates_thread_and_link_together(client, session, two_users):
    alice, bob = two_users
    parent = make_message(session, alice.id, bob.id)
    resp = client.post(
        "/v1/messages/reply",
        headers=auth_headers("bob"),
        json={"reply_to_id": parent.id, "sender_id": bob.id, "recipient_id": alice.id, "body": "reply"},
    )
    assert resp.status_code == 201
    reply_id = resp.json()["id"]
    thread = session.exec(select(Thread).where(Thread.origin_msg == parent.id)).one()
    link = session.exec(select(ThreadMessage).where(ThreadMessage.msg_id == reply_id)).one()
    assert link.thread_id == thread.id
    assert link.reply_to == parent.id


def test_reply_failure_writes_nothing(client, session, two_users):
    alice, bob = two_users
    parent = make_message(session, alice.id, bob.id)
    headers = auth_headers("bob")

    def fail_on_thread_link(sess, flush_context, instances):
        if any(isinstance(obj, ThreadMessage) for obj in sess.new):
            raise RuntimeError("thread link write failed")

    event.listen(session, "before_flush", fail_on_thread_link)
    try:
        with pytest.raises(RuntimeError):
            client.post(
                "/v1/messages/reply",
                headers=headers,
                json={"reply_to_id": parent.id, "sender_id": bob.id, "recipient_id": alice.id, "body": "reply"},
            )
    finally:
        event.remove(session, "before_flush", fail_on_thread_link)

    # Checked in the same transaction, so rows flushed before the failure would still be visible
    assert session.exec(select(Thread)).all() == []
    assert session.exec(select(ThreadMessage)).all() == []
    assert [m.id for m in session.exec(select(Message)).all()] == [parent.id]


def test_reply_to_nonexistent_message(client, session):
    alice = make_user(session)
    resp = client.post(
        "/v1/messages/reply",
        headers=auth_headers(),
        json={
            "reply_to_id": 9999,
            "sender_id": alice.id,
            "recipient_id": alice.id,
            "body": "reply",
        },
    )
    assert resp.status_code == 404


def test_reply_idempotency_replay(client, session, two_users):
    alice, bob = two_users
    parent = make_message(session, alice.id, bob.id)
    payload = {
        "reply_to_id": parent.id,
        "sender_id": bob.id,
        "recipient_id": alice.id,
        "body": "reply",
        "client_message_id": "reply-key-abc",
    }
    resp1 = client.post("/v1/messages/reply", headers=auth_headers("bob"), json=payload)
    assert resp1.status_code == 201
    resp2 = client.post("/v1/messages/reply", headers=auth_headers("bob"), json=payload)
    assert resp2.status_code == 200
    assert resp2.json()["idempotencyReplayed"] is True


def test_reply_requires_auth(client, session, two_users):
    alice, bob = two_users
    parent = make_message(session, alice.id, bob.id)
    resp = client.post(
        "/v1/messages/reply",
        json={"reply_to_id": parent.id, "sender_id": bob.id, "recipient_id": alice.id},
    )
    assert resp.status_code == 401


# ── GET /messages/{id}/thread ─────────────────────────────────────────────────


def test_get_thread_by_message_id(client, session, two_users):
    alice, bob = two_users
    parent = make_message(session, alice.id, bob.id)
    client.post(
        "/v1/messages/reply",
        headers=auth_headers("bob"),
        json={
            "reply_to_id": parent.id,
            "sender_id": bob.id,
            "recipient_id": alice.id,
            "body": "reply",
        },
    )
    resp = client.get(f"/v1/messages/{parent.id}/thread", headers=auth_headers())
    assert resp.status_code == 200
    body = resp.json()
    assert body["thread"] is not None
    assert set(body["thread"]) == {"id", "originMsg", "dateCreated"}
    assert body["thread"]["originMsg"] == parent.id
    assert len(body["messages"]) == 2
    origin, reply = body["messages"]
    assert origin["id"] == parent.id
    assert origin["replyTo"] is None
    assert reply["replyTo"] == parent.id
    assert reply["senderId"] == bob.id
    assert "sentAt" in reply
    assert not any("_" in key for message in body["messages"] for key in message)


def test_get_thread_no_thread(client, session, two_users):
    alice, bob = two_users
    msg = make_message(session, alice.id, bob.id)
    resp = client.get(f"/v1/messages/{msg.id}/thread", headers=auth_headers())
    assert resp.status_code == 200
    body = resp.json()
    assert body["thread"] is None
    assert len(body["messages"]) == 1
    assert body["messages"][0]["senderId"] == alice.id
    assert body["messages"][0]["replyTo"] is None


def test_get_thread_not_found(client, session):
    make_user(session)
    resp = client.get("/v1/messages/9999/thread", headers=auth_headers())
    assert resp.status_code == 404


def test_get_thread_requires_auth(client, session, two_users):
    alice, bob = two_users
    msg = make_message(session, alice.id, bob.id)
    resp = client.get(f"/v1/messages/{msg.id}/thread")
    assert resp.status_code == 401


def test_get_thread_not_found_for_non_party(client, session, two_users):
    alice, bob = two_users
    make_user(session, username="carol", email="carol@example.com")
    msg = make_message(session, alice.id, bob.id)
    resp = client.get(f"/v1/messages/{msg.id}/thread", headers=auth_headers("carol"))
    assert resp.status_code == 404
    assert error_body(resp) == {"error": {"message": "Message not found"}}


# ── POST /messages/read ───────────────────────────────────────────────────────


def test_read_message_by_recipient(client, session, two_users):
    alice, bob = two_users
    msg = make_message(session, alice.id, bob.id)
    resp = client.post(
        "/v1/messages/read",
        headers=auth_headers("bob"),
        json={"id": msg.id, "reader_address": "1.2.3.4"},
    )
    assert resp.status_code == 200
    assert resp.json()["status"] == "Message read successfully"
    session.refresh(msg)
    assert msg.read_at is not None
    assert msg.reader_address == "1.2.3.4"


def test_read_message_again_keeps_first_read(client, session, two_users):
    alice, bob = two_users
    msg = make_message(session, alice.id, bob.id)
    client.post("/v1/messages/read", headers=auth_headers("bob"), json={"id": msg.id, "reader_address": "1.2.3.4"})
    session.refresh(msg)
    first_read_at = msg.read_at

    resp = client.post(
        "/v1/messages/read",
        headers=auth_headers("bob"),
        json={"id": msg.id, "reader_address": "5.6.7.8"},
    )

    assert resp.status_code == 200
    assert resp.json()["status"] == "Message read successfully"
    session.refresh(msg)
    assert msg.read_at == first_read_at
    assert msg.reader_address == "1.2.3.4"


def test_read_message_again_does_not_commit(client, session, two_users, monkeypatch):
    alice, bob = two_users
    msg = make_message(session, alice.id, bob.id)
    client.post("/v1/messages/read", headers=auth_headers("bob"), json={"id": msg.id, "reader_address": "1.2.3.4"})
    commits = []
    monkeypatch.setattr(session, "commit", lambda: commits.append(True))

    resp = client.post(
        "/v1/messages/read",
        headers=auth_headers("bob"),
        json={"id": msg.id, "reader_address": "5.6.7.8"},
    )

    assert resp.status_code == 200
    assert commits == []


def test_read_message_forbidden_for_sender(client, session, two_users):
    alice, bob = two_users
    msg = make_message(session, alice.id, bob.id)
    resp = client.post(
        "/v1/messages/read",
        headers=auth_headers("alice"),
        json={"id": msg.id, "reader_address": "1.2.3.4"},
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["message"] == "Forbidden"
    session.refresh(msg)
    assert msg.read_at is None
    assert msg.reader_address is None


def test_read_message_self_addressed(client, session, two_users):
    alice, _ = two_users
    msg = make_message(session, alice.id, alice.id)
    resp = client.post(
        "/v1/messages/read",
        headers=auth_headers("alice"),
        json={"id": msg.id, "reader_address": "1.2.3.4"},
    )
    assert resp.status_code == 200
    session.refresh(msg)
    assert msg.read_at is not None


def test_read_message_not_found(client, session):
    make_user(session)
    resp = client.post(
        "/v1/messages/read",
        headers=auth_headers(),
        json={"id": 9999, "reader_address": "1.2.3.4"},
    )
    assert resp.status_code == 404


def test_read_message_requires_auth(client, session, two_users):
    alice, bob = two_users
    msg = make_message(session, alice.id, bob.id)
    resp = client.post("/v1/messages/read", json={"id": msg.id, "reader_address": "1.2.3.4"})
    assert resp.status_code == 401


def test_read_message_not_found_for_non_party(client, session, two_users):
    alice, bob = two_users
    make_user(session, username="carol", email="carol@example.com")
    msg = make_message(session, alice.id, bob.id)
    resp = client.post(
        "/v1/messages/read",
        headers=auth_headers("carol"),
        json={"id": msg.id, "reader_address": "1.2.3.4"},
    )
    assert resp.status_code == 404
    assert error_body(resp) == {"error": {"message": "Message not found"}}
    session.refresh(msg)
    assert msg.read_at is None


# ── POST /messages/delete ─────────────────────────────────────────────────────


def test_delete_message_by_sender(client, session, two_users):
    alice, bob = two_users
    msg = make_message(session, alice.id, bob.id)
    resp = client.post(
        "/v1/messages/delete",
        headers=auth_headers(),
        json={"id": msg.id, "deleted_by": alice.id},
    )
    assert resp.status_code == 200
    assert "sender" in resp.json()["status"]


def test_delete_message_by_recipient(client, session, two_users):
    alice, bob = two_users
    msg = make_message(session, alice.id, bob.id)
    resp = client.post(
        "/v1/messages/delete",
        headers=auth_headers("bob"),
        json={"id": msg.id, "deleted_by": bob.id},
    )
    assert resp.status_code == 200
    assert "recipient" in resp.json()["status"]


def test_delete_message_not_a_party(client, session, two_users):
    alice, bob = two_users
    carol = make_user(session, username="carol", email="carol@example.com")
    msg = make_message(session, alice.id, bob.id)
    resp = client.post(
        "/v1/messages/delete",
        headers=auth_headers("carol"),
        json={"id": msg.id, "deleted_by": carol.id},
    )
    assert resp.status_code == 404
    assert error_body(resp) == {"error": {"message": "Message not found"}}


def test_delete_message_not_found(client, session):
    alice = make_user(session)
    resp = client.post(
        "/v1/messages/delete",
        headers=auth_headers(),
        json={"id": 9999, "deleted_by": alice.id},
    )
    assert resp.status_code == 404


def test_delete_message_requires_auth(client, session, two_users):
    alice, bob = two_users
    msg = make_message(session, alice.id, bob.id)
    resp = client.post("/v1/messages/delete", json={"id": msg.id, "deleted_by": alice.id})
    assert resp.status_code == 401


# ── Soft delete exclusion ─────────────────────────────────────────────────────


def test_sent_excludes_soft_deleted(client, session, two_users):
    alice, bob = two_users
    msg = make_message(session, alice.id, bob.id)
    client.post(
        "/v1/messages/delete",
        headers=auth_headers(),
        json={"id": msg.id, "deleted_by": alice.id},
    )
    resp = client.get(f"/v1/messages/sent?senderId={alice.id}", headers=auth_headers())
    assert resp.status_code == 200
    assert resp.json()["messages"] == []
    assert resp.json()["total"] == 0


def test_inbox_excludes_soft_deleted(client, session, two_users):
    alice, bob = two_users
    msg = make_message(session, alice.id, bob.id)
    client.post(
        "/v1/messages/delete",
        headers=auth_headers("bob"),
        json={"id": msg.id, "deleted_by": bob.id},
    )
    resp = client.get(f"/v1/messages/inbox?recipientId={bob.id}", headers=auth_headers("bob"))
    assert resp.status_code == 200
    assert resp.json()["messages"] == []
    assert resp.json()["total"] == 0


def test_soft_delete_is_per_party(client, session, two_users):
    alice, bob = two_users
    msg = make_message(session, alice.id, bob.id)
    client.post(
        "/v1/messages/delete",
        headers=auth_headers(),
        json={"id": msg.id, "deleted_by": alice.id},
    )
    resp = client.get(f"/v1/messages/inbox?recipientId={bob.id}", headers=auth_headers("bob"))
    assert resp.status_code == 200
    assert resp.json()["total"] == 1


# ── Ownership enforcement (cross-user 403s) ───────────────────────────────────


def test_cannot_read_other_users_inbox(client, session, two_users):
    alice, bob = two_users
    resp = client.get(
        f"/v1/messages/inbox?recipientId={bob.id}",
        headers=auth_headers("alice"),
    )
    assert resp.status_code == 403


def test_cannot_read_other_users_sent(client, session, two_users):
    alice, bob = two_users
    resp = client.get(
        f"/v1/messages/sent?senderId={bob.id}",
        headers=auth_headers("alice"),
    )
    assert resp.status_code == 403


def test_cannot_send_message_as_another_user(client, session, two_users):
    alice, bob = two_users
    resp = client.post(
        "/v1/messages/post",
        headers=auth_headers("alice"),
        json={"sender_id": bob.id, "recipient_id": alice.id, "body": "impersonation"},
    )
    assert resp.status_code == 403


def test_cannot_reply_as_another_user(client, session, two_users):
    alice, bob = two_users
    parent = make_message(session, alice.id, bob.id)
    resp = client.post(
        "/v1/messages/reply",
        headers=auth_headers("alice"),
        json={"reply_to_id": parent.id, "sender_id": bob.id, "recipient_id": alice.id, "body": "fake"},
    )
    assert resp.status_code == 403


def test_cannot_reply_to_message_as_non_party(client, session, two_users):
    alice, bob = two_users
    carol = make_user(session, username="carol", email="carol@example.com")
    parent = make_message(session, alice.id, bob.id)
    resp = client.post(
        "/v1/messages/reply",
        headers=auth_headers("carol"),
        json={"reply_to_id": parent.id, "sender_id": carol.id, "recipient_id": alice.id, "body": "intrude"},
    )
    assert resp.status_code == 404
    assert error_body(resp) == {"error": {"message": "Message not found"}}
    assert session.exec(select(Message).where(Message.sender_id == carol.id)).first() is None


def test_non_party_cannot_read_thread_via_own_reply(client, session, two_users):
    alice, bob = two_users
    carol = make_user(session, username="carol", email="carol@example.com")
    parent = make_message(session, alice.id, bob.id, body="private")
    client.post(
        "/v1/messages/reply",
        headers=auth_headers("bob"),
        json={"reply_to_id": parent.id, "sender_id": bob.id, "recipient_id": alice.id, "body": "also private"},
    )
    resp = client.post(
        "/v1/messages/reply",
        headers=auth_headers("carol"),
        json={"reply_to_id": parent.id, "sender_id": carol.id, "recipient_id": carol.id, "body": "x"},
    )
    assert resp.status_code == 404
    assert error_body(resp) == {"error": {"message": "Message not found"}}
    thread = client.get(f"/v1/messages/{parent.id}/thread", headers=auth_headers("alice")).json()
    assert len(thread["messages"]) == 2
    assert all(m["senderId"] != carol.id for m in thread["messages"])


def test_sender_can_reply_to_own_message(client, session, two_users):
    alice, bob = two_users
    parent = make_message(session, alice.id, bob.id)
    resp = client.post(
        "/v1/messages/reply",
        headers=auth_headers("alice"),
        json={"reply_to_id": parent.id, "sender_id": alice.id, "recipient_id": bob.id, "body": "follow-up"},
    )
    assert resp.status_code == 201
    assert resp.json()["replyTo"] == parent.id


def test_non_party_reply_to_nonexistent_message_returns_404(client, session):
    carol = make_user(session, username="carol", email="carol@example.com")
    resp = client.post(
        "/v1/messages/reply",
        headers=auth_headers("carol"),
        json={"reply_to_id": 9999, "sender_id": carol.id, "recipient_id": carol.id, "body": "x"},
    )
    assert resp.status_code == 404


def test_cannot_delete_message_as_another_user(client, session, two_users):
    alice, bob = two_users
    msg = make_message(session, alice.id, bob.id)
    resp = client.post(
        "/v1/messages/delete",
        headers=auth_headers("alice"),
        json={"id": msg.id, "deleted_by": bob.id},
    )
    assert resp.status_code == 403


def test_cannot_update_another_users_profile(client, session, two_users):
    alice, bob = two_users
    resp = client.post(
        "/v1/users/update",
        headers=auth_headers("alice"),
        json={"id": bob.id, "userUpdate": {"firstName": "Hacked"}},
    )
    assert resp.status_code == 403


def test_cannot_delete_another_user(client, session, two_users):
    alice, bob = two_users
    resp = client.delete(f"/v1/users/delete/{bob.id}", headers=auth_headers("alice"))
    assert resp.status_code == 403


# ── Request size limits ───────────────────────────────────────────────────────


def _post_message(client, sender, recipient, headers=None, **fields):
    return client.post(
        "/v1/messages/post",
        headers=headers or auth_headers(sender.username),
        json={"sender_id": sender.id, "recipient_id": recipient.id, "body": "hi", **fields},
    )


def test_message_body_at_max_length_accepted(client, session, two_users):
    alice, bob = two_users
    resp = _post_message(client, alice, bob, body="x" * 10_000)
    assert resp.status_code == 201


def test_message_body_over_max_length_rejected(client, session, two_users):
    alice, bob = two_users
    resp = _post_message(client, alice, bob, body="x" * 10_001)
    assert resp.status_code == 400
    assert session.exec(select(Message)).first() is None


@pytest.mark.parametrize("field", ["subject", "sender_address"])
def test_message_short_fields_at_255_accepted(client, session, two_users, field):
    alice, bob = two_users
    resp = _post_message(client, alice, bob, **{field: "x" * 255})
    assert resp.status_code == 201


@pytest.mark.parametrize("field", ["subject", "sender_address"])
def test_message_short_fields_over_255_rejected(client, session, two_users, field):
    alice, bob = two_users
    resp = _post_message(client, alice, bob, **{field: "x" * 256})
    assert resp.status_code == 400


def test_client_message_id_over_max_length_rejected(client, session, two_users):
    alice, bob = two_users
    assert _post_message(client, alice, bob, client_message_id="k" * 200).status_code == 201
    assert _post_message(client, alice, bob, client_message_id="k" * 201).status_code == 400


def test_idempotency_key_header_over_max_length_rejected(client, session, two_users):
    alice, bob = two_users
    ok = _post_message(client, alice, bob, headers={**auth_headers(), "Idempotency-Key": "k" * 200})
    assert ok.status_code == 201
    too_long = _post_message(client, alice, bob, headers={**auth_headers(), "Idempotency-Key": "k" * 201})
    assert too_long.status_code == 400


def test_reply_body_over_max_length_rejected(client, session, two_users):
    alice, bob = two_users
    parent = make_message(session, alice.id, bob.id)
    resp = client.post(
        "/v1/messages/reply",
        headers=auth_headers("bob"),
        json={"reply_to_id": parent.id, "sender_id": bob.id, "recipient_id": alice.id, "body": "x" * 10_001},
    )
    assert resp.status_code == 400


def test_reply_idempotency_key_header_over_max_length_rejected(client, session, two_users):
    alice, bob = two_users
    parent = make_message(session, alice.id, bob.id)
    resp = client.post(
        "/v1/messages/reply",
        headers={**auth_headers("bob"), "Idempotency-Key": "k" * 201},
        json={"reply_to_id": parent.id, "sender_id": bob.id, "recipient_id": alice.id, "body": "hi"},
    )
    assert resp.status_code == 400


def test_read_reader_address_over_255_rejected(client, session, two_users):
    alice, bob = two_users
    msg = make_message(session, alice.id, bob.id)
    resp = client.post(
        "/v1/messages/read",
        headers=auth_headers("bob"),
        json={"id": msg.id, "reader_address": "x" * 256},
    )
    assert resp.status_code == 400


@pytest.mark.parametrize("field", ["username", "first_name", "last_name", "email", "device_address"])
def test_register_field_over_255_rejected(client, session, field):
    make_user(session)
    payload = {
        "username": "newuser",
        "password": "password123",
        "first_name": "New",
        "last_name": "User",
        "email": "new@example.com",
        "device_address": "aa:bb",
    }
    payload[field] = "x" * 256
    resp = client.post("/v1/users/register", headers=auth_headers(), json=payload)
    assert resp.status_code == 400


def test_register_fields_at_255_accepted(client, session):
    make_user(session)
    resp = client.post(
        "/v1/users/register",
        headers=auth_headers(),
        json={
            "username": "u" * 255,
            "password": "password123",
            "first_name": "f" * 255,
            "last_name": "l" * 255,
            "email": "new@example.com",
            "device_address": "d" * 255,
        },
    )
    assert resp.status_code == 201


@pytest.mark.parametrize("field", ["username", "firstName", "lastName", "email", "deviceAddress"])
def test_update_field_over_255_rejected(client, session, field):
    alice = make_user(session)
    resp = client.post(
        "/v1/users/update",
        headers=auth_headers(),
        json={"id": alice.id, "userUpdate": {field: "x" * 256}},
    )
    assert resp.status_code == 400


def test_login_username_over_255_rejected(client, session):
    resp = client.post("/v1/auth", json={"username": "x" * 256, "password": "secret"})
    assert resp.status_code == 400


# ── Unknown recipients (DEV-163) ──────────────────────────────────────────────


def test_post_to_unknown_recipient_returns_400_and_stores_nothing(client, session, two_users):
    alice, _ = two_users
    resp = client.post(
        "/v1/messages/post",
        headers=auth_headers("alice"),
        json={"sender_id": alice.id, "recipient_id": 9999, "body": "hi", "client_message_id": "k1"},
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["message"] == "Recipient not found"
    assert session.exec(select(Message)).all() == []


def test_reply_to_unknown_recipient_returns_400_and_stores_nothing(client, session, two_users):
    alice, bob = two_users
    parent = make_message(session, alice.id, bob.id)
    resp = client.post(
        "/v1/messages/reply",
        headers=auth_headers("bob"),
        json={"reply_to_id": parent.id, "sender_id": bob.id, "recipient_id": 9999, "body": "reply"},
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["message"] == "Recipient not found"
    assert [m.id for m in session.exec(select(Message)).all()] == [parent.id]
    assert session.exec(select(Thread)).all() == []
