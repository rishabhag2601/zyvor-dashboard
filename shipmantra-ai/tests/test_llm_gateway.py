"""Step 4: the LLM gateway. No real model is called: providers are fakes.

FakeProvider plays a script of results/errors, so every path is deterministic:
retry, give up, fall back, repair invalid JSON, record cost.
"""
from decimal import Decimal

import httpx
import pytest
from botocore.stub import Stubber
from pydantic import BaseModel
from sqlalchemy import select

from app.core.auth import TenantContext
from app.db.models import LLMCall
from app.db.session import get_sessionmaker
from app.llm.gateway import LLMGateway, extract_json
from app.llm.pricing import cost_usd
from app.llm.providers import BedrockProvider, OpenAICompatProvider
from app.llm.types import LLMUnavailable, Message, ProviderError, ProviderResult, StructuredOutputError

ZY = TenantContext(brand_id="zyvor", role="service", user_id=None, auth_type="service")
BIG, SMALL = "openai.gpt-oss-120b-1:0", "openai.gpt-oss-20b-1:0"
ROUTES = {"default": [f"fake:{BIG}", f"fake:{SMALL}"]}
HI = [Message("user", "hi")]


class FakeProvider:
    name = "fake"

    def __init__(self, script):
        self.script = list(script)          # items: ProviderResult or ProviderError, consumed in order
        self.calls = []                     # (model, messages) for each call

    def complete(self, model, system, messages, *, max_tokens, temperature):
        self.calls.append((model, list(messages), system))
        item = self.script.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


def ok(text="hello", i=100, o=20):
    return ProviderResult(text=text, input_tokens=i, output_tokens=o, stop_reason="end_turn")


def throttled():
    return ProviderError("ThrottlingException", retryable=True)


def gateway(script, recorder=None, routes=ROUTES):
    fake = FakeProvider(script)
    rows = []
    gw = LLMGateway({"fake": fake}, routes, max_retries=2, sleep=lambda s: None,
                    recorder=recorder or (lambda **r: rows.append(r)))
    return gw, fake, rows


# ------------------------------------------------------------------ basics and cost
def test_success_returns_text_tokens_and_cost():
    gw, fake, rows = gateway([ok(i=1_000_000, o=1_000_000)])
    r = gw.complete(ZY, step="x", messages=HI)
    assert (r.text, r.model, r.attempts, r.fallback_used) == ("hello", BIG, 1, False)
    assert r.cost_usd == pytest.approx(0.75)                 # $0.15 in + $0.60 out per 1M tokens
    assert rows[0]["status"] == "ok" and rows[0]["brand_id"] == "zyvor" and rows[0]["cost_usd"] == Decimal("0.75")


def test_cost_table():
    assert cost_usd("bedrock", BIG, 2000, 500) == pytest.approx((2000 * 0.15 + 500 * 0.60) / 1e6)
    assert cost_usd("openai_compat", "qwen2.5:7b", 10_000, 10_000) == 0.0      # local: no per-token cost
    assert cost_usd("bedrock", "unknown-model", 10, 10) == 0.0


def test_step_specific_route_and_default():
    routes = {"default": [f"fake:{BIG}"], "classify": [f"fake:{SMALL}"]}
    gw, fake, _ = gateway([ok(), ok()], routes=routes)
    assert gw.complete(ZY, step="classify", messages=HI).model == SMALL
    assert gw.complete(ZY, step="support_reply", messages=HI).model == BIG      # unknown step -> default


# ------------------------------------------------------------------ retries
def test_temporary_error_is_retried_then_succeeds():
    sleeps = []
    gw, fake, rows = gateway([throttled(), throttled(), ok()])
    gw.sleep = sleeps.append
    r = gw.complete(ZY, step="x", messages=HI)
    assert r.model == BIG and r.attempts == 3 and not r.fallback_used
    assert [row["status"] for row in rows] == ["error", "error", "ok"]
    assert [row["attempt"] for row in rows] == [1, 2, 3]
    assert 0.5 <= sleeps[0] < 1.0 and 1.0 <= sleeps[1] < 1.5          # exponential backoff with jitter


