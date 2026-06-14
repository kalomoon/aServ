from typing import List

from pydantic import field_validator
from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    """应用配置，从环境变量读取。"""

    # 数据库
    database_url: str = "postgresql+asyncpg://user:pass@localhost:5432/auth_db"

    # JWT ⚠️ 生产环境必须替换为高强度随机密钥
    jwt_secret_key: str = "CHANGE_ME_IN_PRODUCTION"
    jwt_algorithm: str = "HS256"

    # Token 有效期
    access_token_expire_minutes: int = 15
    refresh_token_expire_days: int = 7

    # 日志
    log_format: str = "json"  # json | console
    log_level: str = "INFO"

    # CORS
    cors_origins: List[str] = [
        "http://localhost:3000",
        "http://localhost:5173",
    ]

    @field_validator("cors_origins", mode="before")
    @classmethod
    def parse_cors_origins(cls, v):
        """支持从逗号分隔的环境变量字符串解析为列表。"""
        if isinstance(v, str):
            return [origin.strip() for origin in v.split(",") if origin.strip()]
        return v

    model_config = {"env_prefix": ""}


settings = Settings()
