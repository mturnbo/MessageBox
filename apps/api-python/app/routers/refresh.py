from fastapi import APIRouter, Cookie, Depends, HTTPException, Request
from sqlmodel import Session

from app.database import get_session
from app.limiter import AUTH_RATE_LIMIT, limiter
from app.utilites.password import create_access_token, decode_token, find_token_user, token_claims
from app.utilites.refresh_cookie import REFRESH_COOKIE

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/refresh")
@limiter.limit(AUTH_RATE_LIMIT)
def refresh_token(
    request: Request,
    refresh_cookie: str | None = Cookie(default=None, alias=REFRESH_COOKIE),
    session: Session = Depends(get_session),
):
    payload = decode_token(refresh_cookie) if refresh_cookie else None
    if not payload or payload.get("type") != "refresh":
        raise HTTPException(status_code=401, detail="Invalid refresh token")
    user = find_token_user(session, payload)
    if not user:
        raise HTTPException(status_code=401, detail="Invalid refresh token")
    token = create_access_token(data=token_claims(user))
    return {"token": token}