def test_permanent_error_is_not_retried_and_falls_back():
    gw, fake, rows = gateway([ProviderError("AccessDeniedException", retryable=False), ok()])
    r = gw.complete(ZY, step="x", messages=HI)
    assert r.model == SMALL and r.fallback_used and r.attempts == 2
    assert [c[0] for c in fake.calls] == [BIG, SMALL]
    assert rows[1]["fallback"] is True


def test_retries_exhausted_then_fallback():
    gw, fake, rows = gateway([throttled(), throttled(), throttled(), ok()])
    r = gw.complete(ZY, step="x", messages=HI)
    assert r.model == SMALL and r.attempts == 4          # 3 tries on the big model, then the small one


def test_all_models_fail_raises_llm_unavailable():
    gw, _, rows = gateway([ProviderError("down", retryable=False)] * 2)
    with pytest.raises(LLMUnavailable, match="down"):
        gw.complete(ZY, step="x", messages=HI)
    assert len(rows) == 2 and all(r["status"] == "error" for r in rows)


def test_empty_reply_counts_as_failure():
    gw, _, _ = gateway([ok(text="   "), ok(text="real answer")])
    r = gw.complete(ZY, step="x", messages=HI)
    assert r.text == "real answer" and r.fallback_used


# ------------------------------------------------------------------ structured output
class Intent(BaseModel):
    intent: str
    confidence: float


def test_structured_output_parsed_and_schema_sent():
    gw, fake, _ = gateway([ok('```json\n{"intent": "where_is_my_order", "confidence": 0.93}\n```')])
    r = gw.complete(ZY, step="x", system="Classify.", messages=HI, schema=Intent)
    assert r.parsed == Intent(intent="where_is_my_order", confidence=0.93)
    system_sent = fake.calls[0][2]
    assert system_sent.startswith("Classify.") and '"confidence"' in system_sent


def test_invalid_json_is_repaired_once():
    gw, fake, rows = gateway([ok('{"intent": "cancel"}'),                       # missing confidence
                              ok('{"intent": "cancel", "confidence": 0.8}')])
    r = gw.complete(ZY, step="x", messages=HI, schema=Intent)
    assert r.parsed.intent == "cancel" and r.attempts == 2
    repair_messages = fake.calls[1][1]
    assert repair_messages[-2] == Message("assistant", '{"intent": "cancel"}')
    assert "confidence" in repair_messages[-1].content                          # the exact error is sent back
    assert rows[1]["step"] == "x:repair"
    assert r.input_tokens == 200 and r.cost_usd > 0                             # both calls are paid for


def test_repair_failure_falls_back_then_raises_structured_error():
    gw, _, _ = gateway([ok("not json"), ok("still not"), ok("nope"), ok("no")])
    with pytest.raises(StructuredOutputError):
        gw.complete(ZY, step="x", messages=HI, schema=Intent)


def test_extract_json_handles_prose_around_object():
    assert extract_json('Sure! Here it is: {"a": {"b": 1}} Hope that helps.') == {"a": {"b": 1}}
    with pytest.raises(ValueError):
        extract_json("no braces here")


# ------------------------------------------------------------------ accounting in the real database
def test_calls_are_recorded_in_llm_calls_table(migrated_db):
    from scripts.seed_brands import seed
    from app.llm.gateway import record_call
    seed()
    gw, _, _ = gateway([throttled(), ok(i=2000, o=500)], recorder=record_call)
    gw.complete(ZY, step="classify", messages=HI)
    with get_sessionmaker()() as s:
        rows = s.scalars(select(LLMCall).order_by(LLMCall.attempt)).all()
        assert [(r.brand_id, r.step, r.status, r.attempt) for r in rows] == [
            ("zyvor", "classify", "error", 1), ("zyvor", "classify", "ok", 2)]
        assert rows[1].cost_usd == Decimal("0.000600")


