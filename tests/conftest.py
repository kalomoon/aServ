"""测试基础设施 — conftest.py

提供 SQLite async engine、session fixture、AsyncClient fixture 等。
环境变量必须在任何 auth_module 导入之前设置。
"""

import os

# ── 必须在 auth_module 导入前设置 ────────────────────────────
os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///./test.db")
os.environ.setdefault("JWT_SECRET_KEY", "test-secret-key")
os.environ.setdefault("TESTING", "true")  # 放宽速率限制，避免测试触发 429

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from auth_module.database import Base, get_db
from auth_module.main import app

TEST_DB_URL = "sqlite+aiosqlite:///./test.db"


@pytest_asyncio.fixture(scope="session", loop_scope="session")
async def test_engine():
    """会话级 SQLite async engine，测试结束后清理文件。"""
    engine = create_async_engine(
        TEST_DB_URL,
        echo=False,
        connect_args={"timeout": 30},
    )
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield engine
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await engine.dispose()
    try:
        os.remove("./test.db")
    except FileNotFoundError:
        pass


@pytest_asyncio.fixture(autouse=True)
async def cleanup_data(test_engine):
    """每个测试后清空所有表数据，保证测试隔离。"""
    yield
    async with test_engine.begin() as conn:
        for table in reversed(Base.metadata.sorted_tables):
            await conn.execute(table.delete())


@pytest_asyncio.fixture
async def db_session(test_engine):
    """每个测试独立的 async session。"""
    session_factory = async_sessionmaker(
        test_engine, class_=AsyncSession, expire_on_commit=False
    )
    async with session_factory() as session:
        yield session
        await session.rollback()


@pytest_asyncio.fixture
async def client(test_engine):
    """httpx AsyncClient，覆盖 get_db 依赖注入。"""
    session_factory = async_sessionmaker(
        test_engine, class_=AsyncSession, expire_on_commit=False
    )

    async def get_test_db():
        async with session_factory() as session:
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    app.dependency_overrides[get_db] = get_test_db
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        yield c
    app.dependency_overrides.clear()


# ── 测试数据和工具 ────────────────────────────────────────────

TEST_USER = {
    "username": "testuser",
    "email": "test@example.com",
    "password": "Testpass1",
}


async def register_user(client, **overrides):
    """辅助函数：注册用户并返回响应。"""
    data = {**TEST_USER, **overrides}
    return await client.post("/api/v1/auth/register", json=data)


async def login_user(client, login=None, password=None):
    """辅助函数：登录用户并返回响应。"""
    return await client.post(
        "/api/v1/auth/login",
        json={
            "login": login or TEST_USER["username"],
            "password": password or TEST_USER["password"],
        },
    )
