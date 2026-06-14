"""共享依赖 — 避免 main.py 与 routes.py 之间的循环导入。"""

import os

from slowapi import Limiter
from slowapi.util import get_remote_address

# 测试环境下使用极高限制，避免测试因共享 IP（testclient）触发 429
_testing = os.getenv("TESTING", "false").lower() in ("true", "1", "yes")

LOGIN_LIMIT = "9999/minute" if _testing else "5/minute"
REFRESH_LIMIT = "9999/minute" if _testing else "10/minute"

limiter = Limiter(key_func=get_remote_address)
