import pytest

from app.config import validate_env
from app.database import engine, sql_echo_enabled

ALL_REQUIRED = {
    "MYSQL_USER": "root",
    "MYSQL_PASSWORD": "secret",
    "MYSQL_DATABASE": "testdb",
    "JWT_SECRET": "s" * 32,
}


def test_validate_env_passes_when_all_vars_set(monkeypatch):
    for var, val in ALL_REQUIRED.items():
        monkeypatch.setenv(var, val)
    validate_env()


def test_validate_env_exits_when_jwt_secret_missing(monkeypatch):
    for var, val in ALL_REQUIRED.items():
        monkeypatch.setenv(var, val)
    monkeypatch.delenv("JWT_SECRET")
    with pytest.raises(SystemExit) as exc:
        validate_env()
    assert exc.value.code == 1


def test_validate_env_exits_when_multiple_vars_missing(monkeypatch, capsys):
    monkeypatch.delenv("MYSQL_USER", raising=False)
    monkeypatch.delenv("MYSQL_PASSWORD", raising=False)
    monkeypatch.delenv("MYSQL_DATABASE", raising=False)
    monkeypatch.delenv("JWT_SECRET", raising=False)
    with pytest.raises(SystemExit) as exc:
        validate_env()
    assert exc.value.code == 1
    stderr = capsys.readouterr().err
    assert "MYSQL_USER" in stderr
    assert "JWT_SECRET" in stderr


def test_validate_env_exits_when_jwt_secret_too_short(monkeypatch, capsys):
    for var, val in ALL_REQUIRED.items():
        monkeypatch.setenv(var, val)
    monkeypatch.setenv("JWT_SECRET", "s" * 31)
    with pytest.raises(SystemExit) as exc:
        validate_env()
    assert exc.value.code == 1
    assert "JWT_SECRET must be at least 32 characters" in capsys.readouterr().err


def test_validate_env_accepts_jwt_secret_of_minimum_length(monkeypatch):
    for var, val in ALL_REQUIRED.items():
        monkeypatch.setenv(var, val)
    monkeypatch.setenv("JWT_SECRET", "s" * 32)
    validate_env()


NUMERIC_VARS = [
    "JWT_EXPIRATION_TIME",
    "JWT_REFRESH_EXPIRATION_TIME",
    "AUTH_RATE_LIMIT_MAX",
    "AUTH_RATE_LIMIT_WINDOW_MS",
    "API_RATE_LIMIT_MAX",
    "API_RATE_LIMIT_WINDOW_MS",
    "PORT",
    "ORIGIN",
]
OPTIONAL_VARS = [*NUMERIC_VARS, "CORS_ORIGINS"]


@pytest.fixture
def required_env(monkeypatch):
    for var, val in ALL_REQUIRED.items():
        monkeypatch.setenv(var, val)
    for var in OPTIONAL_VARS:
        monkeypatch.delenv(var, raising=False)
    return monkeypatch


@pytest.mark.parametrize("var", NUMERIC_VARS)
@pytest.mark.parametrize("value", ["abc", "0", "-5", "1.5", "10s", "１０"])
def test_validate_env_exits_when_numeric_var_is_invalid(required_env, capsys, var, value):
    required_env.setenv(var, value)
    with pytest.raises(SystemExit) as exc:
        validate_env()
    assert exc.value.code == 1
    assert f"[CONFIG] {var} must be" in capsys.readouterr().err


@pytest.mark.parametrize("var", ["PORT", "ORIGIN"])
def test_validate_env_exits_when_port_is_out_of_range(required_env, capsys, var):
    required_env.setenv(var, "65536")
    with pytest.raises(SystemExit):
        validate_env()
    assert f"[CONFIG] {var} must be between 1 and 65535, got '65536'" in capsys.readouterr().err


def test_validate_env_accepts_valid_numeric_vars(required_env):
    for var in NUMERIC_VARS:
        required_env.setenv(var, "1")
    required_env.setenv("PORT", "65535")
    validate_env()


def test_validate_env_accepts_unset_or_empty_numeric_vars(required_env):
    required_env.setenv("ORIGIN", "")
    validate_env()


def test_validate_env_reports_every_invalid_var(required_env, capsys):
    required_env.setenv("JWT_SECRET", "s" * 31)
    required_env.setenv("PORT", "abc")
    required_env.setenv("API_RATE_LIMIT_MAX", "0")
    with pytest.raises(SystemExit):
        validate_env()
    stderr = capsys.readouterr().err
    assert "JWT_SECRET must be at least 32 characters" in stderr
    assert "PORT must be between 1 and 65535" in stderr
    assert "API_RATE_LIMIT_MAX must be a positive integer" in stderr


@pytest.mark.parametrize(
    "value",
    [
        "https://app.example.com",
        "http://localhost:4000",
        "https://app.example.com,https://admin.example.com:8443",
        " https://app.example.com , ",
        "",
    ],
)
def test_validate_env_accepts_valid_cors_origins(required_env, value):
    required_env.setenv("CORS_ORIGINS", value)
    validate_env()


@pytest.mark.parametrize(
    "value",
    [
        "*",
        "app.example.com",
        "https://app.example.com/",
        "https://app.example.com/path",
        "ftp://app.example.com",
        "https://app.example.com:443:1",
        "https://user@app.example.com",
    ],
)
def test_validate_env_exits_when_cors_origins_entry_is_invalid(required_env, capsys, value):
    required_env.setenv("CORS_ORIGINS", value)
    with pytest.raises(SystemExit) as exc:
        validate_env()
    assert exc.value.code == 1
    assert "[CONFIG] CORS_ORIGINS entries must be origins" in capsys.readouterr().err


