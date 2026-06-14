# CI/CD Pipeline 方案 — Auth Service

> 文档版本：1.0 | 编写角色：DevOps 专家 | 技术栈：Python 3.12 / FastAPI / PostgreSQL

---

## 目录

1. [总体架构](#1-总体架构)
2. [Docker 容器化](#2-docker-容器化)
3. [GitHub Actions CI 工作流](#3-github-actions-ci-工作流)
4. [CD 部署流水线](#4-cd-部署流水线)
5. [监控与告警](#5-监控与告警)
6. [环境管理](#6-环境管理)
7. [安全要点](#7-安全要点)
8. [操作手册](#8-操作手册)

---

## 1. 总体架构

```
┌─────────────┐     ┌──────────────┐     ┌───────────────────┐
│  Developer   │────>│  GitHub Repo  │────>│  GitHub Actions   │
│  (git push)  │     │  (PR / main)  │     │  (CI / CD)        │
└─────────────┘     └──────────────┘     └────────┬──────────┘
                                                   │
                                    ┌──────────────┼──────────────┐
                                    v              v              v
                              ┌──────────┐  ┌──────────┐  ┌──────────┐
                              │   Dev    │  │ Staging  │  │   Prod   │
                              │ (auto)   │  │ (auto)   │  │ (auto)   │
                              └──────────┘  └──────────┘  └──────────┘
```

**流水线阶段概览：**

| 阶段 | 触发条件 | 内容 | 耗时估算 |
|------|----------|------|----------|
| Lint | PR / push to main | ruff + black 检查 | ~30s |
| Type Check | lint 通过后 | mypy 静态分析 | ~45s |
| Test | type check 通过后 | pytest + coverage (SQLite) | ~60s |
| Build | push to main | Docker 多阶段构建 | ~90s |
| Deploy-Dev | build 成功后 | 自动部署到 dev 环境 | ~60s |
| Deploy-Staging | dev 部署成功后 | 自动部署到 staging | ~60s |
| Deploy-Prod | staging 部署成功后 | 自动部署到 production | ~120s |

**成本估算（GitHub Actions）：**

- 每次完整 CI（PR）：约 2.5 分钟 × 2 个 Python 版本 = ~5 分钟
- 每次完整 CD（push to main）：约 5 分钟（构建 + 三环境部署）
- GitHub 免费额度：2000 分钟/月（公开仓库无限制）
- 预估月消耗：按每日 3 次 PR + 1 次合并计算，约 750 分钟/月

---

## 2. Docker 容器化

### 2.1 多阶段 Dockerfile

**设计原则：**
- 最小化最终镜像体积（slim 基础镜像，仅包含运行时依赖）
- 安全性（非 root 用户运行，不打包敏感文件）
- 层缓存优化（依赖安装和代码复制分离）

**文件：** `Dockerfile`（已输出到项目目录）

**镜像结构说明：**

```
Stage 1: builder (python:3.12-slim)
├── 安装 gcc + libpq-dev（编译依赖）
├── pip install → /install（隔离安装产物）
└── 不进入最终镜像

Stage 2: production (python:3.12-slim)
├── 安装 libpq5 + curl（运行时依赖）
├── COPY --from=builder /install（Python 包）
├── COPY auth_module/（应用代码）
├── 创建 appuser (UID 1000, 非 root)
├── HEALTHCHECK 配置
└── CMD: uvicorn（2 workers）
```

**预估镜像体积：** ~150-200 MB（python:3.12-slim 约 120 MB + 依赖约 30-80 MB）

### 2.2 docker-compose.yml（本地开发环境）

**文件：** `docker-compose.yml`（已输出到项目目录）

**服务组成：**

| 服务 | 镜像/构建 | 端口 | 用途 |
|------|-----------|------|------|
| app | 本地构建 | 8000:8000 | FastAPI 应用（热重载） |
| postgres | postgres:16-alpine | 5432:5432 | 数据库（持久化卷） |
| redis (可选) | redis:7-alpine | 6379:6379 | 速率限制 / 缓存（预留） |

**启动命令：**

```bash
# 启动所有服务
docker compose up -d

# 查看实时日志
docker compose logs -f app

# 进入数据库
docker compose exec postgres psql -U auth_user -d auth_db

# 停止并清除数据（慎用）
docker compose down -v
```

### 2.3 .dockerignore

**文件：** `.dockerignore`（已输出到项目目录）

关键排除项：
- `.git/` — 版本历史不需要进入镜像
- `.env*` — 环境变量禁止打包（安全底线）
- `__pycache__/` — Python 缓存
- `*.md` — 文档文件
- `.github/` — CI 配置

---

## 3. GitHub Actions CI 工作流

### 3.1 流水线设计

**文件：** `.github/workflows/ci.yml`（已输出到项目目录）

```
PR 创建/更新
    │
    v
[Lint] ──> ruff check + ruff format --check + black --check
    │
    v
[Type Check] ──> mypy --ignore-missing-imports
    │
    v
[Test] ──> pytest (SQLite, matrix: Python 3.12 + 3.13)
    │
    v
[Coverage] ──> codecov（仅 Python 3.12 + push 事件）
```

### 3.2 缓存策略

| 缓存项 | Key 策略 | 预期效果 |
|--------|----------|----------|
| pip packages | `pip-{job}-{hash(requirements.txt)}` | 依赖未变时跳过下载，节省 ~20s |
| Docker layers (CD) | GitHub Actions cache (`type=gha`) | 未变更层跳过构建，节省 ~40s |

### 3.3 Matrix 策略

当前测试矩阵：

| Python 版本 | 用途 |
|-------------|------|
| 3.12 | 主版本（生成覆盖率报告） |
| 3.13 | 兼容性验证 |

后续可按需扩展（如添加 3.14 当正式发布时）。

### 3.4 测试环境配置

CI 中的测试使用 **SQLite** 替代 PostgreSQL，通过环境变量覆盖：

```yaml
env:
  DATABASE_URL: "sqlite+aiosqlite:///./test.db"
  JWT_SECRET_KEY: "test-secret-key-not-for-production"
```

**与后端测试策略的对齐：**
- 测试框架：pytest + pytest-asyncio
- 异步测试模式：`--asyncio-mode=auto`
- 覆盖率工具：pytest-cov（输出 XML 供 Codecov 使用）
- HTTP 客户端：httpx（FastAPI TestClient 底层依赖）

> **需要后端专家配合：** 在 `tests/` 目录下编写测试用例时，确保 conftest.py 中的 fixture 使用 `DATABASE_URL` 环境变量创建 SQLite 连接，而非硬编码 PostgreSQL 连接串。

---

## 4. CD 部署流水线

### 4.1 流水线设计

**文件：** `.github/workflows/cd.yml`（已输出到项目目录）

```
Push to main（或手动触发）
    │
    v
[Build & Push] ──> Docker build → GHCR (ghcr.io)
    │
    v
[Deploy Dev] ──> 自动部署 → 运行迁移 → 健康检查
    │
    v
[Deploy Staging] ──> 自动部署 → 运行迁移 → 冒烟测试
    │
    v
[Deploy Production] ──> 蓝绿部署 → 备份数据库 → 迁移 → 健康检查
```

### 4.2 环境分离

| 环境 | 触发方式 | 部署策略 | 数据库迁移 | 回滚方式 |
|------|----------|----------|------------|----------|
| dev | 自动（push to main） | 滚动更新 | 自动执行 | 重新部署 |
| staging | 自动（dev 通过后） | 滚动更新 | 自动执行 | 重新部署 |
| production | 自动（staging 通过后） | 蓝绿部署 | 备份后执行 | `rollback` job 或 `kubectl rollout undo` |

### 4.3 部署策略详解

**滚动更新（Dev / Staging）：**
- 适用场景：允许短暂不可用（< 30s）
- 实现方式：`docker compose pull && docker compose up -d` 或 `kubectl rollout restart`
- 优点：简单直接，无额外资源开销

**蓝绿部署（Production）：**
- 适用场景：零停机要求
- 实现流程：
  1. 部署新版本到 green 实例（不接收流量）
  2. 对 green 实例执行健康检查（`/health` + `/ready`）
  3. 切换负载均衡器流量 blue → green
  4. 保留 blue 实例 5 分钟（快速回滚窗口）
  5. 确认稳定后下线 blue
- 推荐工具：Argo Rollouts / Flagger（K8s 环境）
- **成本影响：** 部署期间短暂占用 2 倍资源（blue + green 同时运行）

### 4.4 数据库迁移在部署流程中的位置

```
部署新版本代码
    │
    v
运行 Alembic 迁移 (alembic upgrade head)
    │
    ├── 成功 → 重启应用（加载新代码）→ 健康检查
    │
    └── 失败 → 中止部署 → 回滚代码 → 数据库回滚 (alembic downgrade -1)
```

**生产环境迁移额外步骤：**
1. 迁移前：`pg_dump` 备份当前数据库
2. 执行迁移：`alembic upgrade head`
3. 验证迁移：`alembic current` 确认版本号
4. 如失败：从备份恢复 或 `alembic downgrade -1`

> **需要后端专家配合：** 确保 Alembic 迁移脚本是幂等的（可安全重复执行），并在 `alembic/env.py` 中配置从 `DATABASE_URL` 环境变量读取连接串。

### 4.5 密钥管理方案

**当前方案（GitHub Secrets）：**

| Secret 名称 | 用途 | 使用环境 |
|-------------|------|----------|
| `GITHUB_TOKEN` | 推送容器镜像（自动提供） | build |
| `DEV_DEPLOY_HOST` | Dev 服务器地址 | dev |
| `DEV_DEPLOY_USER` | Dev 部署用户 | dev |
| `DEV_DEPLOY_SSH_KEY` | Dev SSH 私钥 | dev |
| `STAGING_DEPLOY_HOST` | Staging 服务器地址 | staging |
| `PRODUCTION_DEPLOY_HOST` | Production 服务器地址 | production |
| `CODECOV_TOKEN` | 覆盖率上报 | CI |

**进阶方案（推荐生产环境使用）：**

当项目规模增长后，建议迁移至专业密钥管理工具：

| 方案 | 适用场景 | 成本 |
|------|----------|------|
| GitHub Secrets | 当前阶段，小规模项目 | 免费 |
| AWS Secrets Manager | AWS 环境，与 ECS/EKS 集成 | $0.40/secret/月 |
| HashiCorp Vault | 多云/混合环境，需要动态密钥 | 自托管免费，HCP 起步 $25/月 |

---

## 5. 监控与告警

### 5.1 健康检查端点设计

> **需要后端专家配合：** 在 `auth_module/main.py` 中添加以下健康检查端点。

需要在 `main.py` 中实现两个端点：

**`GET /health` — 存活探针（Liveness Probe）**

仅返回 200，表示进程存活。用于 K8s liveness probe 或 Docker HEALTHCHECK。

```python
@app.get("/health", tags=["System"])
async def health_check():
    """存活探针：进程是否存活。"""
    return {"status": "healthy"}
```

**`GET /ready` — 就绪探针（Readiness Probe）**

检查依赖服务（数据库）是否可达。用于 K8s readiness probe，决定是否接收流量。

```python
@app.get("/ready", tags=["System"])
async def readiness_check(db: AsyncSession = Depends(get_db)):
    """就绪探针：依赖服务是否可达。"""
    try:
        await db.execute(text("SELECT 1"))
        return {"status": "ready", "database": "connected"}
    except Exception:
        return JSONResponse(
            status_code=503,
            content={"status": "not_ready", "database": "disconnected"},
        )
```

**端点对比：**

| 端点 | 用途 | 检查内容 | 失败时行为 |
|------|------|----------|------------|
| `/health` | Liveness | 进程存活 | 重启容器 |
| `/ready` | Readiness | 数据库连通性 | 从负载均衡器摘除 |

### 5.2 日志收集方案

**日志输出规范：**
- 应用日志统一输出到 **stdout/stderr**（12-Factor App 原则）
- 由容器运行时 / 编排平台负责收集
- 日志格式建议：JSON 结构化日志（便于解析和检索）

**推荐收集链路：**

```
应用 (stdout/stderr)
    │
    ├── 本地开发: docker compose logs
    │
    ├── 简单方案: CloudWatch Logs / 阿里云 SLS（云服务商原生方案）
    │
    └── 完整方案: Filebeat → Logstash → Elasticsearch (ELK)
                  或 Promtail → Loki → Grafana
```

**成本对比：**

| 方案 | 适用阶段 | 月成本估算 |
|------|----------|------------|
| docker compose logs | 本地开发 | 免费 |
| CloudWatch Logs | AWS 环境 | ~$0.50/GB 摄入 |
| Loki (自托管) | 中等规模 | 服务器成本（~$20/月 2C4G） |
| ELK (自托管) | 大规模 | 服务器成本（~$100/月 4C8G × 3 节点） |

### 5.3 基础监控指标建议

**应用层指标（通过 Prometheus 暴露 `/metrics` 端点）：**

| 指标名 | 类型 | 说明 |
|--------|------|------|
| `http_requests_total` | Counter | 总请求数（按 method/status/path 分桶） |
| `http_request_duration_seconds` | Histogram | 请求耗时分布 |
| `http_requests_in_progress` | Gauge | 当前并发请求数 |
| `auth_login_attempts_total` | Counter | 登录尝试次数（含成功/失败） |
| `auth_token_refresh_total` | Counter | Token 刷新次数 |
| `auth_register_total` | Counter | 注册次数 |

**基础设施层指标（由 Prometheus node_exporter / cAdvisor 采集）：**

| 指标 | 告警阈值 | 告警级别 |
|------|----------|----------|
| CPU 使用率 | > 80% 持续 5 分钟 | Warning |
| 内存使用率 | > 85% 持续 5 分钟 | Warning |
| 磁盘使用率 | > 90% | Critical |
| HTTP 5xx 错误率 | > 5% 持续 2 分钟 | Critical |
| 请求 P99 延迟 | > 2 秒 持续 5 分钟 | Warning |
| 数据库连接池使用率 | > 80% | Warning |

**推荐监控栈：**

```
Prometheus（采集 + 存储）
    │
    ├── Grafana（可视化仪表盘）
    │
    └── Alertmanager（告警路由 → 钉钉/飞书/邮件/PagerDuty）
```

**成本估算：**
- Prometheus + Grafana 自托管：~$40/月（2C4G 服务器）
- 或使用 Grafana Cloud Free Tier（10K 指标免费）

---

## 6. 环境管理

### 6.1 环境变量清单

以下变量与 `auth_module/config.py` 中的 `Settings` 类对齐：

| 变量名 | 类型 | 必填 | 说明 | Dev 示例值 | Prod 建议 |
|--------|------|------|------|------------|-----------|
| `DATABASE_URL` | string | 是 | PostgreSQL 异步连接串 | `postgresql+asyncpg://auth_user:auth_pass@postgres:5432/auth_db` | 从密钥管理器注入 |
| `JWT_SECRET_KEY` | string | 是 | JWT 签名密钥 | `dev-secret-key-change-me` | 256 位随机字符串，Vault 管理 |
| `JWT_ALGORITHM` | string | 否 | 签名算法 | `HS256` | `HS256`（后续可升级 RS256） |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | int | 否 | Access Token 有效期 | `15` | `15` |
| `REFRESH_TOKEN_EXPIRE_DAYS` | int | 否 | Refresh Token 有效期 | `7` | `7` |

**扩展变量（运维层面添加）：**

| 变量名 | 类型 | 说明 | 建议值 |
|--------|------|------|--------|
| `UVICORN_WORKERS` | int | Worker 进程数 | CPU 核数 × 2 + 1 |
| `UVICORN_LOG_LEVEL` | string | 日志级别 | `info`（prod）/ `debug`（dev） |
| `CORS_ORIGINS` | string | 允许的前端域 | `https://app.example.com` |
| `RATE_LIMIT_PER_MINUTE` | int | 速率限制（每分钟/IP） | `60` |

### 6.2 环境配置文件示例

**.env.dev（本地开发）**

```bash
# 数据库（指向 docker-compose 中的 postgres 服务）
DATABASE_URL=postgresql+asyncpg://auth_user:auth_pass@localhost:5432/auth_db

# JWT（开发环境可使用弱密钥，但禁止用于生产）
JWT_SECRET_KEY=dev-secret-key-do-not-use-in-production
JWT_ALGORITHM=HS256

# Token 有效期
ACCESS_TOKEN_EXPIRE_MINUTES=30
REFRESH_TOKEN_EXPIRE_DAYS=30
```

**.env.staging（预发布环境）**

```bash
# 数据库（Staging 独立数据库实例）
DATABASE_URL=postgresql+asyncpg://staging_user:${DB_PASSWORD}@staging-db.internal:5432/auth_db

# JWT
JWT_SECRET_KEY=${JWT_SECRET_STAGING}
JWT_ALGORITHM=HS256

# Token 有效期（与生产一致）
ACCESS_TOKEN_EXPIRE_MINUTES=15
REFRESH_TOKEN_EXPIRE_DAYS=7
```

**.env.prod（生产环境）**

```bash
# ⚠️ 生产环境：所有敏感值从密钥管理器注入，不写在文件中
# 此文件仅作为变量清单参考

# 数据库（RDS / Cloud SQL，通过内网访问）
DATABASE_URL=postgresql+asyncpg://prod_user:${DB_PASSWORD}@prod-db.internal:5432/auth_db

# JWT（高强度随机密钥，存储在 Vault / Secrets Manager）
JWT_SECRET_KEY=${JWT_SECRET_PRODUCTION}
JWT_ALGORITHM=HS256

# Token 有效期
ACCESS_TOKEN_EXPIRE_MINUTES=15
REFRESH_TOKEN_EXPIRE_DAYS=7
```

> ⚠️ **安全底线：** `.env.staging` 和 `.env.prod` 中不应包含真实密码或密钥。所有敏感值通过 `${}` 占位符标记，在部署时由 CI/CD 从 GitHub Secrets 或 Vault 注入。这些文件**必须**加入 `.gitignore`。

---

## 7. 安全要点

### 7.1 容器安全

| 措施 | 说明 | 状态 |
|------|------|------|
| 非 root 运行 | Dockerfile 创建 `appuser` (UID 1000) | 已实施 |
| 最小化镜像 | python:3.12-slim，仅安装必要运行时依赖 | 已实施 |
| .dockerignore | 排除 .env 文件、.git 目录等 | 已实施 |
| HEALTHCHECK | 容器级健康检查 | 已实施 |
| 只读文件系统 | 可在 K8s SecurityContext 中启用 | 建议 |
| 镜像漏洞扫描 | 可在 CI 中添加 Trivy 扫描步骤 | 建议 |

### 7.2 传输安全

- 所有外部流量必须通过 **HTTPS**（由反向代理 / 负载均衡器终止 TLS）
- 内部服务间通信（如 app → postgres）在内网中进行，无需 TLS
- 推荐反向代理：Nginx / Caddy / AWS ALB

### 7.3 密钥安全

- 生产环境 `JWT_SECRET_KEY` 必须为 **256 位以上随机字符串**
- 生成命令：`python -c "import secrets; print(secrets.token_urlsafe(64))"`
- 禁止将密钥硬编码在代码或配置文件中
- 定期轮转密钥（建议 90 天一次）

---

## 8. 操作手册

### 8.1 本地开发流程

```bash
# 1. 克隆项目
git clone <repo-url> && cd SPEC

# 2. 创建开发环境配置文件
cp .env.dev.example .env.dev

# 3. 启动所有服务（app + postgres）
docker compose up -d

# 4. 查看日志
docker compose logs -f app

# 5. 验证服务就绪
curl http://localhost:8000/health
# 预期输出: {"status":"healthy"}

# 6. 访问 API 文档
open http://localhost:8000/docs

# 7. 停止服务
docker compose down
```

### 8.2 部署验证

```bash
# 检查健康状态
curl https://<env>.example.com/health
# 预期: {"status":"healthy"}

# 检查就绪状态
curl https://<env>.example.com/ready
# 预期: {"status":"ready","database":"connected"}

# 检查 API 可访问性
curl https://<env>.example.com/docs
# 预期: 返回 Swagger UI HTML
```

### 8.3 回滚流程

**Kubernetes 环境：**

```bash
# 查看部署历史
kubectl rollout history deployment/auth-service --namespace=<env>

# 回滚到上一版本
kubectl rollout undo deployment/auth-service --namespace=<env>

# 回滚到指定版本
kubectl rollout undo deployment/auth-service --namespace=<env> --to-revision=3

# 确认回滚完成
kubectl rollout status deployment/auth-service --namespace=<env>
```

**Docker Compose 环境：**

```bash
# 回滚到上一镜像 tag
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d

# 如需回滚到指定版本
IMAGE_TAG=abc1234 docker compose -f docker-compose.prod.yml up -d
```

**数据库回滚：**

```bash
# 查看当前迁移版本
alembic current

# 回滚一步
alembic downgrade -1

# 回滚到指定版本
alembic downgrade <revision_id>

# 从备份恢复（最后手段）
pg_restore -h <host> -U <user> -d auth_db backup_file.dump
```

### 8.4 故障排查

| 问题 | 排查步骤 |
|------|----------|
| 容器启动失败 | `docker logs <container>` 查看启动日志 |
| 健康检查失败 | `curl localhost:8000/health`，检查进程是否存活 |
| 数据库连接失败 | `curl localhost:8000/ready`，检查 `DATABASE_URL` 和网络连通性 |
| 迁移失败 | 查看 `alembic current` 和 `alembic history`，确认迁移链完整性 |
| 镜像构建失败 | 检查 `requirements.txt` 中是否有新增的 C 扩展依赖需要安装编译工具 |

---

## 附录 A：项目文件清单

```
SPEC/
├── auth_module/              # 应用源码
│   ├── __init__.py
│   ├── config.py             # pydantic-settings 配置
│   ├── database.py           # SQLAlchemy async 连接
│   ├── models.py             # User + RefreshToken 模型
│   ├── schemas.py            # Pydantic 请求/响应
│   ├── auth.py               # JWT + bcrypt 认证逻辑
│   ├── exceptions.py         # 统一错误响应
│   ├── routes.py             # API 路由
│   └── main.py               # FastAPI 入口
├── .github/
│   └── workflows/
│       ├── ci.yml            # CI 工作流（Lint → Type Check → Test）
│       └── cd.yml            # CD 工作流（Build → Push → Deploy）
├── Dockerfile                # 多阶段构建（builder + production）
├── docker-compose.yml        # 本地开发环境（app + postgres）
├── .dockerignore             # Docker 构建排除清单
├── requirements.txt          # Python 依赖
├── auth-api-design.md        # API 设计文档
└── cicd-pipeline.md          # 本文档
```

## 附录 B：GitHub Secrets 配置清单

在 GitHub 仓库 Settings → Secrets and variables → Actions 中配置：

**Secrets（加密）：**

| 名称 | 用途 | 必需 |
|------|------|------|
| `DEV_DEPLOY_HOST` | Dev 服务器 IP/域名 | 部署时 |
| `DEV_DEPLOY_USER` | Dev SSH 用户名 | 部署时 |
| `DEV_DEPLOY_SSH_KEY` | Dev SSH 私钥 | 部署时 |
| `STAGING_DEPLOY_HOST` | Staging 服务器 | 部署时 |
| `STAGING_DEPLOY_SSH_KEY` | Staging SSH 私钥 | 部署时 |
| `PRODUCTION_DEPLOY_HOST` | Production 服务器 | 部署时 |
| `PRODUCTION_DEPLOY_SSH_KEY` | Production SSH 私钥 | 部署时 |
| `CODECOV_TOKEN` | Codecov 覆盖率上报 | 可选 |

**Variables（明文）：**

| 名称 | 用途 |
|------|------|
| `DEV_URL` | Dev 环境访问地址 |
| `STAGING_URL` | Staging 环境访问地址 |
| `PRODUCTION_URL` | Production 访问地址 |
