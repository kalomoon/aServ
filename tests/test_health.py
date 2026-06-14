"""健康检查端点测试。

覆盖：
- GET /health（存活探针）
- GET /health/ready（就绪探针 + 数据库断连场景）
"""

import pytest
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine


async def test_health_liveness(client):
    """GET /health 返回 200 + {"status": "ok"}。"""
    resp = await client.get("/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body == {"status": "ok"}


async def test_health_readiness(client):
    """GET /health/ready 数据库可达时返回 200 + ready。"""
    resp = await client.get("/health/ready")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ready"
    assert body["database"] == "connected"


async def test_health_readiness_db_disconnected(client, monkeypatch):
    """GET /health/ready 数据库不可达时返回 503。

    策略：将 main 模块的 async_session 替换为指向不存在路径的会话，
    使 SELECT 1 抛出异常，触发 503 响应。
    """
    import auth_module.main as main_mod

    broken_engine = create_async_engine(
        "sqlite+aiosqlite:////nonexistent_dir_path/test.db"
    )
    broken_session = async_sessionmaker(broken_engine, class_=AsyncSession)

    monkeypatch.setattr(main_mod, "async_session", broken_session)

    resp = await client.get("/health/ready")
    assert resp.status_code == 503
    body = resp.json()
    assert body["status"] == "not_ready"
    assert body["database"] == "disconnected"

    await broken_engine.dispose()
