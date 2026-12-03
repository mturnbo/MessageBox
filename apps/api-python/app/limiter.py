import os

from slowapi import Limiter
from slowapi.util import get_remote_address

from app.config import API_RATE_LIMIT_MAX, API_RATE_LIMIT_WINDOW_MS, AUTH_RATE_LIMIT_MAX, AUTH_RATE_LIMIT_WINDOW_MS

_window_minutes = max(1, AUTH_RATE_LIMIT_WINDOW_MS // 60000)
AUTH_RATE_LIMIT = f"{AUTH_RATE_LIMIT_MAX}/{_window_minutes} minutes"

_api_window_minutes = max(1, API_RATE_LIMIT_WINDOW_MS // 60000)
API_RATE_LIMIT = f"{API_RATE_LIMIT_MAX}/{_api_window_minutes} minute"

RATE_LIMIT_STORAGE_URI = os.getenv("RATE_LIMIT_STORAGE_URI", "memory://")

limiter = Limiter(key_func=get_remote_address, storage_uri=RATE_LIMIT_STORAGE_URI)
