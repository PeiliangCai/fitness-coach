from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, retryable: bool = False):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.retryable = retryable


def error_response(error: ApiError):
    return JSONResponse(
        status_code=error.status,
        content={"code": error.code, "message": error.message, "retryable": error.retryable},
    )


async def handle_api_error(_: Request, error: ApiError):
    return error_response(error)


async def handle_validation_error(_: Request, error: RequestValidationError):
    fields = {".".join(str(part) for part in item["loc"][1:]) for item in error.errors()}
    fields -= {"", "0"}
    detail = f"（{', '.join(sorted(fields)[:5])}）" if fields else ""
    return error_response(ApiError(422, "VALIDATION_ERROR", f"请求参数不符合接口约定{detail}。"))


async def handle_http_error(_: Request, error: HTTPException):
    return error_response(ApiError(error.status_code, f"HTTP_{error.status_code}", "请求的地址或方法不可用。"))
