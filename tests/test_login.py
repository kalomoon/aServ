"""登录接口测试。

覆盖：
- 正确凭据登录 (200 + token pair)
- 用户名登录 vs 邮箱登录
- 错误密码 (401)
- 不存在用户 (401)
- Token 格式验证（JWT 结构、claims 正确）
"""

import time

import jwt
import pytest

from .conftest import TEST_USER, login_user, register_user


async def test_login_success(client):
    """正确凭据登录返回 200 + user + tokens。"""
    await register_user(client, username="login_ok", email="login_ok@example.com")
    resp = await login_user(client, login="login_ok", password="Testpass1")

    assert resp.status_code == 200
    body = resp.json()
    assert body["code"] == 0
    assert body["message"] == "Login successful"

    data = body["data"]
    # 用户信息
    assert "user" in data
    assert data["user"]["username"] == "login_ok"
    assert data["user"]["email"] == "login_ok@example.com"
    assert "id" in data["user"]

    # Token 对
    tokens = data["tokens"]
    assert "access_token" in tokens
    assert "refresh_token" in tokens
    assert tokens["token_type"] == "Bearer"
    assert tokens["access_expires_in"] == 900  # 15 * 60
    assert tokens["refresh_expires_in"] == 604800  # 7 * 86400


async def test_login_with_email(client):
    """使用邮箱登录成功。"""
    await register_user(client, username="email_login", email="email_login@example.com")
    resp = await login_user(client, login="email_login@example.com", password="Testpass1")
    assert resp.status_code == 200
    body = resp.json()
    assert body["code"] == 0


async def test_login_wrong_password(client):
    """错误密码返回 401。"""
    await register_user(client, username="wrong_pw", email="wrong_pw@example.com")
    resp = await login_user(client, login="wrong_pw", password="Wrongpass1")
    assert resp.status_code == 401
    body = resp.json()
    assert body["code"] == 40101
    assert "invalid" in body["message"].lower() or "credential" in body["message"].lower()


async def test_login_nonexistent_user(client):
    """不存在用户返回 401（与密码错误不区分）。"""
    resp = await login_user(client, login="ghost_user", password="Testpass1")
    assert resp.status_code == 401
    body = resp.json()
    assert body["code"] == 40101


async def test_login_token_jwt_structure(client):
    """Access Token 必须是有效的 JWT，包含正确的 claims。"""
    await register_user(client, username="jwt_check", email="jwt_check@example.com")
    resp = await login_user(client, login="jwt_check", password="Testpass1")
    tokens = resp.json()["data"]["tokens"]

    # 解码 JWT（不验证过期，只验证结构和 claims）
    secret = "test-secret-key"
    payload = jwt.decode(
        tokens["access_token"],
        secret,
        algorithms=["HS256"],
        options={"verify_exp": False},
    )

    assert payload["type"] == "access"
    assert "sub" in payload  # user_id (UUID string)
    assert "iat" in payload
    assert "exp" in payload

    # sub 应该和 user.id 一致
    user_id = resp.json()["data"]["user"]["id"]
    assert payload["sub"] == user_id

    # exp 应该在 iat + 15min 左右
    assert payload["exp"] - payload["iat"] == 900


async def test_login_inactive_user(client, db_session):
    """被禁用的用户无法登录，返回 401。"""
    from auth_module.models import User
    from sqlalchemy import select

    # 先注册
    await register_user(client, username="inactive_u", email="inactive_u@example.com")

    # 直接在数据库禁用用户
    result = await db_session.execute(
        select(User).where(User.username == "inactive_u")
    )
    user = result.scalar_one()
    user.is_active = False
    await db_session.commit()

    resp = await login_user(client, login="inactive_u", password="Testpass1")
    assert resp.status_code == 401