def test_validate_env_names_only_the_invalid_cors_origins(required_env, capsys):
    required_env.setenv("CORS_ORIGINS", "https://app.example.com,https://bad.example.com/,*")
    with pytest.raises(SystemExit):
        validate_env()
    stderr = capsys.readouterr().err
    assert "got 'https://bad.example.com/', '*'" in stderr
    assert "'https://app.example.com'" not in stderr


def _reload_config(monkeypatch, **env):
    import importlib

    import app.config as config_module

    for var in OPTIONAL_VARS:
        monkeypatch.delenv(var, raising=False)
    for var, val in env.items():
        monkeypatch.setenv(var, val)
    monkeypatch.setattr("dotenv.load_dotenv", lambda *args, **kwargs: None)
    return importlib.reload(config_module)


@pytest.fixture
def restore_config(monkeypatch):
    import importlib

    import app.config as config_module

    yield
    monkeypatch.undo()
    importlib.reload(config_module)


def test_config_parses_numeric_vars_as_ints(monkeypatch, restore_config):
    config = _reload_config(monkeypatch, JWT_EXPIRATION_TIME="3600", PORT="9000", ORIGIN="4200")
    assert config.JWT_EXPIRATION_TIME == 3600
    assert config.PORT == 9000
    assert config.ORIGIN == 4200


def test_config_uses_defaults_when_numeric_vars_are_unset(monkeypatch, restore_config):
    config = _reload_config(monkeypatch)
    assert config.JWT_EXPIRATION_TIME == 86400
    assert config.JWT_REFRESH_EXPIRATION_TIME == 604800
    assert config.AUTH_RATE_LIMIT_MAX == 10
    assert config.AUTH_RATE_LIMIT_WINDOW_MS == 900000
    assert config.API_RATE_LIMIT_MAX == 60
    assert config.API_RATE_LIMIT_WINDOW_MS == 60000
    assert config.PORT == 8000
    assert config.ORIGIN is None


def test_config_falls_back_to_default_for_an_invalid_value(monkeypatch, restore_config):
    config = _reload_config(monkeypatch, AUTH_RATE_LIMIT_WINDOW_MS="abc")
    assert config.AUTH_RATE_LIMIT_WINDOW_MS == 900000


def test_config_allows_only_localhost_when_cors_vars_are_unset(monkeypatch, restore_config):
    config = _reload_config(monkeypatch)
    assert config.CORS_ORIGINS == []
    assert config.ALLOWED_ORIGINS == ["http://localhost"]


def test_config_splits_cors_origins_and_adds_the_origin_port(monkeypatch, restore_config):
    config = _reload_config(
        monkeypatch, CORS_ORIGINS=" https://app.example.com , https://admin.example.com:8443,", ORIGIN="4000"
    )
    assert config.CORS_ORIGINS == ["https://app.example.com", "https://admin.example.com:8443"]
    assert config.ALLOWED_ORIGINS == [
        "http://localhost",
        "https://app.example.com",
        "https://admin.example.com:8443",
        "http://localhost:4000",
    ]


def test_config_falls_back_to_no_listed_origins_for_invalid_cors_origins(monkeypatch, restore_config):
    config = _reload_config(monkeypatch, CORS_ORIGINS="https://app.example.com/")
    assert config.ALLOWED_ORIGINS == ["http://localhost"]


@pytest.mark.parametrize("path", ["/docs", "/redoc", "/openapi.json"])
def test_api_docs_disabled_in_production(path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.main import api_docs_urls

    resp = TestClient(FastAPI(**api_docs_urls("production"))).get(path)
    assert resp.status_code == 404


@pytest.mark.parametrize("env", ["development", "test"])
def test_api_docs_enabled_outside_production(env):
    from app.main import api_docs_urls

    assert api_docs_urls(env) == {"docs_url": "/docs", "redoc_url": "/redoc", "openapi_url": "/openapi.json"}


def test_sql_echo_disabled_when_unset(monkeypatch):
    monkeypatch.delenv("SQL_ECHO", raising=False)
    assert sql_echo_enabled() is False


@pytest.mark.parametrize("value", ["true", "TRUE", "True", "1", " true "])
def test_sql_echo_enabled_for_truthy_values(monkeypatch, value):
    monkeypatch.setenv("SQL_ECHO", value)
    assert sql_echo_enabled() is True


@pytest.mark.parametrize("value", ["", "false", "0", "yes", "on", "2", "truthy"])
def test_sql_echo_disabled_for_other_values(monkeypatch, value):
    monkeypatch.setenv("SQL_ECHO", value)
    assert sql_echo_enabled() is False


def test_engine_echo_follows_sql_echo_setting():
    assert engine.echo is sql_echo_enabled()


def test_rate_limit_storage_defaults_to_memory(monkeypatch):
    import importlib

    import app.limiter as limiter_module

    monkeypatch.delenv("RATE_LIMIT_STORAGE_URI", raising=False)
    reloaded = importlib.reload(limiter_module)
    try:
        assert reloaded.RATE_LIMIT_STORAGE_URI == "memory://"
        assert reloaded.limiter._storage_uri == "memory://"
    finally:
        monkeypatch.undo()
        importlib.reload(limiter_module)


def test_rate_limit_storage_uses_env_value(monkeypatch):
    import importlib

    import app.limiter as limiter_module

    monkeypatch.setenv("RATE_LIMIT_STORAGE_URI", "memory://?shared=1")
    reloaded = importlib.reload(limiter_module)
    try:
        assert reloaded.RATE_LIMIT_STORAGE_URI == "memory://?shared=1"
        assert reloaded.limiter._storage_uri == "memory://?shared=1"
    finally:
        monkeypatch.undo()
        importlib.reload(limiter_module)
