# ============================================================
# 多阶段 Dockerfile — Auth Service (FastAPI + PostgreSQL)
# ============================================================
# 构建命令: docker build -t auth-service:latest .
# 运行命令: docker run -p 8000:8000 --env-file .env auth-service:latest
# ============================================================

# ── Stage 1: Builder ─────────────────────────────────────────
# 目的：编译 Python 依赖为 wheel，不进入最终镜像
FROM python:3.12-slim AS builder

# 防止 Python 写入 .pyc 文件和启用即时输出
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /build

# 安装构建依赖（gcc 用于编译 C 扩展，如 asyncpg）
RUN apt-get update && \
    apt-get install -y --no-install-recommends gcc libpq-dev && \
    rm -rf /var/lib/apt/lists/*

# 先复制依赖文件，利用 Docker 层缓存
COPY requirements.txt .

# 将依赖安装到 /install 目录，后续整体复制
RUN pip install --no-cache-dir --prefix=/install -r requirements.txt

# ── Stage 2: Production ──────────────────────────────────────
# 目的：最小化镜像体积，仅包含运行时依赖
FROM python:3.12-slim AS production

# 安全：创建非 root 用户运行应用
RUN groupadd --gid 1000 appuser && \
    useradd --uid 1000 --gid 1000 --create-home appuser

# 安装运行时依赖（libpq 为 asyncpg 所需）
RUN apt-get update && \
    apt-get install -y --no-install-recommends libpq5 curl && \
    rm -rf /var/lib/apt/lists/*

# 从 builder 阶段复制已安装的 Python 包
COPY --from=builder /install /usr/local

# 设置工作目录
WORKDIR /app

# 复制应用代码
COPY auth_module/ ./auth_module/

# 复制 Alembic 配置（用于生产环境数据库迁移）
COPY alembic.ini ./
COPY alembic/ ./alembic/

# 切换为非 root 用户
USER appuser

# 暴露应用端口
EXPOSE 8000

# 健康检查：每 30 秒检测一次，连续 3 次失败判定为不健康
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -f http://localhost:8000/health || exit 1

# 启动命令：uvicorn + FastAPI 应用
# workers 数量建议：CPU 核数 * 2 + 1（此处默认 2，适合单核容器）
CMD ["uvicorn", "auth_module.main:app", \
     "--host", "0.0.0.0", \
     "--port", "8000", \
     "--workers", "2", \
     "--log-level", "info", \
     "--access-log"]
