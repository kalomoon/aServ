# Auth Service

基于 FastAPI + React 的用户认证服务，采用 JWT 双 Token 机制（Access Token + Refresh Token 轮转），提供完整的注册、登录、Token 刷新功能。

## 技术栈

**后端**：Python 3.12 / FastAPI / SQLAlchemy 2.0 (async) / PyJWT (HS256) / bcrypt + passlib / Alembic / structlog / slowapi

**前端**：React 19 / Tailwind CSS / Vite / Vitest + Testing Library

**基础设施**：Docker (多阶段构建) / Docker Compose / GitHub Actions (CI/CD)

**数据库**：PostgreSQL 16 (生产) / SQLite (开发 & 测试)

## 项目结构

```
SPEC/
├── auth_module/              # 后端 FastAPI 应用
│   ├── main.py               # 应用入口、中间件、异常处理、健康检查
│   ├── routes.py             # 认证路由 (register / login / refresh)
│   ├── auth.py               # JWT 签发 & 验证、密码哈希、Token 轮转
│   ├── models.py             # SQLAlchemy ORM 模型
│   ├── schemas.py            # Pydantic 请求/响应模型
│   ├── config.py             # 环境变量配置 (pydantic-settings)
│   ├── database.py           # 数据库引擎 & Session
│   ├── dependencies.py       # 共享依赖 (速率限制器)
│   ├── exceptions.py         # 业务异常定义
│   └── logging_config.py     # structlog 配置
├── tests/                    # 后端测试 (pytest)
│   ├── conftest.py           # 测试 fixtures
│   ├── test_health.py
│   ├── test_register.py
│   ├── test_login.py
│   ├── test_refresh.py
│   └── test_auth_middleware.py
├── alembic/                  # 数据库迁移
│   └── versions/
├── auth-ui.jsx               # 前端 React 单文件组件
├── auth-ui.test.jsx          # 前端测试 (vitest)
├── src/main.jsx              # Vite 入口
├── index.html                # HTML 入口
├── vite.config.mjs           # Vite 配置
├── Dockerfile                # 多阶段构建
├── docker-compose.yml        # 本地开发环境
├── requirements.txt          # Python 依赖
└── .github/workflows/        # CI/CD 流水线
    ├── ci.yml
    └── cd.yml
```

## 快速开始

### 环境要求

- Python 3.12+
- Node.js 18+
- Docker & Docker Compose（可选，容器化开发）

### 本地开发

**1. 后端**

```bash
# 创建虚拟环境并安装依赖
python3 -m venv venv
venv/bin/pip install -r requirements.txt

# 启动（SQLite 开发模式）
DATABASE_URL="sqlite+aiosqlite:///./auth_dev.db" \
AUTO_CREATE_TABLES=true \
JWT_SECRET_KEY="dev-secret-change-me" \
LOG_FORMAT=console \
CORS_ORIGINS='["http://localhost:5173"]' \
venv/bin/python -m uvicorn auth_module.main:app --port 8000 --reload
```

启动后访问：
- API：http://localhost:8000
- Swagger 文档：http://localhost:8000/docs
- ReDoc 文档：http://localhost:8000/redoc

**2. 前端**

```bash
npm install
node_modules/.bin/vite
```

启动后访问 http://localhost:5173 即可使用 GUI。

### Docker Compose

使用 PostgreSQL 的完整开发环境：

```bash
docker compose up -d
```

这会启动 FastAPI 应用（热重载）和 PostgreSQL 16，数据库自动建表。

## API 端点

| 方法 | 路径 | 说明 | 速率限制 |
|------|------|------|----------|
| POST | `/api/v1/auth/register` | 用户注册 | — |
| POST | `/api/v1/auth/login` | 登录（支持用户名/邮箱） | 5 次/分钟 |
| POST | `/api/v1/auth/refresh` | 刷新 Token | 10 次/分钟 |
| GET | `/health` | 存活探针 | — |
| GET | `/health/ready` | 就绪探针（检查数据库） | — |

所有响应统一为 `{code, message, data}` 信封格式。

### 请求示例

**注册**

```bash
curl -X POST http://localhost:8000/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"username":"demo","email":"demo@example.com","password":"Demo1234"}'
```

**登录**

```bash
curl -X POST http://localhost:8000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"login":"demo","password":"Demo1234"}'
```

**刷新 Token**

```bash
curl -X POST http://localhost:8000/api/v1/auth/refresh \
  -H "Content-Type: application/json" \
  -d '{"refresh_token":"<your_refresh_token>"}'
```

## 环境变量

| 变量名 | 说明 | 默认值 |
|--------|------|--------|
| `DATABASE_URL` | 数据库连接字符串 | `postgresql+asyncpg://...` |
| `JWT_SECRET_KEY` | JWT 签名密钥（**生产必须替换**） | `CHANGE_ME_IN_PRODUCTION` |
| `JWT_ALGORITHM` | JWT 算法 | `HS256` |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | Access Token 有效期（分钟） | `15` |
| `REFRESH_TOKEN_EXPIRE_DAYS` | Refresh Token 有效期（天） | `7` |
| `CORS_ORIGINS` | CORS 允许的来源（JSON 数组） | `["http://localhost:3000","http://localhost:5173"]` |
| `LOG_FORMAT` | 日志格式：`json` 或 `console` | `json` |
| `LOG_LEVEL` | 日志级别 | `INFO` |
| `AUTO_CREATE_TABLES` | 启动时自动建表（开发用） | `false` |

前端环境变量通过 `.env` 文件或构建工具设置：

| 变量名 | 说明 | 默认值 |
|--------|------|--------|
| `VITE_API_BASE_URL` | 后端 API 地址 | `http://localhost:8000` |

## 测试

```bash
# 后端测试 (30 用例)
cd /path/to/SPEC
venv/bin/pytest tests/ --asyncio-mode=auto -v

# 前端测试 (46 用例)
npx vitest run
```

后端测试使用 SQLite 内存数据库，无需额外服务。全部 76 项测试覆盖注册、登录、Token 刷新、Token 轮转重用检测、JWT 中间件、健康检查等场景。

## 数据库迁移

```bash
# 生成新迁移
alembic revision --autogenerate -m "description"

# 执行迁移
alembic upgrade head

# 回滚一步
alembic downgrade -1
```

## CI/CD

GitHub Actions 流水线配置在 `.github/workflows/`：

- **ci.yml**：lint → 后端测试 → 前端测试 → Docker 构建验证 → 安全扫描（pip-audit）
- **cd.yml**：构建镜像 → 部署开发环境 → 部署预发布环境（含冒烟测试） → 生产蓝绿部署（含回滚）

CD 采用 SSH + Docker Compose 方式部署，生产环境使用蓝绿部署策略。

## Docker 构建

```bash
# 构建镜像
docker build -t auth-service:latest .

# 运行
docker run -p 8000:8000 \
  -e DATABASE_URL="postgresql+asyncpg://user:pass@host:5432/auth_db" \
  -e JWT_SECRET_KEY="strong-random-key" \
  auth-service:latest
```

生产镜像采用多阶段构建，以非 root 用户运行，内置健康检查。

## License

ISC