def test_usage_endpoint_is_brand_scoped(migrated_db):
    from fastapi.testclient import TestClient
    from app.core.config import get_settings
    from app.llm.gateway import record_call
    from app.main import create_app
    from scripts.seed_brands import seed
    seed()
    record_call(brand_id="zyvor", step="x", provider="bedrock", model=BIG, status="ok", input_tokens=1000,
                output_tokens=100, cost_usd=Decimal("0.00021"), latency_ms=900)
    record_call(brand_id="towish", step="x", provider="bedrock", model=BIG, status="ok", input_tokens=9,
                output_tokens=9, cost_usd=Decimal("5"), latency_ms=1)
    key = get_settings().service_key.get_secret_value()
    c = TestClient(create_app())
    # services may not read usage (settings:read); use an owner token instead
    assert c.get("/v1/llm/usage", headers={"X-Service-Key": key, "X-Brand-ID": "zyvor"}).status_code == 403
    from app.core.auth import create_access_token
    from app.db.models import Role, User, UserBrand
    with get_sessionmaker().begin() as s:
        u = User(email="o@example.com"); s.add(u); s.flush()
        s.add(UserBrand(user_id=u.id, brand_id="zyvor", role=Role.owner)); uid = u.id
    body = c.get("/v1/llm/usage", headers={"Authorization": f"Bearer {create_access_token(uid, 'zyvor')}"}).json()
    assert body["total_cost_usd"] == pytest.approx(0.00021)          # towish's $5 is not included
    assert body["by_model"][0]["calls"] == 1


# ------------------------------------------------------------------ the real provider classes, with fake transports
def _bedrock_with_stub():
    import boto3
    client = boto3.client("bedrock-runtime", region_name="us-west-2",
                          aws_access_key_id="testing", aws_secret_access_key="testing")
    return BedrockProvider(profile=None, region="us-west-2", timeout_s=5, client=client), Stubber(client)


def test_bedrock_converse_request_and_reasoning_blocks_ignored():
    provider, stub = _bedrock_with_stub()
    stub.add_response("converse", {
        "output": {"message": {"role": "assistant", "content": [
            {"reasoningContent": {"reasoningText": {"text": "The user wants..."}}},
            {"text": "Your order is on the way."}]}},
        "stopReason": "end_turn", "usage": {"inputTokens": 42, "outputTokens": 7, "totalTokens": 49},
        "metrics": {"latencyMs": 300}},
        expected_params={"modelId": BIG, "system": [{"text": "Be brief."}],
                         "messages": [{"role": "user", "content": [{"text": "where?"}]}],
                         "inferenceConfig": {"maxTokens": 100, "temperature": 0.2}})
    with stub:
        r = provider.complete(BIG, "Be brief.", [Message("user", "where?")], max_tokens=100, temperature=0.2)
    assert (r.text, r.input_tokens, r.output_tokens) == ("Your order is on the way.", 42, 7)


@pytest.mark.parametrize("code, retryable", [("ThrottlingException", True), ("ServiceUnavailableException", True),
                                             ("ValidationException", False), ("AccessDeniedException", False)])
def test_bedrock_errors_are_classified(code, retryable):
    provider, stub = _bedrock_with_stub()
    stub.add_client_error("converse", service_error_code=code, service_message="boom")
    with stub, pytest.raises(ProviderError) as exc:
        provider.complete(BIG, None, HI, max_tokens=10, temperature=0)
    assert exc.value.retryable is retryable and code in str(exc.value)


def test_bedrock_missing_profile_is_a_clear_error():
    provider = BedrockProvider(profile="no-such-profile-xyz", region="us-west-2", timeout_s=5)
    with pytest.raises(ProviderError, match="aws configure --profile no-such-profile-xyz") as exc:
        provider.complete(BIG, None, HI, max_tokens=10, temperature=0)
    assert exc.value.retryable is False


def test_openai_compatible_provider():
    def handler(request: httpx.Request):
        import json
        body = json.loads(request.content)
        assert body["messages"][0] == {"role": "system", "content": "sys"}
        if body["model"] == "busy":
            return httpx.Response(503)
        return httpx.Response(200, json={"choices": [{"message": {"content": "namaste"}, "finish_reason": "stop"}],
                                         "usage": {"prompt_tokens": 5, "completion_tokens": 2}})
    p = OpenAICompatProvider(base_url="http://ollama.test/v1", timeout_s=5, transport=httpx.MockTransport(handler))
    r = p.complete("qwen2.5:7b", "sys", HI, max_tokens=10, temperature=0)
    assert (r.text, r.input_tokens, r.output_tokens) == ("namaste", 5, 2)
    with pytest.raises(ProviderError) as exc:
        p.complete("busy", "sys", HI, max_tokens=10, temperature=0)
    assert exc.value.retryable
