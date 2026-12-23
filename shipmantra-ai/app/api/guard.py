"""POST /v1/guard/input: run the input guard on one message and see the decision.

The WhatsApp webhook (step 12) calls the guard directly in code; this endpoint
lets you test it by hand and lets the dashboard show why a message was held.
The response never contains the original personal data, only placeholder names.
"""
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.core.auth import Permission, TenantContext, require
from app.guards.input_guard import InputGuard, get_input_guard

router = APIRouter(prefix="/v1/guard", tags=["guard"])


class GuardIn(BaseModel):
    customer: str = Field(min_length=3, max_length=64, description="customer phone or id")
    text: str = Field(min_length=1, max_length=20_000)


class GuardOut(BaseModel):
    action: str
    text: str
    flags: list[str]
    placeholders: list[str]
    rule_score: float
    llm_category: str | None
    truncated: bool


@router.post("/input", response_model=GuardOut)
def check_input(body: GuardIn, guard: Annotated[InputGuard, Depends(get_input_guard)],
                tenant: Annotated[TenantContext, Depends(require(Permission.ORDERS_READ))]):
    r = guard.check(tenant, customer=body.customer, text=body.text)
    return GuardOut(action=r.action, text=r.text, flags=r.flags, placeholders=r.vault.placeholders,
                    rule_score=r.rule_score, llm_category=r.llm_category, truncated=r.truncated)
