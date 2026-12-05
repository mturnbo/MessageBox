from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request
from fastapi.security import HTTPBearer
from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from app.database import get_session
from app.limiter import API_RATE_LIMIT, AUTH_RATE_LIMIT, limiter
from app.models.dbmodels import Message, User, UserOut, UserSummary, UserUpdateRequest
from app.models.newuser import NewUser
from app.utilites.password import generate_hashed_password, get_current_user

router = APIRouter(prefix="/users", tags=["users"])
security = HTTPBearer()

MAX_LIMIT = 100


# The username/email checks can race a concurrent request, so the unique constraint has the final say
def _commit_user(session: Session, user: User) -> None:
    session.add(user)
    try:
        session.commit()
    except IntegrityError as err:
        session.rollback()
        raise HTTPException(status_code=400, detail="Username or email already exists") from err
    session.refresh(user)


def _user_out(user: User) -> UserOut:
    return UserOut(
        id=user.id,
        username=user.username,
        email=user.email,
        first_name=user.first_name,
        last_name=user.last_name,
        device_address=user.device_address,
        date_created=user.created_at,
        last_login=user.last_seen,
    )


def _user_view(user: User, current_user: User) -> UserOut | UserSummary:
    if user.id == current_user.id:
        return _user_out(user)
    return UserSummary(
        id=user.id,
        username=user.username,
        first_name=user.first_name,
        last_name=user.last_name,
    )


@router.get("/", response_model=list[UserOut | UserSummary])
@limiter.limit(API_RATE_LIMIT)
def get_all_users(
    request: Request,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=100, ge=1, le=MAX_LIMIT),
):
    users = session.exec(select(User).offset(offset).limit(limit)).all()
    return [_user_view(u, current_user) for u in users]


@router.get("/{limit}/{page}", response_model=list[UserOut | UserSummary])
@limiter.limit(API_RATE_LIMIT)
def get_all_users_paginated(
    request: Request,
    limit: int = Path(ge=1, le=MAX_LIMIT),
    page: int = Path(ge=1),
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    offset = (page - 1) * limit
    users = session.exec(select(User).offset(offset).limit(limit)).all()
    return [_user_view(u, current_user) for u in users]


@router.get("/{user_id}", response_model=UserOut | UserSummary)
@limiter.limit(API_RATE_LIMIT)
def get_user(
    request: Request,
    user_id: str,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    try:
        uid = int(user_id)
    except ValueError:
        uid = None

    user = session.exec(
        select(User).where(or_(User.id == uid, User.username == user_id, User.email == user_id))
    ).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    return _user_view(user, current_user)


@router.post("/register", response_model=UserOut, status_code=201)
@limiter.limit(AUTH_RATE_LIMIT)
def create_user(
    request: Request,
    user_data: NewUser,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    if session.exec(select(User).where(User.username == user_data.username)).first():
        raise HTTPException(status_code=400, detail="Username already exists")

    if session.exec(select(User).where(User.email == user_data.email)).first():
        raise HTTPException(status_code=400, detail="Email already exists")

    new_user = User(
        username=user_data.username,
        email=user_data.email,
        password_hash=generate_hashed_password(user_data.password),
        first_name=user_data.first_name,
        last_name=user_data.last_name,
        device_address=user_data.device_address,
        created_at=datetime.now(UTC),
    )

    _commit_user(session, new_user)
    return _user_out(new_user)


@router.post("/update", response_model=UserOut)
@limiter.limit(API_RATE_LIMIT)
def update_user(
    request: Request,
    payload: UserUpdateRequest,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    if current_user.id != payload.id:
        raise HTTPException(status_code=403, detail="Forbidden")
    user = session.get(User, payload.id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    fields = payload.user_update
    if fields.username is not None:
        existing = session.exec(select(User).where(User.username == fields.username)).first()
        if existing and existing.id != user.id:
            raise HTTPException(status_code=400, detail="Username already exists")
    if fields.email is not None:
        existing = session.exec(select(User).where(User.email == fields.email)).first()
        if existing and existing.id != user.id:
            raise HTTPException(status_code=400, detail="Email already exists")

    if fields.username is not None:
        user.username = fields.username
    if fields.email is not None:
        user.email = fields.email
    if fields.password is not None:
        user.password_hash = generate_hashed_password(fields.password)
    if fields.first_name is not None:
        user.first_name = fields.first_name
    if fields.last_name is not None:
        user.last_name = fields.last_name
    if fields.device_address is not None:
        user.device_address = fields.device_address

    _commit_user(session, user)
    return _user_out(user)


@router.delete("/delete/{id}", response_model=UserOut)
@limiter.limit(API_RATE_LIMIT)
def delete_user(
    request: Request,
    id: int,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    if current_user.id != id:
        raise HTTPException(status_code=403, detail="Forbidden")
    user = session.get(User, id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    # Messages keep a RESTRICT foreign key to users, so a user with messages can't be deleted
    has_messages = session.exec(
        select(Message.id).where(or_(Message.sender_id == id, Message.recipient_id == id)).limit(1)
    ).first()
    if has_messages is not None:
        raise HTTPException(status_code=409, detail="User has messages")

    out = _user_out(user)
    session.delete(user)
    session.commit()
    return out
