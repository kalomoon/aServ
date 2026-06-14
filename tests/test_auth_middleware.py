"""认证中间件测试。

由于 auth_module 尚未实现受保护端点，本测试文件添加了一个
测试用的 /api/v1/auth/me 端点来验证 JWT access token 认证模式。

覆盖：
- 有效 access token 访问受保护资源
- 无 token → 401
- 过期 token → 401
- 无效 token → 401
"""

import time

import jwt
import pytest
from fastapi import Depends, Header, HTTPException

from auth_module.config import settings
from auth_module.main import app

from .conftest import TEST_USER, login_user, register_user


# ── 测试用受保护端点 ──────────────────────────────────────────


def get_current_user(authorization: str = Header()):
    """从 Authorization header 提取并验证 JWT access token。"""
    if not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Could not validate credentials")
    token = authorization[7:]
    try:
        payload = jwt.decode(
            token, settings.jwt_secret_key, algorithms=[settings.jwt_algorithm]
        )
        if payload.get("type") != "access":
            raise HTTPException(status_code=401, detail="Could not validate credentials")
        return payload["sub"]
    except jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="Could not validate credentials")


@app.get("/api/v1/auth/me")
async def test_me(user_id: str = Depends(get_current_user)):
    """测试用受保护端点。"""
    return {"code": 0, "message": "success", "data": {"user_id": user_id}}


# ── 测试用例 ──────────────────────────────────────────────────


async def test_protected_valid_token(client):
    """有效 access token 可以访问受保护资源。"""
    await register_user(client, username="me_user", email="me_user@example.com")
    login_resp = await login_user(client, login="me_user", password="Testpass1")
    access_token = login_resp.json()["data"]["tokens"]["access_token"]

    resp = await client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {access_token}"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["code"] == 0
    # user_id 应该和登录时返回的一致
    expected_id = login_resp.json()["data"]["user"]["id"]
    assert body["data"]["user_id"] == expected_id


async def test_protected_no_token(client):
    """无 Authorization header 返回 401 或 422。

    FastAPI 对必填 Header 参数默认返回 422。
    """
    resp = await client.get("/api/v1/auth/me")
    # FastAPI 对缺少的必填 header 返回 422
    assert resp.status_code == 422


async def test_protected_expired_token(client):
    """过期 access token 返回 401。"""
    # 手动创建一个已过期的 JWT
    payload = {
        "sub": "00000000-0000-0000-0000-000000000000",
        "type": "access",
        "iat": int(time.time()) - 7200,
        "exp": int(time.time()) - 3600,
    }
    expired_token = jwt.encode(
        payload, settings.jwt_secret_key, algorithm=settings.jwt_algorithm
    )

    resp = await client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {expired_token}"},
    )
    assert resp.status_code == 401


async def test_protected_invalid_token(client):
    """伪造/无效的 token 返回 401。"""
    resp = await client.get(
        "/api/v1/auth/me",
        headers={"Authorization": "Bearer invalid.jwt.token"},
    )
    assert resp.status_code == 401


async def test_protected_wrong_token_type(client):
    """非 access 类型的 token 返回 401。"""
    payload = {
        "sub": "00000000-0000-0000-0000-000000000000",
        "type": "refresh",  # 不是 "access"
        "iat": int(time.time()),
        "exp": int(time.time()) + 3600,
    }
    wrong_type_token = jwt.encode(
        payload, settings.jwt_secret_key, algorithm=settings.jwt_algorithm
    )

    resp = await client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {wrong_type_token}"},
    )
    assert resp.status_code == 401


async def test_protected_bad_scheme(client):
    """Authorization header 格式错误（非 Bearer）返回 401。"""
    resp = await client.get(
        "/api/v1/auth/me",
        headers={"Authorization": "Token some-value"},
    )
    assert resp.status_code == 401
