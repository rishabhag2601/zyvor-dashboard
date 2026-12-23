"""The LLM gateway: the ONE way the rest of the app calls a model.

    gateway = get_gateway()
    resp = gateway.complete(tenant, step="classify", system="...", messages=[Message("user", "...")],
                            schema=IntentResult)
    resp.parsed      # an IntentResult, already validated
    resp.cost_usd    # what this cost

What it does, in order, for each call:
1. ROUTE      pick the model list for this step from settings.llm_routes
              ("classify" -> small, cheap model first; "default" -> the big one).
2. RETRY      temporary errors (throttling, 5xx, timeouts) -> wait and retry the
              same model, with exponential backoff plus jitter, at most N times.
              Permanent errors (bad request, no access) are not retried.
3. FALLBACK   if a model still fails, try the next one in the route.
4. STRUCTURE  if a Pydantic schema is given, ask for JSON, parse and validate it.
              If invalid, send the error back once and ask for a fix ("repair").
5. ACCOUNT    every provider call (success or failure) becomes an llm_calls row:
              brand, step, model, tokens, cost, latency, attempt, fallback, request id.
              Budgets and dashboards (step 15) read this table.

Why one gateway: swapping Bedrock for vLLM, adding a fallback, or changing the
model for one step is a config change; costs are counted in one place; every
later guard (input guard, output guard, budgets) plugs in here.
"""
import json
import logging
import random
import re
import time
from decimal import Decimal
from functools import lru_cache
from typing import Callable

from pydantic import BaseModel, ValidationError

from app.core.auth import TenantContext
from app.core.config import get_settings
from app.core.logging import request_id_var
from app.llm.pricing import cost_usd, is_priced
from app.llm.providers import BedrockProvider, OpenAICompatProvider, Provider
from app.llm.types import (ChatResponse, ChatTurn, LLMResponse, LLMUnavailable, Message, ProviderError,
                           ProviderResult, StructuredOutputError)

logger = logging.getLogger("app.llm")

_FENCE = re.compile(r"^```(?:json)?\s*|\s*```$", re.MULTILINE)


def extract_json(text: str):
    """Models often wrap JSON in ```json fences or add a sentence around it. Take the outermost object."""
    cleaned = _FENCE.sub("", text.strip())
    start, end = cleaned.find("{"), cleaned.rfind("}")
    if start == -1 or end <= start:
        raise ValueError("no JSON object found")
    return json.loads(cleaned[start:end + 1])


def schema_instruction(schema: type[BaseModel]) -> str:
    return ("Reply with ONLY one JSON object, no prose and no code fences, matching this JSON schema:\n"
            + json.dumps(schema.model_json_schema(), separators=(",", ":")))


def record_call(**row) -> None:
    """Write one llm_calls row in its OWN transaction, so failures are kept even if the request rolls back."""
    from app.db.models import LLMCall
    from app.db.session import get_sessionmaker
    try:
        with get_sessionmaker().begin() as s:
            s.add(LLMCall(**row))
    except Exception:                                  # accounting must never break the actual request
        logger.exception("could not record llm call")


