"""Token 刷新测试。

覆盖：
- 有效 refresh token → 新 token pair
- 过期 refresh token → 401
- 无效 refresh token → 401
- Token 轮换：旧 token 被撤销 (reuse detection)
"""

import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from auth_module.auth import _hash_token, generate_refresh_token, store_refresh_token
from auth_module.models import RefreshToken, User

from .conftest import TEST_USER, login_user, register_user


async def _get_tokens(client, username="refresh_user"):
    """注册并登录，返回 (access_token, refresh_token)。"""
    await register_user(
        client,
        username=username,
        email=f"{username}@example.com",
    )
    resp = await login_user(client, login=username, password=TEST_USER["password"])
    tokens = resp.json()["data"]["tokens"]
    return tokens["access_token"], tokens["refresh_token"]


async def test_refresh_valid(client):
    """有效 refresh token 返回新 token pair。"""
    _, old_refresh = await _get_tokens(client, username="refresh_valid")

    resp = await client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": old_refresh},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["code"] == 0
    assert body["message"] == "Token refreshed"

    new_tokens = body["data"]
    assert "access_token" in new_tokens
    assert "refresh_token" in new_tokens
    assert new_tokens["token_type"] == "Bearer"
    assert new_tokens["access_expires_in"] == 900
    assert new_tokens["refresh_expires_in"] == 604800

    # 新 token 应该和旧 token 不同
    assert new_tokens["refresh_token"] != old_refresh


async def test_refresh_expired(client, db_session):
    """过期 refresh token 返回 401。"""
    # 注册用户
    await register_user(
        client, username="refresh_exp", email="refresh_exp@example.com"
    )

    # 查找用户
    result = await db_session.execute(
        select(User).where(User.username == "refresh_exp")
    )
    user = result.scalar_one()

    # 手动创建一个已过期的 refresh token
    raw_token = generate_refresh_token()
    record = RefreshToken(
        user_id=user.id,
        token_hash=_hash_token(raw_token),
        expires_at=datetime.now(timezone.utc) - timedelta(days=10),
    )
    db_session.add(record)
    await db_session.commit()

    # 尝试用过期 token 刷新
    resp = await client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": raw_token},
    )
    assert resp.status_code == 401
    body = resp.json()
    assert body["code"] == 40102


async def test_refresh_invalid_token(client):
    """完全无效的 refresh token 返回 401。"""
    resp = await client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": "this-is-not-a-real-token"},
    )
    assert resp.status_code == 401
    body = resp.json()
    assert body["code"] == 40102


async def test_refresh_token_reuse_detection(client, db_session):
    """旧 refresh token 被重用时触发安全机制：撤销该用户所有 token。"""
    _, old_refresh = await _get_tokens(client, username="reuse_detect")

    # 第一次刷新：成功，旧 token 被标记为 revoked
    resp1 = await client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": old_refresh},
    )
    assert resp1.status_code == 200
    new_tokens = resp1.json()["data"]

    # 第二次使用旧 token：应触发 reuse detection → 401
    resp2 = await client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": old_refresh},
    )
    assert resp2.status_code == 401

    # 验证：新 token 也应该被撤销（reuse detection 撤销了该用户所有 token）
    resp3 = await client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": new_tokens["refresh_token"]},
    )
    assert resp3.status_code == 401
