import structlog
from fastapi import APIRouter, Depends, Request
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from . import auth, exceptions
from .config import settings
from .database import get_db
from .dependencies import LOGIN_LIMIT, REFRESH_LIMIT, limiter
from .models import User
from .schemas import (
    ApiResponse,
    LoginRequest,
    RefreshRequest,
    RegisterRequest,
    TokenPair,
    UserInfo,
)

logger = structlog.get_logger()

router = APIRouter(prefix="/api/v1/auth", tags=["Authentication"])


@router.post("/register", response_model=ApiResponse, status_code=201)
async def register(body: RegisterRequest, db: AsyncSession = Depends(get_db)):
    """用户注册。"""

    # 检查用户名和邮箱是否已存在
    stmt = select(User).where(
        (User.username == body.username) | (User.email == body.email)
    )
    result = await db.execute(stmt)
    existing = result.scalar_one_or_none()

    if existing:
        logger.warning("registration_failed", reason="username_or_email_exists")
        raise exceptions.conflict("Username or email already exists")

    # 创建用户
    user = User(
        username=body.username,
        email=body.email,
        password_hash=auth.hash_password(body.password),
    )
    db.add(user)
    try:
        await db.flush()
    except IntegrityError:
        # ⚠️ P0-4：并发注册竞态 — UNIQUE 约束冲突时转为 409
        await db.rollback()
        logger.warning("registration_failed", reason="unique_constraint_violation")
        raise exceptions.conflict("Username or email already exists")
    await db.refresh(user)
    logger.info("user_registered", user_id=str(user.id), username=user.username)

    return ApiResponse(
        code=0,
        message="Registration successful",
        data=UserInfo(
            id=user.id,
            username=user.username,
            email=user.email,
            created_at=user.created_at.isoformat() if user.created_at else None,
        ).model_dump(),
    )


@router.post("/login", response_model=ApiResponse)
@limiter.limit(LOGIN_LIMIT)
async def login(request: Request, body: LoginRequest, db: AsyncSession = Depends(get_db)):
    """用户登录，签发 Token 对。"""

    # 根据 login 字段是否包含 @ 决定用邮箱还是用户名查询
    if "@" in body.login:
        stmt = select(User).where(User.email == body.login)
    else:
        stmt = select(User).where(User.username == body.login)

    result = await db.execute(stmt)
    user = result.scalar_one_or_none()

    # ⚠️ 防枚举：不区分用户不存在和密码错误
    if (
        user is None
        or not user.is_active
        or not auth.verify_password(body.password, user.password_hash)
    ):
        logger.warning("login_failed", login=body.login)
        raise exceptions.unauthorized()

    # 签发 Token
    access_token = auth.create_access_token(user.id)
    refresh_token = auth.generate_refresh_token()
    await auth.store_refresh_token(db, user.id, refresh_token)
    logger.info("login_success", user_id=str(user.id))

    return ApiResponse(
        code=0,
        message="Login successful",
        data={
            "user": UserInfo(
                id=user.id,
                username=user.username,
                email=user.email,
            ).model_dump(),
            "tokens": TokenPair(
                access_token=access_token,
                refresh_token=refresh_token,
                access_expires_in=settings.access_token_expire_minutes * 60,
                refresh_expires_in=settings.refresh_token_expire_days * 86400,
            ).model_dump(),
        },
    )


@router.post("/refresh", response_model=ApiResponse)
@limiter.limit(REFRESH_LIMIT)
async def refresh_token(request: Request, body: RefreshRequest, db: AsyncSession = Depends(get_db)):
    """使用 Refresh Token 换取新 Token 对。"""

    token_data = await auth.validate_refresh_token(db, body.refresh_token)
    if token_data is None:
        logger.warning("token_refresh_failed", reason="invalid_or_expired")
        raise exceptions.unauthorized(
            message="Invalid or expired refresh token", code=40102
        )

    token_record, user = token_data

    # 轮转：撤销旧 Token，签发新 Token 对
    new_refresh_token = await auth.rotate_refresh_token(db, token_record, user.id)
    new_access_token = auth.create_access_token(user.id)
    logger.info("token_refreshed", user_id=str(user.id))

    return ApiResponse(
        code=0,
        message="Token refreshed",
        data=TokenPair(
            access_token=new_access_token,
            refresh_token=new_refresh_token,
            access_expires_in=settings.access_token_expire_minutes * 60,
            refresh_expires_in=settings.refresh_token_expire_days * 86400,
        ).model_dump(),
    )
