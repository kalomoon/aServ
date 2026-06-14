"""统一错误响应，避免泄露内部细节。"""

from fastapi import HTTPException


def conflict(message: str, code: int = 40901) -> HTTPException:
    return HTTPException(
        status_code=409,
        detail={"code": code, "message": message, "data": None},
    )


def unauthorized(
    message: str = "Invalid credentials", code: int = 40101
) -> HTTPException:
    return HTTPException(
        status_code=401,
        detail={"code": code, "message": message, "data": None},
    )


def validation_error(errors: list[dict[str, str]]) -> HTTPException:
    return HTTPException(
        status_code=422,
        detail={
            "code": 42201,
            "message": "Validation failed",
            "data": {"errors": errors},
        },
    )
