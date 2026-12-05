import os
import re
import sys

from dotenv import load_dotenv

load_dotenv()

_REQUIRED = [
    ("MYSQL_USER", "MySQL username"),
    ("MYSQL_PASSWORD", "MySQL password"),
    ("MYSQL_DATABASE", "MySQL database name"),
    ("JWT_SECRET", "JWT signing secret"),
]

JWT_SECRET = os.getenv("JWT_SECRET")
MIN_SIGNING_KEY_LENGTH = 32
JWT_ISSUER = os.getenv("JWT_ISSUER", "messagebox-api-python")
JWT_AUDIENCE = os.getenv("JWT_AUDIENCE", "messagebox")

MAX_PORT = 65535

# Optional positive integer vars: name -> (default, maximum). A default of None means the var may be left unset.
_NUMERIC = {
    "JWT_EXPIRATION_TIME": (86400, None),
    "JWT_REFRESH_EXPIRATION_TIME": (604800, None),
    "AUTH_RATE_LIMIT_MAX": (10, None),
    "AUTH_RATE_LIMIT_WINDOW_MS": (900000, None),
    "API_RATE_LIMIT_MAX": (60, None),
    "API_RATE_LIMIT_WINDOW_MS": (60000, None),
    "PORT": (8000, MAX_PORT),
    "ORIGIN": (None, MAX_PORT),
}

# An exact origin as browsers send it: scheme, host and optional port, no path or trailing slash
_ORIGIN_PATTERN = r"https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?"


def _parse_positive_int(name, maximum=None):
    """The var as an int, None when unset or empty, or raises ValueError when it is not a positive integer."""
    raw = os.getenv(name, "").strip()
    if not raw:
        return None
    if not re.fullmatch(r"[0-9]+", raw) or int(raw) < 1 or (maximum is not None and int(raw) > maximum):
        limit = f"between 1 and {maximum}" if maximum else "a positive integer"
        raise ValueError(f"[CONFIG] {name} must be {limit}, got {raw!r}")
    return int(raw)


def _numeric_setting(name):
    # An invalid value falls back to the default here; validate_env() reports it and stops startup
    default, maximum = _NUMERIC[name]
    try:
        value = _parse_positive_int(name, maximum)
    except ValueError:
        return default
    return default if value is None else value


JWT_EXPIRATION_TIME = _numeric_setting("JWT_EXPIRATION_TIME")
JWT_REFRESH_EXPIRATION_TIME = _numeric_setting("JWT_REFRESH_EXPIRATION_TIME")
AUTH_RATE_LIMIT_MAX = _numeric_setting("AUTH_RATE_LIMIT_MAX")
AUTH_RATE_LIMIT_WINDOW_MS = _numeric_setting("AUTH_RATE_LIMIT_WINDOW_MS")
API_RATE_LIMIT_MAX = _numeric_setting("API_RATE_LIMIT_MAX")
API_RATE_LIMIT_WINDOW_MS = _numeric_setting("API_RATE_LIMIT_WINDOW_MS")
PORT = _numeric_setting("PORT")
ORIGIN = _numeric_setting("ORIGIN")


def _parse_origins():
    """CORS_ORIGINS as a list of origins, or raises ValueError naming the entries that are not origins."""
    entries = [entry.strip() for entry in os.getenv("CORS_ORIGINS", "").split(",") if entry.strip()]
    invalid = [entry for entry in entries if not re.fullmatch(_ORIGIN_PATTERN, entry)]
    if invalid:
        got = ", ".join(repr(entry) for entry in invalid)
        raise ValueError(f"[CONFIG] CORS_ORIGINS entries must be origins like https://app.example.com, got {got}")
    return entries


def _cors_origins_setting():
    # An invalid list falls back to no listed origins here; validate_env() reports it and stops startup
    try:
        return _parse_origins()
    except ValueError:
        return []


CORS_ORIGINS = _cors_origins_setting()
# ORIGIN is a shortcut for a local frontend port; CORS_ORIGINS lists full origins for deployed frontends
ALLOWED_ORIGINS = ["http://localhost", *CORS_ORIGINS]
if ORIGIN:
    ALLOWED_ORIGINS.append(f"http://localhost:{ORIGIN}")


def _exit_with(errors):
    for message in errors:
        print(message, file=sys.stderr, flush=True)
    sys.exit(1)


def validate_env():
    missing = [(var, desc) for var, desc in _REQUIRED if not os.getenv(var)]
    if missing:
        _exit_with(f"[CONFIG] Missing required env var: {var} ({desc})" for var, desc in missing)
    errors = []
    if len(os.getenv("JWT_SECRET")) < MIN_SIGNING_KEY_LENGTH:
        errors.append(f"[CONFIG] JWT_SECRET must be at least {MIN_SIGNING_KEY_LENGTH} characters")
    for name, (_default, maximum) in _NUMERIC.items():
        try:
            _parse_positive_int(name, maximum)
        except ValueError as err:
            errors.append(str(err))
    try:
        _parse_origins()
    except ValueError as err:
        errors.append(str(err))
    if errors:
        _exit_with(errors)
