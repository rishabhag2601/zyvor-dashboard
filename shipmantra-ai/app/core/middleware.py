"""Request middleware: request ID + one access-log line per request.

A middleware wraps every request. Here it:
1. takes the caller's X-Request-ID (so the dashboard and this service share one ID)
   or creates a new one,
2. stores it in the ContextVar so every log line in this request carries it,
3. times the request and logs method, path, status and duration,
4. returns the ID in the response header.
"""
import logging
import time
import uuid

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

from app.core.logging import request_id_var

logger = logging.getLogger("app.request")

REQUEST_ID_HEADER = "X-Request-ID"


class RequestContextMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next) -> Response:
        incoming = request.headers.get(REQUEST_ID_HEADER, "")
        # Accept the caller's ID only if it looks sane, so logs can't be polluted.
        request_id = incoming if 0 < len(incoming) <= 64 and incoming.replace("-", "").isalnum() else uuid.uuid4().hex
        token = request_id_var.set(request_id)
        start = time.perf_counter()
        status = 500
        try:
            response = await call_next(request)
            status = response.status_code
            response.headers[REQUEST_ID_HEADER] = request_id
            return response
        finally:
            duration_ms = round((time.perf_counter() - start) * 1000, 1)
            logger.info(
                "request",
                extra={"fields": {"method": request.method, "path": request.url.path,
                                  "status": status, "duration_ms": duration_ms}},
            )
            request_id_var.reset(token)