class LLMGateway:
    def __init__(self, providers: dict[str, Provider], routes: dict[str, list[str]], *, max_retries: int = 2,
                 backoff_base_s: float = 0.5, sleep: Callable[[float], None] = time.sleep,
                 recorder: Callable[..., None] = record_call):
        self.providers, self.routes = providers, routes
        self.max_retries, self.backoff_base_s = max_retries, backoff_base_s
        self.sleep, self.recorder = sleep, recorder
        self._warned_unpriced: set[str] = set()

    def route_for(self, step: str) -> list[tuple[str, str]]:
        targets = self.routes.get(step) or self.routes["default"]
        return [tuple(t.split(":", 1)) for t in targets]

    # ------------------------------------------------------------------ one provider call, recorded
    def _call(self, tenant, step, provider_name, model, system, messages, *, max_tokens, temperature,
              attempt, fallback, agent_run_id) -> ProviderResult:
        row = dict(brand_id=tenant.brand_id, step=step, provider=provider_name, model=model, attempt=attempt,
                   fallback=fallback, request_id=request_id_var.get(), agent_run_id=agent_run_id)
        t0 = time.perf_counter()
        try:
            provider = self.providers.get(provider_name)
            if provider is None:
                raise ProviderError(f"unknown provider '{provider_name}'", retryable=False)
            result = provider.complete(model, system, messages, max_tokens=max_tokens, temperature=temperature)
            if not result.text.strip():
                raise ProviderError("empty response", retryable=False)
        except ProviderError as exc:
            self.recorder(**row, status="error", error=str(exc)[:500],
                          latency_ms=int((time.perf_counter() - t0) * 1000))
            raise
        cost = cost_usd(provider_name, model, result.input_tokens, result.output_tokens)
        if not is_priced(provider_name, model) and model not in self._warned_unpriced:
            self._warned_unpriced.add(model)              # once per model, not on every call
            logger.warning("no price for model; cost recorded as 0", extra={"fields": {"model": model}})
        self.recorder(**row, status="ok", input_tokens=result.input_tokens, output_tokens=result.output_tokens,
                      cost_usd=Decimal(str(cost)), latency_ms=int((time.perf_counter() - t0) * 1000))
        result.cost = cost
        return result

    # ------------------------------------------------------------------ public API
    def complete(self, tenant: TenantContext, *, step: str, messages: list[Message], system: str | None = None,
                 schema: type[BaseModel] | None = None, max_tokens: int = 1024, temperature: float = 0.2,
                 agent_run_id=None) -> LLMResponse:
        if schema is not None:
            system = f"{system}\n\n{schema_instruction(schema)}" if system else schema_instruction(schema)
        errors: list[str] = []
        calls = tokens_in = tokens_out = 0
        total_cost = 0.0
        t_start = time.perf_counter()
        last_was_schema_failure = False

        for index, (provider_name, model) in enumerate(self.route_for(step)):
            fallback = index > 0
            kw = dict(max_tokens=max_tokens, temperature=temperature, fallback=fallback, agent_run_id=agent_run_id)
            result = None
            for attempt in range(1, self.max_retries + 2):
                calls += 1
                try:
                    result = self._call(tenant, step, provider_name, model, system, messages, attempt=attempt, **kw)
                    break
                except ProviderError as exc:
                    errors.append(f"{provider_name}:{model} attempt {attempt}: {exc}")
                    if not exc.retryable or attempt > self.max_retries:
                        break
                    # exponential backoff with jitter: 0.5s, 1s, 2s ... plus up to base_s random,
                    # so many workers hitting a throttle don't all retry at the same instant
                    self.sleep(self.backoff_base_s * 2 ** (attempt - 1) + random.uniform(0, self.backoff_base_s))
            if result is None:
                last_was_schema_failure = False
                continue                                              # -> next model in the route

            tokens_in += result.input_tokens; tokens_out += result.output_tokens; total_cost += result.cost
            parsed = None
            if schema is not None:
                parsed, problem = self._parse(schema, result.text)
                if problem:
                    # REPAIR: show the model its own output and the exact error, once.
                    errors.append(f"{provider_name}:{model}: invalid JSON: {problem}")
                    repair_msgs = messages + [Message("assistant", result.text),
                                              Message("user", f"That reply was invalid: {problem}. "
                                                              "Reply again with only the corrected JSON object.")]
                    calls += 1
                    try:
                        result = self._call(tenant, f"{step}:repair", provider_name, model, system, repair_msgs,
                                            attempt=1, **kw)
                    except ProviderError as exc:
                        errors.append(f"{provider_name}:{model} repair: {exc}")
                        last_was_schema_failure = True
                        continue
                    tokens_in += result.input_tokens; tokens_out += result.output_tokens; total_cost += result.cost
                    parsed, problem = self._parse(schema, result.text)
                    if problem:
                        errors.append(f"{provider_name}:{model} repair: invalid JSON: {problem}")
                        last_was_schema_failure = True
                        continue                                      # -> next model

            response = LLMResponse(text=result.text, model=model, provider=provider_name, input_tokens=tokens_in,
                                   output_tokens=tokens_out, cost_usd=round(total_cost, 6),
                                   latency_ms=int((time.perf_counter() - t_start) * 1000), attempts=calls,
                                   fallback_used=fallback, parsed=parsed, stop_reason=result.stop_reason,
                                   errors=errors)
            logger.info("llm call", extra={"fields": {
                "brand": tenant.brand_id, "step": step, "model": model, "attempts": calls, "fallback": fallback,
                "tokens_in": tokens_in, "tokens_out": tokens_out, "cost_usd": response.cost_usd,
                "latency_ms": response.latency_ms}})
            return response

        logger.error("llm unavailable", extra={"fields": {"brand": tenant.brand_id, "step": step, "errors": errors}})
        error_cls = StructuredOutputError if last_was_schema_failure else LLMUnavailable
        raise error_cls("; ".join(errors[-4:]))

    def chat(self, tenant: TenantContext, *, step: str, messages: list[dict], system: str | None = None,
             tools: list[dict] | None = None, max_tokens: int = 1200, temperature: float = 0.2,
             agent_run_id=None) -> ChatResponse:
        """One tool-capable turn, with the same routing, retries, fallback and accounting as complete()."""
        errors, calls = [], 0
        for index, (provider_name, model) in enumerate(self.route_for(step)):
            provider = self.providers.get(provider_name)
            for attempt in range(1, self.max_retries + 2):
                calls += 1
                row = dict(brand_id=tenant.brand_id, step=step, provider=provider_name, model=model, attempt=attempt,
                           fallback=index > 0, request_id=request_id_var.get(), agent_run_id=agent_run_id)
                t0 = time.perf_counter()
                try:
                    if provider is None or not hasattr(provider, "chat"):
                        raise ProviderError(f"provider '{provider_name}' has no tool calling", retryable=False)
                    turn: ChatTurn = provider.chat(model, system, messages, tools=tools, max_tokens=max_tokens,
                                                   temperature=temperature)
                    if not turn.blocks:
                        raise ProviderError("empty response", retryable=False)
                except ProviderError as exc:
                    self.recorder(**row, status="error", error=str(exc)[:500],
                                  latency_ms=int((time.perf_counter() - t0) * 1000))
                    errors.append(f"{provider_name}:{model} attempt {attempt}: {exc}")
                    if exc.retryable and attempt <= self.max_retries:
                        self.sleep(self.backoff_base_s * 2 ** (attempt - 1) + random.uniform(0, self.backoff_base_s))
                        continue
                    break
                turn.cost = cost_usd(provider_name, model, turn.input_tokens, turn.output_tokens)
                self.recorder(**row, status="ok", input_tokens=turn.input_tokens, output_tokens=turn.output_tokens,
                              cost_usd=Decimal(str(turn.cost)), latency_ms=int((time.perf_counter() - t0) * 1000))
                return ChatResponse(turn=turn, model=model, provider=provider_name, cost_usd=turn.cost,
                                    attempts=calls, fallback_used=index > 0)
        raise LLMUnavailable("; ".join(errors[-4:]))

    @staticmethod
    def _parse(schema: type[BaseModel], text: str):
        try:
            return schema.model_validate(extract_json(text)), None
        except (ValueError, ValidationError) as exc:
            # keep the message short; it goes back to the model in the repair prompt
            return None, str(exc).replace("\n", " ")[:400]


@lru_cache
def get_gateway() -> LLMGateway:
    s = get_settings()
    providers: dict[str, Provider] = {
        "bedrock": BedrockProvider(profile=s.aws_profile, region=s.aws_region, timeout_s=s.llm_timeout_s),
        "openai_compat": OpenAICompatProvider(base_url=s.llm_base_url, timeout_s=s.llm_timeout_s),
    }
    return LLMGateway(providers, s.llm_routes, max_retries=s.llm_max_retries)
