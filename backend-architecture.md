# 后端架构方案 — 项目搭建指南

> 版本：1.0.0
> 基于已有认证模块（auth_module）的完整后端架构设计
> 技术栈：Python 3.12+ / FastAPI / PostgreSQL / SQLAlchemy 2.0 async / Alembic / pytest

---

## 目录

1. [项目结构规范](#1-项目结构规范)
2. [数据库迁移方案](#2-数据库迁移方案alembic)
3. [环境配置](#3-环境配置)
4. [测试策略](#4-测试策略)
5. [日志与错误处理](#5-日志与错误处理)
6. [安全规范](#6-安全规范)
7. [API 扩展建议](#7-api-扩展建议)
8. [给 DevOps 专家的依赖说明](#8-给-devops-专家的依赖说明)

---

## 1. 项目结构规范

### 1.1 完整目录结构

```
auth-service/                          # 项目根目录
├── alembic/                           # Alembic 迁移目录（由 alembic init 生成）
│   ├── versions/                      # 迁移版本文件
│   │   └── 001_initial_schema.py      # 首次迁移：users + refresh_tokens 表
│   ├── env.py                         # 迁移环境配置（需定制，见第 2 节）
│   ├── script.py.mako                 # 迁移脚本模板
│   └── README
├── alembic.ini                        # Alembic 配置文件
├── src/                               # 源码根目录
│   └── app/                           # 应用主包
│       ├── __init__.py
│       ├── main.py                    # FastAPI 应用入口（lifespan、中间件注册）
│       ├── config.py                  # 环境变量配置（pydantic-settings）
│       ├── database.py                # 异步数据库连接、Base、get_db
│       │
│       ├── models/                    # SQLAlchemy ORM 模型
│       │   ├── __init__.py            # 导出所有模型，确保 Alembic 能发现它们
│       │   └── user.py                # User + RefreshToken 模型
│       │
│       ├── schemas/                   # Pydantic 请求/响应模型
│       │   ├── __init__.py
│       │   ├── common.py              # ApiResponse 统一响应、分页模型
│       │   └── auth.py                # RegisterRequest, LoginRequest, TokenPair 等
│       │
│       ├── api/                       # API 路由层（薄层，只做参数接收和响应封装）
│       │   ├── __init__.py
│       │   ├── deps.py                # 公共依赖项（get_current_user, get_db 等）
│       │   └── v1/                    # API v1 版本
│       │       ├── __init__.py
│       │       ├── router.py          # v1 总路由，聚合所有子路由
│       │       └── auth.py            # 认证路由（register/login/refresh）
│       │
│       ├── services/                  # 业务逻辑层（核心认证逻辑在此）
│       │   ├── __init__.py
│       │   └── auth.py                # hash_password, create_access_token, validate_refresh_token 等
│       │
│       ├── core/                      # 核心工具（与业务无关的通用能力）
│       │   ├── __init__.py
│       │   ├── exceptions.py          # 统一错误响应函数
│       │   ├── security.py            # CORS、Rate Limiting 配置
│       │   └── logging.py             # structlog 日志配置
│       │
│       └── middleware/                # 自定义中间件
│           ├── __init__.py
│           └── request_logging.py     # 请求日志中间件
│
├── tests/                             # 测试目录
│   ├── __init__.py
│   ├── conftest.py                    # 全局 fixtures（async client、db session、test user）
│   ├── unit/                          # 单元测试
│   │   ├── __init__.py
│   │   ├── test_auth_service.py       # services/auth.py 的单元测试
│   │   └── test_schemas.py            # Pydantic 模型校验测试
│   └── integration/                   # 集成测试（含 API 端到端测试）
│       ├── __init__.py
│       └── test_auth_api.py           # 三个接口的集成测试
│
├── .env                               # 开发环境变量（不提交 Git）
├── .env.example                       # 环境变量模板（提交 Git）
├── .env.test                          # 测试环境变量
├── .gitignore
├── pyproject.toml                     # 项目元数据 + 工具配置（pytest, ruff, mypy 等）
├── requirements/                      # 分环境依赖
│   ├── base.txt                       # 公共依赖
│   ├── dev.txt                        # 开发额外依赖（debug 工具等）
│   └── test.txt                       # 测试额外依赖（pytest 等）
└── Dockerfile                         # 容器构建（DevOps 专家负责）
```

### 1.2 设计理由

| 决策 | 理由 |
|------|------|
| `src/` 布局 | 避免测试时意外导入未安装的本地包，Python 社区推荐的标准布局 |
| `api/` 与 `services/` 分离 | 路由层只做参数接收、依赖注入和响应封装；业务逻辑在 services 层，便于单元测试和复用 |
| `api/v1/` 版本目录 | 为后续 API v2 预留空间，版本间互不影响 |
| `models/` 独立目录 | 随着项目增长，模型文件会增多（User、Profile、Post 等），独立目录比单文件更可持续 |
| `schemas/` 独立目录 | 同上，请求/响应模型与 ORM 模型职责不同，分开放置避免混淆 |
| `core/` 目录 | 放置与业务无关的通用能力（日志、安全配置、异常），新模块可直接引用 |

### 1.3 现有代码迁移指南

现有 `auth_module/` 下的文件按以下方式迁移到新结构：

| 原文件 | 目标路径 | 迁移说明 |
|--------|----------|----------|
| `auth_module/config.py` | `src/app/config.py` | 直接移动，需增加多环境支持（见第 3 节） |
| `auth_module/database.py` | `src/app/database.py` | 直接移动 |
| `auth_module/models.py` | `src/app/models/user.py` | 拆分到 `models/` 目录，**需将 `sqlalchemy.dialects.postgresql.UUID` 替换为 `sqlalchemy.types.Uuid`**（见下方说明） |
| `auth_module/schemas.py` | `src/app/schemas/auth.py` + `src/app/schemas/common.py` | `ApiResponse` 移到 `common.py`，其余移到 `auth.py` |
| `auth_module/auth.py` | `src/app/services/auth.py` | 直接移动，这是业务逻辑层 |
| `auth_module/exceptions.py` | `src/app/core/exceptions.py` | 直接移动 |
| `auth_module/routes.py` | `src/app/api/v1/auth.py` | 移动并调整导入路径 |
| `auth_module/main.py` | `src/app/main.py` | 移动，增加中间件注册、日志初始化（见第 5 节） |

**关键变更 — UUID 类型跨数据库兼容：**

现有 `models.py` 使用 `sqlalchemy.dialects.postgresql.UUID`，这是 PostgreSQL 专有类型，会导致 SQLite 测试失败。SQLAlchemy 2.0+ 提供了跨数据库的 `sqlalchemy.types.Uuid` 类型：

```python
# 变更前（PostgreSQL only）
from sqlalchemy.dialects.postgresql import UUID
id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)

# 变更后（PostgreSQL + SQLite 兼容）
from sqlalchemy.types import Uuid
id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
```

> Tradeoff：`sqlalchemy.types.Uuid` 在 PostgreSQL 上自动使用原生 `UUID` 类型，在 SQLite 上使用 `CHAR(32)` 存储。性能上无显著差异，但牺牲了 PostgreSQL 原生 UUID 的索引效率优势（对于当前规模可忽略）。

**导入路径变更示例：**

```python
# 变更前（auth_module 内部相对导入）
from .config import settings
from .models import User

# 变更后（src/app 内部相对导入）
from ..config import settings       # services/auth.py 中的导入
from ..models.user import User     # services/auth.py 中的导入
```

---

## 2. 数据库迁移方案（Alembic）

### 2.1 初始化 Alembic

```bash
# 在项目根目录执行
cd auth-service
alembic init -t async alembic
```

### 2.2 配置 alembic.ini

```ini
# alembic.ini（仅展示需修改的部分）

[alembic]
# 迁移脚本路径
script_location = alembic

# 数据库连接串 — 不在此处硬编码，由 env.py 从环境变量读取
# sqlalchemy.url 留空，在 env.py 中动态设置
# sqlalchemy.url =

[loggers]
keys = root,sqlalchemy,alembic

[handlers]
keys = console

[formatters]
keys = generic

[logger_root]
level = WARN
handlers = console

[logger_sqlalchemy]
level = WARN
handlers =
qualname = sqlalchemy.engine

[logger_alembic]
level = INFO
handlers =
qualname = alembic

[handler_console]
class = StreamHandler
args = (sys.stderr,)
level = NOTSET
formatter = generic

[formatter_generic]
format = %(levelname)-5.5s [%(name)s] %(message)s
datefmt = %H:%M:%S
```

### 2.3 定制 alembic/env.py

这是核心配置文件，需要从应用配置中读取数据库连接串并导入所有模型：

```python
# alembic/env.py
import asyncio
from logging.config import fileConfig

from alembic import context
from sqlalchemy import pool
from sqlalchemy.ext.asyncio import async_engine_from_config

# 导入应用的 Base 和配置
from src.app.database import Base
from src.app.config import settings

# ⚠️ 必须导入所有模型，确保 Base.metadata 包含所有表定义
from src.app.models import *  # noqa: F401, F403

# Alembic Config 对象
config = context.config

# 日志配置
if config.config_file_name is not None:
    fileConfig(config.config_file_name)

# 动态设置数据库连接串（从环境变量读取，不硬编码）
config.set_main_option("sqlalchemy.url", settings.database_url)

# 目标 metadata
target_metadata = Base.metadata


def run_migrations_offline() -> None:
    """离线模式：生成 SQL 脚本，不实际连接数据库。"""
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )
    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection):
    """在同步连接上执行迁移。"""
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        # 生产环境建议开启，确保迁移在事务中执行
        transaction_per_migration=True,
    )
    with context.begin_transaction():
        context.run_migrations()


async def run_async_migrations() -> None:
    """异步模式：使用 async engine 执行迁移。"""
    connectable = async_engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)
    await connectable.dispose()


def run_migrations_online() -> None:
    """在线模式：连接数据库执行迁移。"""
    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
```

### 2.4 生成首次迁移

```bash
# 自动生成迁移脚本（对比 metadata 与数据库差异）
alembic revision --autogenerate -m "initial_schema_users_and_refresh_tokens"

# 检查生成的迁移文件，确认无误后执行
alembic upgrade head
```

生成的迁移文件示例（`alembic/versions/001_initial_schema.py`）：

```python
"""initial_schema_users_and_refresh_tokens

Revision ID: 001
Revises:
Create Date: 2026-06-09
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "001"
down_revision: Union[str, None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # users 表
    op.create_table(
        "users",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("username", sa.String(32), nullable=False),
        sa.Column("email", sa.String(255), nullable=False),
        sa.Column("password_hash", sa.String(128), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default="true", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_users_username", "users", ["username"], unique=True)
    op.create_index("ix_users_email", "users", ["email"], unique=True)

    # refresh_tokens 表
    op.create_table(
        "refresh_tokens",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("token_hash", sa.String(128), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("revoked", sa.Boolean(), server_default="false", nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
    )
    op.create_index("ix_refresh_tokens_token_hash", "refresh_tokens", ["token_hash"])


def downgrade() -> None:
    op.drop_table("refresh_tokens")
    op.drop_table("users")
```

### 2.5 常用迁移命令

```bash
# 查看当前版本
alembic current

# 查看迁移历史
alembic history

# 升级到最新版本
alembic upgrade head

# 升级到指定版本
alembic upgrade 001

# 回退一个版本
alembic downgrade -1

# 回退到初始状态（危险操作）
alembic downgrade base

# 生成新迁移（模型变更后）
alembic revision --autogenerate -m "add_email_verified_column"
```

### 2.6 生产环境注意事项

- `main.py` 中的 `lifespan` 函数应移除 `Base.metadata.create_all`，完全由 Alembic 管理表结构
- CI/CD 流水线中应在应用启动前执行 `alembic upgrade head`
- 建议迁移操作在独立的 init container 或 entrypoint 脚本中执行，而非应用进程内

---

## 3. 环境配置

### 3.1 .env 文件示例

```env
# .env — 开发环境（不提交 Git）

# ── 数据库 ──
DATABASE_URL=postgresql+asyncpg://dev_user:dev_pass@localhost:5432/auth_dev

# ── JWT ──
JWT_SECRET_KEY=dev-only-secret-key-do-not-use-in-production-32chars!
JWT_ALGORITHM=HS256

# ── Token 有效期 ──
ACCESS_TOKEN_EXPIRE_MINUTES=15
REFRESH_TOKEN_EXPIRE_DAYS=7

# ── 应用 ──
APP_ENV=development
LOG_LEVEL=DEBUG
CORS_ORIGINS=["http://localhost:3000","http://localhost:5173"]

# ── Rate Limiting ──
RATE_LIMIT_PER_MINUTE=60
```

### 3.2 .env.example（提交 Git，作为模板）

```env
# .env.example — 环境变量模板，开发者复制为 .env 后填入实际值

DATABASE_URL=postgresql+asyncpg://user:password@localhost:5432/auth_db
JWT_SECRET_KEY=<生成方法: python -c "import secrets; print(secrets.token_urlsafe(32))">
JWT_ALGORITHM=HS256
ACCESS_TOKEN_EXPIRE_MINUTES=15
REFRESH_TOKEN_EXPIRE_DAYS=7
APP_ENV=development
LOG_LEVEL=INFO
CORS_ORIGINS=["http://localhost:3000"]
RATE_LIMIT_PER_MINUTE=30
```

### 3.3 多环境配置策略

采用**单文件 + 环境变量覆盖**策略，不维护多个 `.env` 文件：

```
配置优先级（从高到低）：
1. 环境变量（由部署平台注入，如 Docker --env-file 或 K8s ConfigMap）
2. .env 文件（本地开发用）
3. Settings 类中的默认值
```

更新 `config.py` 以支持多环境：

```python
# src/app/config.py
from pydantic_settings import BaseSettings
from pydantic import Field


class Settings(BaseSettings):
    """应用配置。优先级：环境变量 > .env 文件 > 默认值。"""

    # ── 环境标识 ──
    app_env: str = Field(default="development", description="运行环境：development / staging / production")

    # ── 数据库 ──
    database_url: str = "postgresql+asyncpg://user:pass@localhost:5432/auth_db"

    # ── JWT ⚠️ 生产环境必须通过环境变量注入高强度密钥 ──
    jwt_secret_key: str = "CHANGE_ME_IN_PRODUCTION"
    jwt_algorithm: str = "HS256"

    # ── Token 有效期 ──
    access_token_expire_minutes: int = 15
    refresh_token_expire_days: int = 7

    # ── 日志 ──
    log_level: str = "INFO"

    # ── CORS ──
    cors_origins: list[str] = ["http://localhost:3000"]

    # ── Rate Limiting ──
    rate_limit_per_minute: int = 30

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"

    model_config = {
        "env_file": ".env",
        "env_file_encoding": "utf-8",
        "case_sensitive": False,
    }


settings = Settings()
```

### 3.4 各环境差异对照

| 配置项 | development | staging | production |
|--------|-------------|---------|------------|
| `DATABASE_URL` | localhost PG | 远程 staging PG | 远程 production PG（主从） |
| `JWT_SECRET_KEY` | 本地开发密钥 | staging 专用密钥 | 生产高强度密钥（≥256 bit） |
| `JWT_ALGORITHM` | HS256 | HS256 | **建议 RS256**（非对称签名） |
| `LOG_LEVEL` | DEBUG | INFO | WARNING |
| `CORS_ORIGINS` | `["localhost:*"]` | staging 域名 | 生产域名（严格限制） |
| `RATE_LIMIT_PER_MINUTE` | 60 | 30 | 20 |
| `auto create_all` | 可保留 | **必须移除** | **必须移除** |

### 3.5 生产环境安全清单

- `JWT_SECRET_KEY` 通过密钥管理服务（如 AWS Secrets Manager、Vault）注入，不写入 `.env`
- 使用 RS256 算法时，配置公私钥路径而非对称密钥
- 数据库连接使用连接池（SQLAlchemy 默认 NullPool for async，建议生产换 `AsyncAdaptedQueuePool`）
- 所有敏感配置通过部署平台的环境变量注入，`.env` 文件仅用于本地开发

---

## 4. 测试策略

### 4.1 测试目录结构

```
tests/
├── __init__.py
├── conftest.py                    # 全局 fixtures
├── unit/                          # 单元测试：测试单个函数/类，不依赖外部服务
│   ├── __init__.py
│   ├── test_auth_service.py       # 密码哈希、JWT 签发/验证
│   └── test_schemas.py            # Pydantic 模型校验逻辑
└── integration/                   # 集成测试：API 端到端，使用 SQLite 内存数据库
    ├── __init__.py
    └── test_auth_api.py           # /register, /login, /refresh 完整流程
```

### 4.2 依赖安装

```bash
# requirements/test.txt（追加到 base.txt 之上）
pytest>=8.0.0
pytest-asyncio>=0.24.0
httpx>=0.27.0                      # FastAPI TestClient 的异步替代
aiosqlite>=0.20.0                  # SQLite 异步驱动
```

### 4.3 pytest 配置

在 `pyproject.toml` 中配置 pytest：

```toml
[tool.pytest.ini_options]
testpaths = ["tests"]
asyncio_mode = "auto"               # 自动识别 async 测试函数
filterwarnings = [
    "ignore::DeprecationWarning",
]
# 标记自定义标记
markers = [
    "unit: 单元测试",
    "integration: 集成测试",
]
```

### 4.4 全局 fixtures（conftest.py）

```python
# tests/conftest.py
"""全局测试 fixtures。

使用 SQLite 内存数据库替代 PostgreSQL，避免外部依赖。
⚠️ 已知限制：SQLite 不支持 PostgreSQL 专有功能（如 JSONB、部分索引），
   当前模型不涉及这些特性，故可安全使用。
"""

import asyncio
from typing import AsyncGenerator

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from src.app.database import Base, get_db
from src.app.main import app


# ── 事件循环 ──

@pytest.fixture(scope="session")
def event_loop():
    """创建 session 级别的事件循环，所有测试共享同一个循环。"""
    loop = asyncio.new_event_loop()
    yield loop
    loop.close()


# ── 数据库 ──

# SQLite 异步内存数据库 URL
TEST_DATABASE_URL = "sqlite+aiosqlite:///:memory:"

engine = create_async_engine(TEST_DATABASE_URL, echo=False)
TestSessionLocal = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)


@pytest_asyncio.fixture(scope="session")
async def setup_db():
    """session 级别：创建所有表一次。"""
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await engine.dispose()


@pytest_asyncio.fixture
async def db_session(setup_db) -> AsyncGenerator[AsyncSession, None]:
    """每个测试一个事务，测试后自动回滚，保证测试隔离。"""
    async with TestSessionLocal() as session:
        yield session
        await session.rollback()


# ── HTTP Client ──

@pytest_asyncio.fixture
async def client(db_session: AsyncSession) -> AsyncGenerator[AsyncClient, None]:
    """异步 HTTP 客户端，注入测试数据库会话。"""

    async def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as ac:
        yield ac

    app.dependency_overrides.clear()


# ── 测试数据 ──

@pytest.fixture
def sample_user_data() -> dict:
    """标准注册请求数据。"""
    return {
        "username": "testuser",
        "email": "test@example.com",
        "password": "TestPass123",
    }


@pytest.fixture
def sample_user_data_2() -> dict:
    """第二个用户数据，用于冲突测试。"""
    return {
        "username": "anotheruser",
        "email": "another@example.com",
        "password": "AnotherPass456",
    }
```

### 4.5 单元测试示例

```python
# tests/unit/test_schemas.py
"""Pydantic schema 校验逻辑的单元测试。"""

import pytest
from pydantic import ValidationError

from src.app.schemas.auth import RegisterRequest


class TestRegisterRequest:
    """注册请求参数校验。"""

    def test_valid_input(self):
        """合法输入应通过校验。"""
        req = RegisterRequest(
            username="john_doe",
            email="john@example.com",
            password="StrongP@ss1",
        )
        assert req.username == "john_doe"

    def test_username_too_short(self):
        """用户名少于 3 字符应失败。"""
        with pytest.raises(ValidationError) as exc_info:
            RegisterRequest(username="ab", email="a@b.com", password="Pass1234")
        assert "3-32" in str(exc_info.value)

    def test_username_invalid_chars(self):
        """用户名含特殊字符应失败。"""
        with pytest.raises(ValidationError):
            RegisterRequest(username="user@name", email="a@b.com", password="Pass1234")

    def test_password_no_digit(self):
        """密码不含数字应失败。"""
        with pytest.raises(ValidationError) as exc_info:
            RegisterRequest(username="validuser", email="a@b.com", password="NoDigitHere")
        assert "digit" in str(exc_info.value).lower()

    def test_password_no_letter(self):
        """密码不含字母应失败。"""
        with pytest.raises(ValidationError):
            RegisterRequest(username="validuser", email="a@b.com", password="12345678")

    def test_password_too_short(self):
        """密码少于 8 字符应失败。"""
        with pytest.raises(ValidationError):
            RegisterRequest(username="validuser", email="a@b.com", password="Ab1")

    def test_invalid_email(self):
        """非法邮箱格式应失败。"""
        with pytest.raises(ValidationError):
            RegisterRequest(username="validuser", email="not-an-email", password="Pass1234")
```

```python
# tests/unit/test_auth_service.py
"""services/auth.py 核心认证逻辑的单元测试。"""

import uuid

import pytest

from src.app.services.auth import (
    create_access_token,
    hash_password,
    verify_password,
    generate_refresh_token,
    _hash_token,
)


class TestPasswordOps:
    """密码哈希与验证。"""

    def test_hash_and_verify(self):
        """相同密码的哈希和验证应匹配。"""
        password = "MySecureP@ss123"
        hashed = hash_password(password)
        assert hashed != password  # 哈希值不等于明文
        assert verify_password(password, hashed)

    def test_wrong_password_fails(self):
        """错误密码验证应返回 False。"""
        hashed = hash_password("correct_password")
        assert not verify_password("wrong_password", hashed)

    def test_different_hashes(self):
        """同一密码两次哈希结果不同（bcrypt salt）。"""
        password = "same_password1"
        h1 = hash_password(password)
        h2 = hash_password(password)
        assert h1 != h2
        # 但都能验证通过
        assert verify_password(password, h1)
        assert verify_password(password, h2)


class TestJWT:
    """JWT Access Token 签发与验证。"""

    def test_create_access_token(self):
        """签发的 Token 应能解码并包含正确的 sub。"""
        import jwt
        from src.app.config import settings

        user_id = uuid.uuid4()
        token = create_access_token(user_id)

        payload = jwt.decode(token, settings.jwt_secret_key, algorithms=[settings.jwt_algorithm])
        assert payload["sub"] == str(user_id)
        assert payload["type"] == "access"

    def test_token_contains_expiry(self):
        """Token 应包含 exp 字段。"""
        import jwt
        from src.app.config import settings

        token = create_access_token(uuid.uuid4())
        payload = jwt.decode(token, settings.jwt_secret_key, algorithms=[settings.jwt_algorithm])
        assert "exp" in payload


class TestRefreshToken:
    """Refresh Token 生成与哈希。"""

    def test_generate_is_unique(self):
        """每次生成的 Token 应不同。"""
        t1 = generate_refresh_token()
        t2 = generate_refresh_token()
        assert t1 != t2

    def test_hash_is_deterministic(self):
        """同一 Token 的哈希应相同（SHA-256 是确定性的）。"""
        token = generate_refresh_token()
        assert _hash_token(token) == _hash_token(token)

    def test_different_tokens_different_hashes(self):
        """不同 Token 的哈希应不同。"""
        t1 = generate_refresh_token()
        t2 = generate_refresh_token()
        assert _hash_token(t1) != _hash_token(t2)
```

### 4.6 集成测试示例

```python
# tests/integration/test_auth_api.py
"""认证 API 端到端集成测试。

覆盖场景：
- 注册成功 / 注册重复
- 登录成功 / 登录失败
- Token 刷新成功 / Token 刷新失败
"""

import pytest
from httpx import AsyncClient


REGISTER_URL = "/api/v1/auth/register"
LOGIN_URL = "/api/v1/auth/login"
REFRESH_URL = "/api/v1/auth/refresh"


# ── 注册测试 ──────────────────────────────────────────────


class TestRegister:
    @pytest.mark.integration
    async def test_register_success(self, client: AsyncClient, sample_user_data: dict):
        """注册成功应返回 201 和用户信息。"""
        resp = await client.post(REGISTER_URL, json=sample_user_data)

        assert resp.status_code == 201
        body = resp.json()
        assert body["code"] == 0
        assert body["message"] == "Registration successful"
        assert body["data"]["username"] == sample_user_data["username"]
        assert body["data"]["email"] == sample_user_data["email"]
        assert "id" in body["data"]
        # 密码不应出现在响应中
        assert "password" not in body["data"]
        assert "password_hash" not in body["data"]

    @pytest.mark.integration
    async def test_register_duplicate_username(
        self, client: AsyncClient, sample_user_data: dict
    ):
        """用户名重复应返回 409。"""
        # 先注册一次
        await client.post(REGISTER_URL, json=sample_user_data)

        # 用相同用户名、不同邮箱再次注册
        duplicate = {**sample_user_data, "email": "different@example.com"}
        resp = await client.post(REGISTER_URL, json=duplicate)

        assert resp.status_code == 409
        body = resp.json()
        assert body["code"] == 40901

    @pytest.mark.integration
    async def test_register_duplicate_email(
        self, client: AsyncClient, sample_user_data: dict
    ):
        """邮箱重复应返回 409。"""
        await client.post(REGISTER_URL, json=sample_user_data)

        duplicate = {**sample_user_data, "username": "different_name"}
        resp = await client.post(REGISTER_URL, json=duplicate)

        assert resp.status_code == 409

    @pytest.mark.integration
    async def test_register_invalid_password(
        self, client: AsyncClient, sample_user_data: dict
    ):
        """密码不符合要求应返回 422。"""
        sample_user_data["password"] = "weak"
        resp = await client.post(REGISTER_URL, json=sample_user_data)

        assert resp.status_code == 422
        body = resp.json()
        assert body["code"] == 42201


# ── 登录测试 ──────────────────────────────────────────────


class TestLogin:
    @pytest.fixture(autouse=True)
    async def _register_user(self, client: AsyncClient, sample_user_data: dict):
        """每个测试前自动注册一个用户。"""
        await client.post(REGISTER_URL, json=sample_user_data)
        self.credentials = {
            "login": sample_user_data["username"],
            "password": sample_user_data["password"],
        }

    @pytest.mark.integration
    async def test_login_success(self, client: AsyncClient):
        """正确的凭证应返回 Token 对。"""
        resp = await client.post(LOGIN_URL, json=self.credentials)

        assert resp.status_code == 200
        body = resp.json()
        assert body["code"] == 0
        assert "user" in body["data"]
        assert "tokens" in body["data"]

        tokens = body["data"]["tokens"]
        assert tokens["token_type"] == "Bearer"
        assert len(tokens["access_token"]) > 0
        assert len(tokens["refresh_token"]) > 0
        assert tokens["access_expires_in"] == 900  # 15 min
        assert tokens["refresh_expires_in"] == 604800  # 7 days

    @pytest.mark.integration
    async def test_login_with_email(self, client: AsyncClient, sample_user_data: dict):
        """使用邮箱登录也应成功。"""
        resp = await client.post(
            LOGIN_URL,
            json={"login": sample_user_data["email"], "password": sample_user_data["password"]},
        )
        assert resp.status_code == 200

    @pytest.mark.integration
    async def test_login_wrong_password(self, client: AsyncClient):
        """错误密码应返回 401，且不暴露具体原因。"""
        self.credentials["password"] = "WrongPassword1"
        resp = await client.post(LOGIN_URL, json=self.credentials)

        assert resp.status_code == 401
        body = resp.json()
        assert body["code"] == 40101
        # 确保不区分"用户不存在"和"密码错误"
        assert body["message"] == "Invalid credentials"

    @pytest.mark.integration
    async def test_login_nonexistent_user(self, client: AsyncClient):
        """不存在的用户应返回相同的 401 错误（防枚举）。"""
        resp = await client.post(
            LOGIN_URL, json={"login": "ghost", "password": "Whatever123"}
        )

        assert resp.status_code == 401
        body = resp.json()
        assert body["message"] == "Invalid credentials"


# ── Token 刷新测试 ────────────────────────────────────────


class TestRefresh:
    @pytest.fixture(autouse=True)
    async def _login_user(self, client: AsyncClient, sample_user_data: dict):
        """注册 + 登录，获取有效的 refresh token。"""
        await client.post(REGISTER_URL, json=sample_user_data)
        resp = await client.post(
            LOGIN_URL,
            json={
                "login": sample_user_data["username"],
                "password": sample_user_data["password"],
            },
        )
        self.tokens = resp.json()["data"]["tokens"]

    @pytest.mark.integration
    async def test_refresh_success(self, client: AsyncClient):
        """有效的 refresh token 应返回新的 Token 对。"""
        resp = await client.post(
            REFRESH_URL, json={"refresh_token": self.tokens["refresh_token"]}
        )

        assert resp.status_code == 200
        body = resp.json()
        assert body["code"] == 0

        new_tokens = body["data"]
        # 新 Token 应与旧 Token 不同（Token 轮转）
        assert new_tokens["access_token"] != self.tokens["access_token"]
        assert new_tokens["refresh_token"] != self.tokens["refresh_token"]

    @pytest.mark.integration
    async def test_refresh_with_invalid_token(self, client: AsyncClient):
        """无效的 refresh token 应返回 401。"""
        resp = await client.post(
            REFRESH_URL, json={"refresh_token": "invalid-token-string"}
        )

        assert resp.status_code == 401
        body = resp.json()
        assert body["code"] == 40102

    @pytest.mark.integration
    async def test_refresh_token_rotation_invalidation(self, client: AsyncClient):
        """旧的 refresh token 在被轮转后应失效。"""
        # 第一次刷新：成功，获得新 Token
        resp1 = await client.post(
            REFRESH_URL, json={"refresh_token": self.tokens["refresh_token"]}
        )
        assert resp1.status_code == 200

        # 用旧 Token 再次刷新：应失败（已 revoked）
        resp2 = await client.post(
            REFRESH_URL, json={"refresh_token": self.tokens["refresh_token"]}
        )
        assert resp2.status_code == 401

    @pytest.mark.integration
    async def test_refresh_reuse_detection(self, client: AsyncClient):
        """重用检测：已轮转的 Token 再次使用应触发全量撤销。

        流程：
        1. 用 token_A 刷新 → 得到 token_B（token_A 被 revoked）
        2. 用 token_B 刷新 → 得到 token_C（token_B 被 revoked）
        3. 用 token_A 再次刷新 → 触发重用检测，撤销该用户所有 Token
        4. 用 token_C 刷新 → 也应失败（被步骤 3 全量撤销）
        """
        token_a = self.tokens["refresh_token"]

        # Step 1: A → B
        resp_b = await client.post(REFRESH_URL, json={"refresh_token": token_a})
        token_b = resp_b.json()["data"]["refresh_token"]

        # Step 2: B → C
        resp_c = await client.post(REFRESH_URL, json={"refresh_token": token_b})
        token_c = resp_c.json()["data"]["refresh_token"]

        # Step 3: 重用 token_A（已被 revoked），触发全量撤销
        resp_reuse = await client.post(REFRESH_URL, json={"refresh_token": token_a})
        assert resp_reuse.status_code == 401

        # Step 4: token_C 也应被撤销
        resp_after_revoke = await client.post(REFRESH_URL, json={"refresh_token": token_c})
        assert resp_after_revoke.status_code == 401
```

### 4.7 运行测试

```bash
# 运行所有测试
pytest

# 仅运行单元测试
pytest -m unit

# 仅运行集成测试
pytest -m integration

# 显示详细输出
pytest -v -s

# 指定文件运行
pytest tests/integration/test_auth_api.py

# 指定测试函数运行
pytest tests/integration/test_auth_api.py::TestLogin::test_login_success

# 生成覆盖率报告（需安装 pytest-cov）
pytest --cov=src/app --cov-report=html --cov-report=term-missing
```

### 4.8 SQLite 测试的已知限制与应对

| 限制 | 影响 | 应对方案 |
|------|------|----------|
| SQLite 无原生 UUID 类型 | UUID 存储为 CHAR(32) | 使用 `sqlalchemy.types.Uuid`，自动处理转换 |
| SQLite 不支持 `server_default` | `func.now()` 在 SQLite 上不生效 | SQLAlchemy 在 SQLite 上会将 `server_default` 转为 `DEFAULT`，基本兼容 |
| SQLite 无 `ON DELETE CASCADE` 默认启用 | 外键级联删除不生效 | 在 conftest.py 中连接时启用：`PRAGMA foreign_keys=ON`（见下方补充） |
| 无 PostgreSQL 专有类型（JSONB 等） | 未来使用 JSONB 的模型无法在 SQLite 上测试 | 当前模型不涉及，未来如有需要可引入 `pytest-postgresql` |

在 conftest.py 中启用 SQLite 外键支持：

```python
# 在 engine 创建后添加 event listener
from sqlalchemy import event

@event.listens_for(engine.sync_engine, "connect")
def set_sqlite_pragma(dbapi_conn, connection_record):
    cursor = dbapi_conn.cursor()
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.close()
```

---

## 5. 日志与错误处理

### 5.1 技术选型：structlog

选择 `structlog` 而非标准 `logging` 的理由：

- **结构化输出**：日志是 JSON 格式，可直接被 ELK/Loki 等日志平台解析
- **上下文绑定**：可在请求入口绑定 `request_id`，贯穿整个请求链路
- **性能**：支持异步处理，不阻塞请求
- **渐进式**：可以与标准 `logging` 共存，逐步迁移

**依赖：**

```
# requirements/base.txt 追加
structlog>=24.1.0
```

### 5.2 日志配置

```python
# src/app/core/logging.py
import logging
import sys

import structlog

from src.app.config import settings


def setup_logging() -> None:
    """初始化 structlog 日志系统。

    - 开发环境：彩色控制台输出，便于调试
    - 生产环境：JSON 输出，便于日志采集
    """

    shared_processors: list = [
        structlog.contextvars.merge_contextvars,  # 合并上下文变量
        structlog.stdlib.add_log_level,
        structlog.stdlib.add_logger_name,
        structlog.processors.TimeStamper(fmt="iso"),
        structlog.processors.StackInfoRenderer(),
    ]

    if settings.is_production:
        # 生产环境：JSON 格式
        renderer = structlog.processors.JSONRenderer()
    else:
        # 开发环境：彩色控制台
        renderer = structlog.dev.ConsoleRenderer()

    structlog.configure(
        processors=[
            *shared_processors,
            structlog.stdlib.ProcessorFormatter.wrap_for_formatter,
        ],
        logger_factory=structlog.stdlib.LoggerFactory(),
        wrapper_class=structlog.stdlib.BoundLogger,
        cache_logger_on_first_use=True,
    )

    # 配置标准 logging 的输出格式
    formatter = structlog.stdlib.ProcessorFormatter(
        processors=[
            structlog.stdlib.ProcessorFormatter.remove_processors_meta,
            renderer,
        ],
    )

    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(formatter)

    root_logger = logging.getLogger()
    root_logger.handlers.clear()
    root_logger.addHandler(handler)
    root_logger.setLevel(getattr(logging, settings.log_level.upper(), logging.INFO))

    # 降低第三方库日志级别，避免噪声
    for noisy_logger in ("uvicorn.access", "sqlalchemy.engine", "httpx"):
        logging.getLogger(noisy_logger).setLevel(logging.WARNING)
```

### 5.3 请求日志中间件

```python
# src/app/middleware/request_logging.py
import time
import uuid

import structlog
from fastapi import Request, Response
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint

logger = structlog.get_logger(__name__)


class RequestLoggingMiddleware(BaseHTTPMiddleware):
    """记录每个 HTTP 请求的关键信息。

    日志字段：
    - request_id: 唯一请求标识（用于链路追踪）
    - method, path: 请求方法和路径
    - status_code: 响应状态码
    - duration_ms: 请求耗时（毫秒）
    - client_ip: 客户端 IP
    """

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        request_id = str(uuid.uuid4())[:8]  # 短 ID，够用且易读

        # 绑定上下文，后续所有日志自动携带 request_id
        structlog.contextvars.clear_contextvars()
        structlog.contextvars.bind_contextvars(request_id=request_id)

        start_time = time.perf_counter()

        # 在响应头中返回 request_id，方便调试
        response = await call_next(request)

        duration_ms = round((time.perf_counter() - start_time) * 1000, 2)

        # 根据状态码选择日志级别
        log_method = logger.warning if response.status_code >= 400 else logger.info

        log_method(
            "request_completed",
            method=request.method,
            path=request.url.path,
            status_code=response.status_code,
            duration_ms=duration_ms,
            client_ip=request.client.host if request.client else "unknown",
        )

        response.headers["X-Request-ID"] = request_id
        return response
```

### 5.4 在 main.py 中集成

```python
# src/app/main.py（关键部分）
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from src.app.core.logging import setup_logging
from src.app.middleware.request_logging import RequestLoggingMiddleware
from src.app.core.security import setup_cors  # 见第 6 节
from src.app.database import Base, engine
from src.app.api.v1.router import api_v1_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    setup_logging()
    # ⚠️ 生产环境移除 create_all，完全依赖 Alembic
    # async with engine.begin() as conn:
    #     await conn.run_sync(Base.metadata.create_all)
    yield
    await engine.dispose()


app = FastAPI(
    title="Auth Service",
    version="1.0.0",
    lifespan=lifespan,
    docs_url="/docs" if not settings.is_production else None,  # 生产环境关闭 Swagger
)

# 中间件注册顺序：后注册的先执行（洋葱模型）
setup_cors(app)
app.add_middleware(RequestLoggingMiddleware)

# 路由注册
app.include_router(api_v1_router)

# ... exception handlers 同前
```

### 5.5 错误处理策略

现有的 `exceptions.py` 和 `main.py` 中的异常处理器已覆盖核心场景。补充建议：

```python
# src/app/core/exceptions.py — 在现有基础上扩展

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
import structlog

logger = structlog.get_logger(__name__)


# 保留现有的工厂函数（conflict, unauthorized, validation_error）
# ...（与现有代码相同）


async def global_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """全局兜底异常处理器。

    - 记录完整错误日志（含 request_id、堆栈）
    - 向客户端返回通用错误信息，不泄露内部细节
    """
    logger.exception(
        "unhandled_exception",
        method=request.method,
        path=request.url.path,
        error_type=type(exc).__name__,
    )
    return JSONResponse(
        status_code=500,
        content={
            "code": 50001,
            "message": "Internal server error",
            "data": None,
        },
    )


async def http_exception_handler(request: Request, exc: HTTPException) -> JSONResponse:
    """处理 HTTPException（包括我们主动抛出的业务异常）。

    4xx 记 WARNING，5xx 记 ERROR。
    """
    log_method = logger.warning if exc.status_code < 500 else logger.error
    log_method(
        "http_exception",
        method=request.method,
        path=request.url.path,
        status_code=exc.status_code,
        detail=exc.detail,
    )

    # 如果 detail 已是统一格式（dict），直接使用
    if isinstance(exc.detail, dict) and "code" in exc.detail:
        return JSONResponse(status_code=exc.status_code, content=exc.detail)

    # 否则包装为统一格式
    return JSONResponse(
        status_code=exc.status_code,
        content={
            "code": exc.status_code * 100,
            "message": str(exc.detail),
            "data": None,
        },
    )
```

---

## 6. 安全规范

### 6.1 CORS 配置

```python
# src/app/core/security.py
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from src.app.config import settings


def setup_cors(app: FastAPI) -> None:
    """配置 CORS 策略。

    - 开发环境：允许前端开发服务器（localhost:3000/5173）
    - 生产环境：仅允许指定域名，不使用通配符
    """
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,  # 从配置读取，不使用 ["*"]
        allow_credentials=True,               # 允许携带 Cookie
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=[
            "Authorization",
            "Content-Type",
            "X-Request-ID",
        ],
        expose_headers=["X-Request-ID"],      # 前端可读取 request_id
        max_age=600,                          # 预检请求缓存 10 分钟
    )
```

**安全要点：**

- **永远不在生产环境使用 `allow_origins=["*"]`**，尤其是 `allow_credentials=True` 时（浏览器会直接拒绝）
- `allow_origins` 的值从 `settings.cors_origins` 读取，通过环境变量按环境配置
- `allow_headers` 只列出实际需要的头部，不使用通配

### 6.2 Rate Limiting

推荐使用 `slowapi`（基于 `limits` 库，支持 async）：

**依赖：**

```
# requirements/base.txt 追加
slowapi>=0.1.9
```

**配置：**

```python
# src/app/core/security.py — 追加
from slowapi import Limiter
from slowapi.util import get_remote_address
from slowapi.errors import RateLimitExceeded
from fastapi import Request
from fastapi.responses import JSONResponse

from src.app.config import settings

limiter = Limiter(
    key_func=get_remote_address,
    default_limits=[f"{settings.rate_limit_per_minute}/minute"],
)


async def rate_limit_exceeded_handler(request: Request, exc: RateLimitExceeded) -> JSONResponse:
    """Rate Limit 超限时的统一响应。"""
    return JSONResponse(
        status_code=429,
        content={
            "code": 42901,
            "message": "Too many requests. Please try again later.",
            "data": None,
        },
    )
```

**对敏感接口配置更严格的限制：**

```python
# src/app/api/v1/auth.py — 在路由函数上添加装饰器
from slowapi import Limiter
from src.app.core.security import limiter

@router.post("/login")
@limiter.limit("5/minute")  # 登录接口：每分钟最多 5 次
async def login(request: Request, ...):
    ...

@router.post("/refresh")
@limiter.limit("10/minute")  # 刷新接口：每分钟最多 10 次
async def refresh_token(request: Request, ...):
    ...

@router.post("/register")
@limiter.limit("3/minute")  # 注册接口：每分钟最多 3 次（防批量注册）
async def register(request: Request, ...):
    ...
```

> Tradeoff：`slowapi` 默认使用内存存储（进程内），多实例部署时 rate limit 不共享。生产环境如需跨实例共享，应配置 Redis 作为后端：`Limiter(storage_uri="redis://localhost:6379")`。这会增加 Redis 依赖，但换来准确的分布式限流。

### 6.3 输入消毒

当前认证模块的输入消毒已由 Pydantic 的 `field_validator` 覆盖（见 `schemas.py`）。补充建议：

```python
# src/app/core/security.py — 追加
import html
import re


def sanitize_string(value: str, max_length: int = 255) -> str:
    """通用字符串消毒。

    - 去除首尾空白
    - HTML 转义（防 XSS）
    - 截断超长输入
    """
    value = value.strip()
    value = html.escape(value)
    return value[:max_length]


def is_safe_username(username: str) -> bool:
    """检查用户名是否安全（无 SQL 注入风险字符）。"""
    # 当前 schemas.py 已限制为字母数字下划线，此处作为防御纵深
    return bool(re.match(r"^[a-zA-Z0-9_]+$", username))
```

**SQL 注入防护**：当前使用 SQLAlchemy ORM，所有查询均通过参数化查询，天然免疫 SQL 注入。**禁止在业务代码中使用 `text()` 执行原始 SQL 字符串拼接**。如必须使用原始 SQL，务必使用绑定参数：

```python
# 安全 ✅
result = await db.execute(text("SELECT * FROM users WHERE id = :user_id"), {"user_id": uid})

# 危险 ❌
result = await db.execute(text(f"SELECT * FROM users WHERE id = '{uid}'"))
```

### 6.4 HTTPS 强制

HTTPS 应在反向代理层（Nginx/Caddy）配置，而非应用层。原因：

- 反向代理处理 TLS 终结更高效
- 应用服务器（uvicorn）不直接暴露到公网
- 便于统一管理证书（Let's Encrypt 自动续期）

在应用层的配合措施：

```python
# src/app/core/security.py — 追加
from starlette.middleware.trustedhost import TrustedHostMiddleware


def setup_security(app: FastAPI) -> None:
    """配置应用层安全措施。"""

    # 生产环境启用 TrustedHost，防止 Host 头攻击
    if settings.is_production:
        app.add_middleware(
            TrustedHostMiddleware,
            allowed_hosts=["api.yourdomain.com"],  # 替换为实际域名
        )

    # 设置安全响应头
    @app.middleware("http")
    async def add_security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["X-XSS-Protection"] = "0"  # 现代浏览器已废弃此头，设为 0
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        return response
```

### 6.5 安全检查清单

| 项目 | 状态 | 说明 |
|------|------|------|
| 密码 bcrypt 哈希存储 | 已实现 | cost factor 默认 12 |
| JWT 密钥环境变量注入 | 已实现 | 生产环境需替换为高强度密钥 |
| Token 轮转 + 重用检测 | 已实现 | auth.py 中的 validate_refresh_token |
| 防用户名枚举 | 已实现 | 登录失败统一返回 401 |
| CORS 白名单 | 本文新增 | 按环境配置，不使用通配符 |
| Rate Limiting | 本文新增 | 敏感接口单独配置更严格限制 |
| HTTPS 强制 | 反向代理层 | 应用层添加 HSTS 响应头 |
| 安全响应头 | 本文新增 | X-Content-Type-Options, X-Frame-Options 等 |
| Swagger UI 保护 | 本文新增 | 生产环境关闭 /docs 端点 |
| SQL 注入防护 | ORM 天然防护 | 禁止原始 SQL 字符串拼接 |

---

## 7. API 扩展建议

以下接口建议按优先级分阶段实现。每个阶段完成后形成独立 PR，便于代码审查和 CI/CD 流水线验证。

### 7.1 Phase 2 — 账户安全增强

| 接口 | 方法 | 路径 | 说明 |
|------|------|------|------|
| 密码重置请求 | POST | `/api/v1/auth/password/reset-request` | 输入邮箱，发送重置链接（含一次性 Token） |
| 密码重置确认 | POST | `/api/v1/auth/password/reset-confirm` | 输入重置 Token + 新密码 |
| 邮箱验证 | GET | `/api/v1/auth/email/verify/{token}` | 注册后发送验证邮件，点击链接激活 |
| 修改密码 | POST | `/api/v1/auth/password/change` | 已登录用户修改密码（需验证旧密码） |

**需要新增的模型/字段：**

- `User` 表增加 `email_verified: bool`（默认 false）
- `PasswordResetToken` 表或复用 `refresh_tokens` 表（增加 `token_type` 字段）
- 邮件发送服务（建议使用后台任务，如 FastAPI BackgroundTasks 或 Celery）

### 7.2 Phase 3 — 用户资料 CRUD

| 接口 | 方法 | 路径 | 说明 |
|------|------|------|------|
| 获取当前用户 | GET | `/api/v1/users/me` | 返回当前登录用户的完整资料 |
| 更新用户资料 | PATCH | `/api/v1/users/me` | 更新昵称、头像等非敏感字段 |
| 修改用户名 | PUT | `/api/v1/users/me/username` | 敏感操作，需验证密码 |
| 注销账户 | DELETE | `/api/v1/users/me` | 软删除（设 `is_active=false`）或硬删除 |
| 登出所有设备 | POST | `/api/v1/auth/logout-all` | 撤销该用户所有 Refresh Token |

**需要新增：**

- `api/deps.py` 中的 `get_current_user` 依赖（从 JWT 中解析 user_id 并加载用户）
- `UserProfile` 模型（如需扩展头像、个人简介等字段）

### 7.3 Phase 4 — 管理能力

| 接口 | 方法 | 路径 | 说明 |
|------|------|------|------|
| 用户列表 | GET | `/api/v1/admin/users` | 分页查询，支持筛选 |
| 封禁/解封用户 | PATCH | `/api/v1/admin/users/{id}/status` | 设置 `is_active` |
| 重置用户密码 | POST | `/api/v1/admin/users/{id}/reset-password` | 管理员操作，发送重置邮件 |

**需要新增：**

- `User` 表增加 `role` 字段（admin / user）
- `api/deps.py` 中的 `require_admin` 依赖
- Admin 路由前缀 `/api/v1/admin`

### 7.4 Phase 5 — 第三方登录（可选）

| 接口 | 方法 | 路径 | 说明 |
|------|------|------|------|
| OAuth 登录 | GET | `/api/v1/auth/oauth/{provider}` | 跳转到第三方授权页面 |
| OAuth 回调 | GET | `/api/v1/auth/oauth/{provider}/callback` | 处理回调，创建或关联用户 |

支持 provider：Google、GitHub、微信等。

**需要新增：**

- `UserOAuth` 关联表（user_id, provider, provider_user_id）
- `authlib` 或 `httpx` 作为 OAuth 客户端
- 前端配合处理 OAuth 跳转和回调

---

## 8. 给 DevOps 专家的依赖说明

以下内容供 DevOps 专家设计 CI/CD 流水线时参考。

### 8.1 环境变量清单

| 变量名 | 必须 | 说明 | 示例值 |
|--------|------|------|--------|
| `DATABASE_URL` | 是 | PostgreSQL 异步连接串 | `postgresql+asyncpg://user:pass@host:5432/dbname` |
| `JWT_SECRET_KEY` | 是 | JWT 签名密钥，生产环境建议使用密钥管理服务注入 | 64 字符以上随机字符串 |
| `JWT_ALGORITHM` | 否 | JWT 签名算法，默认 HS256 | `HS256` |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | 否 | Access Token 有效期，默认 15 | `15` |
| `REFRESH_TOKEN_EXPIRE_DAYS` | 否 | Refresh Token 有效期，默认 7 | `7` |
| `APP_ENV` | 否 | 运行环境标识，影响日志格式和 Swagger 可见性 | `development` / `staging` / `production` |
| `LOG_LEVEL` | 否 | 日志级别，默认 INFO | `DEBUG` / `INFO` / `WARNING` |
| `CORS_ORIGINS` | 否 | CORS 允许的源列表，JSON 数组格式 | `["https://app.example.com"]` |
| `RATE_LIMIT_PER_MINUTE` | 否 | 全局限流，默认 30 | `30` |

### 8.2 外部服务依赖

| 服务 | 用途 | 必须 | 说明 |
|------|------|------|------|
| PostgreSQL | 主数据库 | 是 | 建议版本 15+，需要 `pgcrypto` 扩展（`gen_random_uuid()`） |
| Redis | Rate Limiting 分布式存储（可选） | 否 | 单实例部署可不使用；多实例部署时建议配置 |
| SMTP 服务器 | 邮件发送（Phase 2+） | 否 | 当前 Phase 1 不需要；后续密码重置、邮箱验证时需要 |

### 8.3 端口

| 端口 | 服务 | 说明 |
|------|------|------|
| 8000 | FastAPI (uvicorn) | 应用服务端口，由 `uvicorn src.app.main:app --host 0.0.0.0 --port 8000` 启动 |

### 8.4 CI/CD 流水线依赖

| 阶段 | 命令 | 说明 |
|------|------|------|
| 安装依赖 | `pip install -r requirements/base.txt -r requirements/test.txt` | 安装运行时和测试依赖 |
| 代码检查 | `ruff check src/ tests/` | 代码规范检查（建议添加到 base.txt） |
| 类型检查 | `mypy src/` | 静态类型检查（建议添加到 base.txt） |
| 运行测试 | `pytest --cov=src/app --cov-report=xml` | 运行测试并生成覆盖率报告 |
| 数据库迁移 | `alembic upgrade head` | 应用启动前执行，需 DATABASE_URL 环境变量 |
| 构建镜像 | `docker build -t auth-service .` | 需 Dockerfile（DevOps 专家负责） |

### 8.5 健康检查端点

建议在 `main.py` 中添加健康检查端点供 K8s / 负载均衡器使用：

```python
@app.get("/health", tags=["System"])
async def health_check():
    return {"status": "healthy", "service": "auth-service"}

@app.get("/health/ready", tags=["System"])
async def readiness_check():
    """检查数据库连接是否可用。"""
    try:
        async with engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
        return {"status": "ready", "database": "connected"}
    except Exception:
        return JSONResponse(
            status_code=503,
            content={"status": "not_ready", "database": "disconnected"},
        )
```

### 8.6 日志输出格式

- **开发环境**：彩色控制台输出，人类可读
- **生产环境**：JSON 格式，每行一条日志，字段包括 `timestamp`、`level`、`logger`、`event`、`request_id`、`method`、`path`、`status_code`、`duration_ms` 等

日志采集建议使用 stdout → Docker/K8s 日志驱动 → Loki/ELK。

### 8.7 启动命令

```bash
# 开发环境
uvicorn src.app.main:app --reload --host 0.0.0.0 --port 8000

# 生产环境（建议通过 Dockerfile ENTRYPOINT）
uvicorn src.app.main:app --host 0.0.0.0 --port 8000 --workers 4 --log-level info
```

> workers 数量建议：`CPU 核心数 * 2 + 1`（Gunicorn 官方建议），但 async 应用通常 `workers = CPU 核心数` 即可。
