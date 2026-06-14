import os
import time
from contextlib import asynccontextmanager

import structlog
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware
from starlette.middleware.base import BaseHTTPMiddleware
from sqlalchemy import text

from . import logging_config  # noqa: F401  触发 structlog.configure()
from .config import settings
from .database import Base, engine, async_session
from .dependencies import limiter
from .routes import router as auth_router

logger = structlog.get_logger()


@asynccontextmanager
async def lifespan(app: FastAPI):
    # ⚠️ P0-5：拒绝以默认弱密钥启动
    if settings.jwt_secret_key == "CHANGE_ME_IN_PRODUCTION":
        raise RuntimeError(
            "SECURITY: JWT_SECRET_KEY is using the default weak value. "
            "Set a strong random key via the JWT_SECRET_KEY environment variable."
        )

    # 开发环境自动建表（通过 AUTO_CREATE_TABLES 环境变量控制）
    if os.getenv("AUTO_CREATE_TABLES", "false").lower() in ("true", "1", "yes"):
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

    yield
    await engine.dispose()


app = FastAPI(
    title="Auth Service",
    version="1.0.0",
    lifespan=lifespan,
)
app.state.limiter = limiter

app.include_router(auth_router)

# ── 中间件 ────────────────────────────────────────────────────
# SlowAPI 先添加（内层），CORS 后添加（外层）
# 这样 429 响应也能获得 CORS 头
app.add_middleware(SlowAPIMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


# ── 请求日志中间件 ────────────────────────────────────────────
class RequestLoggingMiddleware(BaseHTTPMiddleware):
    """记录每个 HTTP 请求的 method、path、status_code、duration_ms。

    不记录请求体和响应体（安全考虑）。
    """

    async def dispatch(self, request: Request, call_next):
        start = time.monotonic()
        response = await call_next(request)
        duration_ms = round((time.monotonic() - start) * 1000, 2)
        logger.info(
            "http_request",
            method=request.method,
            path=request.url.path,
            status_code=response.status_code,
            duration_ms=duration_ms,
        )
        return response


app.add_middleware(RequestLoggingMiddleware)


# ── P0-1：健康检查端点 ──────────────────────────────────────


@app.get("/health", tags=["Health"])
async def health_liveness():
    """存活探针 — 进程存活即返回 200。"""
    return {"status": "ok"}


@app.get("/health/ready", tags=["Health"])
async def health_readiness():
    """就绪探针 — 检查数据库连通性。"""
    try:
        async with async_session() as session:
            await session.execute(text("SELECT 1"))
        return {"status": "ready", "database": "connected"}
    except Exception as exc:
        logger.error("readiness_check_failed", error=str(exc))
        return JSONResponse(
            status_code=503,
            content={"status": "not_ready", "database": "disconnected"},
        )


# ── P0-3：HTTPException 响应格式统一 ────────────────────────


@app.exception_handler(RateLimitExceeded)
async def rate_limit_handler(request: Request, exc: RateLimitExceeded):
    """速率限制 429 响应统一为 {code, message, data} 信封。"""
    logger.warning(
        "rate_limit_triggered",
        method=request.method,
        path=request.url.path,
        client=request.client.host if request.client else None,
    )
    return JSONResponse(
        status_code=429,
        content={
            "code": 429,
            "message": "Too many requests, please try again later",
            "data": None,
        },
    )


@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    """将 HTTPException 的 detail 解包为统一 {code, message, data} 信封。"""
    if isinstance(exc.detail, dict) and "code" in exc.detail:
        # 业务异常已包含 code/message/data
        content = exc.detail
    else:
        # 非业务异常（如 404、405）包装为统一格式
        content = {
            "code": exc.status_code,
            "message": exc.detail if isinstance(exc.detail, str) else "Request error",
            "data": None,
        }
    return JSONResponse(status_code=exc.status_code, content=content)


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    """将 Pydantic 校验错误转为统一格式。"""
    errors = [
        {
            "field": ".".join(str(loc) for loc in err["loc"]),
            "message": err["msg"],
        }
        for err in exc.errors()
    ]
    return JSONResponse(
        status_code=422,
        content={
            "code": 42201,
            "message": "Validation failed",
            "data": {"errors": errors},
        },
    )


@app.exception_handler(Exception)
async def generic_exception_handler(request: Request, exc: Exception):
    """兜底：不向客户端暴露内部错误细节。"""
    logger.exception("unhandled_exception", path=request.url.path)
    return JSONResponse(
        status_code=500,
        content={
            "code": 50001,
            "message": "Internal server error",
            "data": None,
        },
    )
