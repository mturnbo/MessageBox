from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.security import HTTPBearer
from sqlalchemy import or_
from sqlmodel import Session, select

from app.database import get_session
from app.limiter import AUTH_RATE_LIMIT, limiter
from app.models.auth_credentials import AuthCredentials
from app.models.dbmodels import User
from app.models.token import Token
from app.utilites.password import (
    compare_password,
    create_access_token,
    create_refresh_token,
    generate_hashed_password,
    token_claims,
)
from app.utilites.refresh_cookie import clear_refresh_cookie, set_refresh_cookie

router = APIRouter(prefix="/auth", tags=["auth"])
security = HTTPBearer()

DUMMY_PASSWORD_HASH = generate_hashed_password("dummy-password-for-timing-equalization")


@router.post("", response_model=Token)
@limiter.limit(AUTH_RATE_LIMIT)
def authenticate_user(
    request: Request, response: Response, auth_cred: AuthCredentials, session: Session = Depends(get_session)
):
    user = session.exec(
        select(User).where(or_(User.username == auth_cred.username, User.email == auth_cred.username))
    ).first()
    if not user:
        compare_password(auth_cred.password, DUMMY_PASSWORD_HASH)
        raise HTTPException(status_code=401, detail="Invalid credentials")
    if compare_password(auth_cred.password, user.password_hash):
        set_refresh_cookie(response, create_refresh_token(data=token_claims(user)))
        return Token(username=user.username, token=create_access_token(data=token_claims(user)))
    raise HTTPException(status_code=401, detail="Invalid credentials")


@router.post("/logout", status_code=204)
def logout(response: Response):
    clear_refresh_cookie(response)
