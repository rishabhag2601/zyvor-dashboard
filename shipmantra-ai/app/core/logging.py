"""Structured JSON logging with a request ID on every line.

Why JSON: log tools (Loki, CloudWatch, Langfuse later) can filter on fields such
as request_id or brand_id instead of grepping text.

Why a request ID: one customer message touches many functions; the ID ties all
of their log lines together, and the same ID is returned to the caller in the
X-Request-ID header so a bug report can be traced end to end.
"""
import json
import logging
import sys
from contextvars import ContextVar
from datetime import datetime, timezone

# A ContextVar holds a value per request (per asyncio task), so two requests
# running at the same time never see each other's request ID.
request_id_var: ContextVar[str] = ContextVar("request_id", default="-")


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        entry = {
            "ts": datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
            "request_id": request_id_var.get(),
        }
        # Extra structured fields passed as logger.info("...", extra={"fields": {...}})
        fields = getattr(record, "fields", None)
        if isinstance(fields, dict):
            entry.update(fields)
        if record.exc_info:
            entry["exc"] = self.formatException(record.exc_info)
        return json.dumps(entry, default=str)


class StdoutHandler(logging.StreamHandler):
    """Writes to whatever sys.stdout is *now* (test runners swap it out)."""

    @property
    def stream(self):
        return sys.stdout

    @stream.setter
    def stream(self, _value):
        pass


def setup_logging(level: str = "INFO") -> None:
    handler = StdoutHandler()
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers = [handler]
    root.setLevel(level.upper())
    # uvicorn's own access log would duplicate our request log line.
    logging.getLogger("uvicorn.access").handlers = []
    logging.getLogger("uvicorn.access").propagate = False
