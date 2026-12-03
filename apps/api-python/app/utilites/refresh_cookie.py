"""The refresh token lives only in an httpOnly cookie, so page scripts can never read it."""

from fastapi import Response

from app.config import JWT_REFRESH_EXPIRATION_TIME

REFRESH_COOKIE = "mb_refresh_token"
REFRESH_COOKIE_PATH = "/v1/auth/refresh"


def set_refresh_cookie(response: Response, refresh_token: str):
    response.set_cookie(
        REFRESH_COOKIE,
        refresh_token,
        max_age=JWT_REFRESH_EXPIRATION_TIME,
        path=REFRESH_COOKIE_PATH,
        secure=True,
        httponly=True,
        samesite="strict",
    )


def clear_refresh_cookie(response: Response):
    response.delete_cookie(REFRESH_COOKIE, path=REFRESH_COOKIE_PATH, secure=True, httponly=True, samesite="strict")
