"""The tool framework: how an LLM is allowed to touch real data.

The model never runs code or SQL. It can only ASK for a tool by name with JSON arguments:
    {"name": "get_order", "arguments": {"order_no": "ZY1042"}}
and execute() decides, in code, step by step:

  1. allowed?     is this tool in this agent's profile (support bot vs admin chat)?    -> unknown_tool
  2. restore      "<PHONE_1>" placeholders in arguments -> real values from the vault
  3. validate     Pydantic model, extra="forbid": wrong type, unknown field           -> invalid_arguments
                  There is NO brand_id argument anywhere. The brand comes from the
                  TenantContext, so the model cannot even express "look in ToWish".
  4. permission   role -> permissions table (step 3), channel (customer vs staff)     -> forbidden
  5. bind         customer channel: the customer is the VERIFIED WhatsApp number set
                  by our webhook code, never a phone number the model passes
  6. writes       must belong to an agent run, and only CREATE an approval request
  7. run          the handler uses brand-scoped repositories only
  8. redact       results pass through the PII vault: the model sees <PHONE_1>, not the number
  9. cap          long results are cut to a size limit, marked truncated
 10. record       one tool_calls row (brand, tool, status, error, args redacted, latency, run, request id)

Errors come back as DATA ({"ok": false, "error": "order_not_found", "message": ...}), not
exceptions, so the agent loop can show the model what went wrong and let it try again.
"""
import json
import logging
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable, Literal

from pydantic import BaseModel, ConfigDict, ValidationError
from sqlalchemy.orm import Session

from app.core.auth import Permission, TenantContext
from app.core.logging import request_id_var
from app.guards.pii import PiiVault

logger = logging.getLogger("app.tools")
MAX_RESULT_CHARS = 6000

Channel = Literal["customer", "staff"]


class ToolArgs(BaseModel):
    """Base for every tool's arguments: unknown fields are an error, not silently ignored."""
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class ToolError(Exception):
    """A business-rule failure the model should see and react to (not a crash)."""
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code, self.message = code, message


@dataclass
class ToolContext:
    tenant: TenantContext
    db: Session
    channel: Channel
    vault: PiiVault = field(default_factory=PiiVault)
    customer_phone: str | None = None      # set by OUR code from the verified WhatsApp sender, never by the model
    agent_run_id: uuid.UUID | None = None
    retriever: Any = None


@dataclass(frozen=True)
class Tool:
    name: str
    description: str                       # what the MODEL reads to decide when to use it: write it carefully
    args: type[ToolArgs]
    handler: Callable[[ToolContext, Any], Any]
    permission: Permission
    channels: tuple[str, ...] = ("customer", "staff")
    writes: bool = False


@dataclass
class ToolOutcome:
    ok: bool
    tool: str
    data: Any = None
    error: str | None = None
    message: str | None = None
    truncated: bool = False

    def for_model(self) -> str:
        """The exact text the LLM gets back."""
        body = {"ok": self.ok, "data": self.data} if self.ok else {"ok": False, "error": self.error,
                                                                   "message": self.message}
        if self.truncated:
            body["truncated"] = True
        # no default=str: anything that isn't plain JSON by now is a bug, and should fail loudly
        return json.dumps(body, ensure_ascii=False)


def _walk(value, fn):
    if isinstance(value, str):
        return fn(value)
    if isinstance(value, list):
        return [_walk(v, fn) for v in value]
    if isinstance(value, dict):
        return {k: _walk(v, fn) for k, v in value.items()}
    return value


def _to_jsonable(value):
    """Convert Pydantic models at ANY depth to plain JSON data. This must happen BEFORE redaction:
    a model nested in a dict would otherwise skip the vault and be stringified, phone and all."""
    if isinstance(value, BaseModel):
        return value.model_dump(mode="json")
    if isinstance(value, list):
        return [_to_jsonable(v) for v in value]
    if isinstance(value, dict):
        return {k: _to_jsonable(v) for k, v in value.items()}
    return value


def _cap(data):
    """Keep the result under MAX_RESULT_CHARS by dropping list items from the end."""
    text = json.dumps(data, default=str, ensure_ascii=False)
    if len(text) <= MAX_RESULT_CHARS:
        return data, False
    if isinstance(data, dict):
        for key, val in data.items():
            if isinstance(val, list):
                while val and len(json.dumps(data, default=str, ensure_ascii=False)) > MAX_RESULT_CHARS:
                    val.pop()
        return data, True
    return {"text": text[:MAX_RESULT_CHARS]}, True


def record_tool_call(**row) -> None:
    from app.db.models import ToolCall
    from app.db.session import get_sessionmaker
    try:
        with get_sessionmaker().begin() as s:
            s.add(ToolCall(**row))
    except Exception:
        logger.exception("could not record tool call")


class ToolRegistry:
    def __init__(self, tools: list[Tool], *, recorder: Callable[..., None] = record_tool_call):
        self.tools = {t.name: t for t in tools}
        self.recorder = recorder

    # ---- what the model is told it can use
    def specs(self) -> list[dict]:
        """Bedrock Converse `toolConfig.tools` format (LangGraph and OpenAI formats are the same JSON Schema)."""
        return [{"toolSpec": {"name": t.name, "description": t.description,
                              "inputSchema": {"json": t.args.model_json_schema()}}} for t in self.tools.values()]

    # ---- the only way a tool runs
    def execute(self, ctx: ToolContext, name: str, raw_args: dict | None) -> ToolOutcome:
        t0 = time.perf_counter()
        tool = self.tools.get(name)
        safe_args = _walk(raw_args or {}, ctx.vault.redact) if isinstance(raw_args, dict) else {}
        try:
            if tool is None:
                raise ToolError("unknown_tool", f"No tool named '{name}'. Available: {sorted(self.tools)}")
            if ctx.channel not in tool.channels:
                raise ToolError("forbidden", f"'{name}' is not available in the {ctx.channel} channel")
            if not ctx.tenant.can(tool.permission):
                raise ToolError("forbidden", f"Role '{ctx.tenant.role}' may not use '{name}'")
            if not isinstance(raw_args, dict):
                raise ToolError("invalid_arguments", "Arguments must be a JSON object")
            restored = _walk(raw_args, ctx.vault.restore)          # <PHONE_1> -> real number, for the query only
            try:
                args = tool.args.model_validate(restored)
            except ValidationError as exc:
                problems = "; ".join(f"{'.'.join(map(str, e['loc'])) or 'arguments'}: {e['msg']}" for e in exc.errors())
                raise ToolError("invalid_arguments", problems[:500]) from None
            if tool.writes and ctx.agent_run_id is None:
                raise ToolError("forbidden", "Write tools can only run inside an agent run")
            data = _to_jsonable(tool.handler(ctx, args))
            data = _walk(data, ctx.vault.redact)                    # the model sees placeholders, not personal data
            data, truncated = _cap(data)
            outcome = ToolOutcome(True, name, data=data, truncated=truncated)
        except ToolError as exc:
            outcome = ToolOutcome(False, name, error=exc.code, message=exc.message)
        self.recorder(brand_id=ctx.tenant.brand_id, tool=name[:64], status="ok" if outcome.ok else "error",
                      error_code=outcome.error, args=safe_args, channel=ctx.channel,
                      latency_ms=int((time.perf_counter() - t0) * 1000), agent_run_id=ctx.agent_run_id,
                      request_id=request_id_var.get())
        logger.info("tool call", extra={"fields": {"brand": ctx.tenant.brand_id, "tool": name, "ok": outcome.ok,
                                                   "error": outcome.error}})
        return outcome
