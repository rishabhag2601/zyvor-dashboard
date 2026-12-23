"""Tenant-scoped endpoints: who am I, my brand's orders, my brand's settings.

Notice what is missing: no route takes a brand in the URL or the body. The brand
always comes from the TenantContext built in app/core/auth.py. A query string
such as ?brand_id=towish is simply ignored.
"""
from datetime import datetime
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from app.core.auth import ROLE_PERMISSIONS, Permission, Tenant, TenantContext, require
from app.db.repositories import MAX_PAGE, BrandSettingsRepository, OrderRepository
from app.db.session import get_session

router = APIRouter(prefix="/v1", tags=["brand"])
DB = Annotated[Session, Depends(get_session)]


# ------------------------------------------------------------------ response models (what leaves the API)
class MeOut(BaseModel):
    brand_id: str
    role: str
    user_id: str | None
    auth_type: str
    permissions: list[str]


class ShipmentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    awb: str
    courier: str | None
    status: str | None
    payment_type: str | None
    expected_delivery: datetime | None


class OrderOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    order_no: str
    customer_name: str | None
    shipping_city: str | None
    total_amount: Decimal
    financial_status: str | None
    fulfillment_status: str | None
    ordered_at: datetime | None
    # phone and email are deliberately NOT returned in lists: send personal data only where needed


class OrderDetailOut(OrderOut):
    phone: str | None
    line_items: list
    shipments: list[ShipmentOut] = []


class OrderPage(BaseModel):
    items: list[OrderOut]
    total: int
    limit: int
    offset: int


class SettingsUpdate(BaseModel):
    """Only these keys can be changed, each with a type and a sane range."""
    model_config = ConfigDict(extra="forbid")          # unknown keys -> 422
    auto_send_intents: list[str] | None = None
    max_auto_replies_per_day: int | None = Field(default=None, ge=0, le=50)
    daily_llm_budget_usd: float | None = Field(default=None, ge=0, le=100)
    agents_enabled: bool | None = None


# ------------------------------------------------------------------ routes
@router.get("/me", response_model=MeOut)
def me(tenant: Tenant):
    return MeOut(brand_id=tenant.brand_id, role=tenant.role, auth_type=tenant.auth_type,
                 user_id=str(tenant.user_id) if tenant.user_id else None,
                 permissions=sorted(p.value for p in ROLE_PERMISSIONS[tenant.role]))


@router.get("/orders", response_model=OrderPage)
def list_orders(db: DB, tenant: Annotated[TenantContext, Depends(require(Permission.ORDERS_READ))],
                limit: int = Query(20, ge=1, le=MAX_PAGE), offset: int = Query(0, ge=0),
                financial_status: str | None = None):
    items, total = OrderRepository(db, tenant).page(limit=limit, offset=offset, financial_status=financial_status)
    return OrderPage(items=items, total=total, limit=limit, offset=offset)


@router.get("/orders/{order_no}", response_model=OrderDetailOut)
def get_order(order_no: str, db: DB,
              tenant: Annotated[TenantContext, Depends(require(Permission.ORDERS_READ))]):
    repo = OrderRepository(db, tenant)
    order = repo.get_by_order_no(order_no)
    if order is None:
        raise HTTPException(404, "Order not found")      # same answer for "missing" and "other brand's"
    out = OrderDetailOut.model_validate(order)
    out.shipments = [ShipmentOut.model_validate(s) for s in repo.shipments_for(order)]
    return out


@router.get("/brand/settings")
def read_settings(db: DB, tenant: Annotated[TenantContext, Depends(require(Permission.SETTINGS_READ))]):
    return {"brand_id": tenant.brand_id, "config": BrandSettingsRepository(db, tenant).get()}


@router.patch("/brand/settings")
def update_settings(body: SettingsUpdate, db: DB,
                    tenant: Annotated[TenantContext, Depends(require(Permission.SETTINGS_WRITE))]):
    changes = body.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(400, "Nothing to update")
    return {"brand_id": tenant.brand_id, "config": BrandSettingsRepository(db, tenant).update(changes)}
