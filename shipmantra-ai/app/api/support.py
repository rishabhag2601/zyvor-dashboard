"""POST /v1/support/simulate: send a message AS a customer of your brand and see what the agent does.

For owners and managers while building and testing. The real WhatsApp webhook (step 12) calls the
same SupportRunner. Nothing is actually sent to anyone from here.
"""
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.agents.runner import SupportRunner, get_support_runner
from app.core.auth import Permission, TenantContext, require

router = APIRouter(prefix="/v1/support", tags=["support"])


class SimulateIn(BaseModel):
    customer_phone: str = Field(min_length=8, max_length=20)
    text: str = Field(min_length=1, max_length=4000)


@router.post("/simulate")
def simulate(body: SimulateIn, runner: Annotated[SupportRunner, Depends(get_support_runner)],
             tenant: Annotated[TenantContext, Depends(require(Permission.SETTINGS_READ))]):
    return runner.handle(brand_id=tenant.brand_id, customer_phone=body.customer_phone, text=body.text).__dict__
