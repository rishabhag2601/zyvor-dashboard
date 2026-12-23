"""Call the REAL Bedrock model once through the gateway, to check your AWS setup.

    python -m scripts.llm_smoke

Needs: aws configure --profile shipmantra, Bedrock model access for gpt-oss in us-west-2,
and the database (for the llm_calls row). Costs a fraction of a cent.
"""
from typing import Literal

from pydantic import BaseModel

from app.core.auth import TenantContext
from app.llm.gateway import get_gateway
from app.llm.types import LLMUnavailable, Message


class Intent(BaseModel):
    # Literal puts the allowed values INTO the JSON schema the model sees, and Pydantic
    # rejects anything else. (With plain `str` the model answered language="Hindi".)
    intent: Literal["where_is_my_order", "return_request", "cancel", "other"]
    language: Literal["en", "hi", "hinglish"]
    confidence: float


if __name__ == "__main__":
    tenant = TenantContext(brand_id="zyvor", role="service", user_id=None, auth_type="service")
    try:
        r = get_gateway().complete(
            tenant, step="classify", schema=Intent, max_tokens=800,
            system="Classify the customer's WhatsApp message for a jewellery brand. "
                   "intent is one of: where_is_my_order, return_request, cancel, other.",
            messages=[Message("user", "bhai mera order kab aayega? 4 din ho gaye")])
    except LLMUnavailable as exc:
        raise SystemExit(f"FAILED: {exc}")
    print("parsed :", r.parsed)
    print(f"model  : {r.provider}:{r.model}  (fallback used: {r.fallback_used}, provider calls: {r.attempts})")
    print(f"tokens : {r.input_tokens} in / {r.output_tokens} out   cost: ${r.cost_usd:.6f}   {r.latency_ms} ms")
