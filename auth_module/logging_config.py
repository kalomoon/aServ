"""structlog 结构化日志配置。

模块加载时立即调用 structlog.configure()，
所有后续 structlog.get_logger() 调用均使用此配置。

环境变量：
  LOG_FORMAT  json (默认) | console
  LOG_LEVEL   日志级别，默认 INFO
"""

import logging
import sys

import structlog
from structlog.processors import (
    CallsiteParameter,
    CallsiteParameterAdder,
    EventRenamer,
    TimeStamper,
    add_log_level,
    format_exc_info,
)

from .config import settings

# ── 共享处理器链 ──────────────────────────────────────────────
shared_processors: list = [
    structlog.contextvars.merge_contextvars,
    add_log_level,
    TimeStamper(fmt="iso"),
    CallsiteParameterAdder(
        parameters=[
            CallsiteParameter.FILENAME,
            CallsiteParameter.FUNC_NAME,
            CallsiteParameter.LINENO,
        ]
    ),
    format_exc_info,
    EventRenamer(to="message"),
]

# ── 渲染器选择 ────────────────────────────────────────────────
if settings.log_format == "console":
    renderer = structlog.dev.ConsoleRenderer(
        colors=True,
        event_key="message",
    )
else:
    renderer = structlog.processors.JSONRenderer(
        sort_keys=True,
        ensure_ascii=False,
    )

# ── 全局配置 ─────────────────────────────────────────────────
structlog.configure(
    processors=[
        *shared_processors,
        renderer,
    ],
    wrapper_class=structlog.make_filtering_bound_logger(
        getattr(logging, settings.log_level.upper(), logging.INFO)
    ),
    context_class=dict,
    logger_factory=structlog.PrintLoggerFactory(file=sys.stdout),
    cache_logger_on_first_use=True,
)
