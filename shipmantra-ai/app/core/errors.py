"""One error shape for every failure.

Every error the API returns looks like:
    {"error": {"code": "not_found", "message": "...", "request_id": "..."}}

A single shape lets the dashboard handle errors in one place, and the request_id
lets anyone find the matching log lines. Unexpected exceptions are logged with
their stack trace but never leaked to the caller.
"""
import logging

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.logging import request_id_var

logger = logging.getLogger("app.errors")

_CODES = {400: "bad_request", 401: "unauthorized", 403: "forbidden", 404: "not_found",
          405: "method_not_allowed", 409: "conflict", 422: "validation_error",
          429: "rate_limited", 503: "unavailable"}


def error_body(status: int, message: str, code: str | None = None, details=None) -> dict:
    body = {"code": code or _CODES.get(status, "error"), "message": message,
            "request_id": request_id_var.get()}
    if details is not None:
        body["details"] = details
    return {"error": body}


def register_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(StarletteHTTPException)
    async def http_error(_: Request, exc: StarletteHTTPException):
        # keep headers such as WWW-Authenticate on 401 responses
        return JSONResponse(status_code=exc.status_code,
                            content=error_body(exc.status_code, str(exc.detail)),
                            headers=getattr(exc, "headers", None))

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, exc: RequestValidationError):
        # Keep only location and message of each problem; never echo raw input back.
        details = [{"loc": list(e.get("loc", [])), "msg": e.get("msg")} for e in exc.errors()]
        return JSONResponse(status_code=422,
                            content=error_body(422, "Request validation failed", details=details))

    @app.exception_handler(Exception)
    async def unexpected_error(_: Request, exc: Exception):
        logger.exception("unhandled error")
        return JSONResponse(status_code=500,
                            content=error_body(500, "Internal server error", code="internal_error"))
