"""核心认证逻辑。

⚠️ 安全敏感模块：所有密码和 Token 操作在此集中管理。
"""

import hashlib
import secrets
import uuid
from datetime import datetime, timedelta, timezone

import jwt
import structlog
from passlib.context import CryptContext
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from .config import settings
from .models import RefreshToken, User

logger = structlog.get_logger()

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")


# ── 密码操作 ──────────────────────────────────────────────


def hash_password(password: str) -> str:
    """使用 bcrypt 对密码进行哈希。"""
    return pwd_context.hash(password)


def verify_password(plain: str, hashed: str) -> bool:
    """验证明文密码是否与哈希匹配。"""
    return pwd_context.verify(plain, hashed)


# ── JWT 操作 ──────────────────────────────────────────────


def create_access_token(user_id: uuid.UUID) -> str:
    """签发短期 Access Token。"""
    payload = {
        "sub": str(user_id),
        "type": "access",
        "iat": datetime.now(timezone.utc),
        "exp": datetime.now(timezone.utc)
        + timedelta(minutes=settings.access_token_expire_minutes),
    }
    return jwt.encode(payload, settings.jwt_secret_key, algorithm=settings.jwt_algorithm)


# ── Refresh Token 操作 ────────────────────────────────────


def _hash_token(token: str) -> str:
    """对 Token 进行 SHA-256 哈希，用于数据库存储。"""
    return hashlib.sha256(token.encode()).hexdigest()


def generate_refresh_token() -> str:
    """生成一个 URL-safe 的随机 Refresh Token（64 字节）。"""
    return secrets.token_urlsafe(64)


async def store_refresh_token(
    db: AsyncSession, user_id: uuid.UUID, token: str
) -> None:
    """将 Refresh Token 的哈希存入数据库。"""
    record = RefreshToken(
        user_id=user_id,
        token_hash=_hash_token(token),
        expires_at=datetime.now(timezone.utc)
        + timedelta(days=settings.refresh_token_expire_days),
    )
    db.add(record)


async def validate_refresh_token(
    db: AsyncSession, raw_token: str
) -> tuple[RefreshToken, User] | None:
    """验证 Refresh Token 是否有效。

    Returns:
        (token_record, user) 如果验证通过，否则返回 None。

    ⚠️ 安全机制 — 重用检测：
    如果 Token 哈希存在于数据库中但已被 revoked，
    说明 Token 可能被盗用，撤销该用户所有 Refresh Token。
    """
    token_hash = _hash_token(raw_token)

    # 查找 Token 记录（包括已撤销的，用于重用检测）
    stmt = select(RefreshToken).where(RefreshToken.token_hash == token_hash)
    result = await db.execute(stmt)
    token_record = result.scalar_one_or_none()

    if token_record is None:
        return None

    # ⚠️ 重用检测：已撤销的 Token 被再次使用
    if token_record.revoked:
        logger.warning(
            "token_replay_detected",
            user_id=str(token_record.user_id),
            token_hash=token_hash[:12] + "...",
        )
        await _revoke_all_user_tokens(db, token_record.user_id)
        # 必须在抛异常前提交，否则 get_db 会回滚撤销操作
        await db.commit()
        return None

    # 检查是否过期（兼容 SQLite 不存储时区信息的情况）
    now = datetime.now(timezone.utc)
    expires = token_record.expires_at
    if expires.tzinfo is None:
        expires = expires.replace(tzinfo=timezone.utc)
    if expires < now:
        return None

    # 加载关联用户
    user_stmt = select(User).where(User.id == token_record.user_id, User.is_active.is_(True))
    user_result = await db.execute(user_stmt)
    user = user_result.scalar_one_or_none()

    if user is None:
        return None

    return token_record, user


async def rotate_refresh_token(
    db: AsyncSession, old_record: RefreshToken, user_id: uuid.UUID
) -> str:
    """轮转 Refresh Token：撤销旧的，签发新的。

    Returns:
        新的 Refresh Token 明文。
    """
    # 撤销旧 Token
    old_record.revoked = True
    await db.flush()

    # 签发新 Token
    new_token = generate_refresh_token()
    await store_refresh_token(db, user_id, new_token)
    return new_token


async def _revoke_all_user_tokens(db: AsyncSession, user_id: uuid.UUID) -> None:
    """撤销某用户所有未过期的 Refresh Token（安全应急措施）。"""
    stmt = (
        update(RefreshToken)
        .where(RefreshToken.user_id == user_id, RefreshToken.revoked.is_(False))
        .values(revoked=True)
    )
    await db.execute(stmt)
