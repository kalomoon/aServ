import re
from typing import Any
from uuid import UUID

from pydantic import BaseModel, EmailStr, field_validator


# ── 请求模型 ──────────────────────────────────────────────


class RegisterRequest(BaseModel):
    username: str
    email: EmailStr
    password: str

    @field_validator("username")
    @classmethod
    def validate_username(cls, v: str) -> str:
        if not (3 <= len(v) <= 32):
            raise ValueError("Username must be 3-32 characters")
        if not re.match(r"^[a-zA-Z0-9_]+$", v):
            raise ValueError(
                "Username can only contain letters, digits, and underscores"
            )
        return v

    @field_validator("password")
    @classmethod
    def validate_password(cls, v: str) -> str:
        if not (8 <= len(v) <= 128):
            raise ValueError("Password must be 8-128 characters")
        if not re.search(r"[a-zA-Z]", v):
            raise ValueError("Password must contain at least one letter")
        if not re.search(r"\d", v):
            raise ValueError("Password must contain at least one digit")
        return v


class LoginRequest(BaseModel):
    login: str  # 用户名或邮箱
    password: str


class RefreshRequest(BaseModel):
    refresh_token: str


# ── 响应模型 ──────────────────────────────────────────────


class ApiResponse(BaseModel):
    code: int = 0
    message: str = "success"
    data: Any = None


class UserInfo(BaseModel):
    id: UUID
    username: str
    email: str
    created_at: str | None = None


class TokenPair(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "Bearer"
    access_expires_in: int
    refresh_expires_in: int
