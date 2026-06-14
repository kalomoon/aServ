"""注册接口测试。

覆盖：
- 正常注册 (201)
- 密码强度校验失败 (422)
- 用户名格式校验失败 (422)
- 邮箱格式校验失败 (422)
- 重复用户名 (409)
- 重复邮箱 (409)
- 响应格式验证（{code, message, data} 信封）
"""

import pytest

from .conftest import TEST_USER, register_user


async def test_register_success(client):
    """正常注册返回 201 + UserInfo。"""
    resp = await register_user(
        client,
        username="newuser_reg",
        email="newuser_reg@example.com",
    )
    assert resp.status_code == 201
    body = resp.json()

    # 统一信封格式
    assert body["code"] == 0
    assert body["message"] == "Registration successful"
    assert body["data"] is not None

    # UserInfo 字段
    data = body["data"]
    assert data["username"] == "newuser_reg"
    assert data["email"] == "newuser_reg@example.com"
    assert "id" in data
    # created_at 可能为 None 或 ISO 格式字符串
    assert data.get("created_at") is None or isinstance(data["created_at"], str)


async def test_register_password_too_short(client):
    """密码少于 8 字符返回 422。"""
    resp = await register_user(
        client,
        username="shortpw",
        email="shortpw@example.com",
        password="Ab1",  # 3 chars, 太短
    )
    assert resp.status_code == 422
    body = resp.json()
    assert body["code"] == 42201
    assert body["message"] == "Validation failed"
    assert "errors" in body["data"]


async def test_register_password_no_digit(client):
    """密码不含数字返回 422。"""
    resp = await register_user(
        client,
        username="nodigit",
        email="nodigit@example.com",
        password="abcdefgh",  # 无数字
    )
    assert resp.status_code == 422
    body = resp.json()
    assert body["code"] == 42201


async def test_register_password_no_letter(client):
    """密码不含字母返回 422。"""
    resp = await register_user(
        client,
        username="noletter",
        email="noletter@example.com",
        password="12345678",  # 无字母
    )
    assert resp.status_code == 422
    body = resp.json()
    assert body["code"] == 42201


async def test_register_username_too_short(client):
    """用户名少于 3 字符返回 422。"""
    resp = await register_user(
        client,
        username="ab",
        email="shortname@example.com",
    )
    assert resp.status_code == 422


async def test_register_username_invalid_chars(client):
    """用户名包含非法字符返回 422。"""
    resp = await register_user(
        client,
        username="bad user!",
        email="badchars@example.com",
    )
    assert resp.status_code == 422


async def test_register_invalid_email(client):
    """邮箱格式错误返回 422。"""
    resp = await client.post(
        "/api/v1/auth/register",
        json={"username": "emailtest", "email": "not-an-email", "password": "Testpass1"},
    )
    assert resp.status_code == 422


async def test_register_duplicate_username(client):
    """重复用户名返回 409。"""
    # 先注册一个用户
    await register_user(
        client,
        username="dup_user",
        email="dup_user@example.com",
    )
    # 用相同用户名、不同邮箱注册
    resp = await register_user(
        client,
        username="dup_user",
        email="dup_user_other@example.com",
    )
    assert resp.status_code == 409
    body = resp.json()
    assert body["code"] == 40901
    assert "already exists" in body["message"].lower()


async def test_register_duplicate_email(client):
    """重复邮箱返回 409。"""
    # 先注册一个用户
    await register_user(
        client,
        username="dup_email_user",
        email="dup_email@example.com",
    )
    # 用不同用户名、相同邮箱注册
    resp = await register_user(
        client,
        username="dup_email_user2",
        email="dup_email@example.com",
    )
    assert resp.status_code == 409
    body = resp.json()
    assert body["code"] == 40901


async def test_register_missing_fields(client):
    """缺少必填字段返回 422。"""
    resp = await client.post(
        "/api/v1/auth/register",
        json={"username": "missing"},
    )
    assert resp.status_code == 422
