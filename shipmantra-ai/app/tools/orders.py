"""Order and shipment tools.

Customer channel: the customer is the verified WhatsApp number in ToolContext.customer_phone.
`my_orders` has NO phone argument at all, and `get_order` / `track_shipment` only return an order
if it belongs to that number. Asking for someone else's order looks exactly like a missing order.
Staff channel: staff can look orders up by number, phone or name (their role allows orders:read).
"""
import re
from datetime import datetime
from decimal import Decimal

from pydantic import BaseModel, Field
from sqlalchemy import select

from app.db.models import Order, Shipment
from app.db.repositories import OrderRepository
from app.tools.base import ToolArgs, ToolContext, ToolError

ORDER_NO = r"^#?[A-Za-z]{0,4}\d{1,10}$"


def _digits10(phone: str | None) -> str:
    d = re.sub(r"\D", "", phone or "")
    return d[-10:]


class ShipmentView(BaseModel):
    awb: str | None
    courier: str | None
    status: str
    payment_type: str | None
    expected_delivery: datetime | None
    last_update: datetime | None


class OrderView(BaseModel):
    order_no: str
    ordered_at: datetime | None
    total_amount: Decimal
    payment: str | None                  # financial status: PAID | PENDING | REFUNDED | VOIDED
    payment_type: str | None             # COD | PREPAID, stated so the model never has to guess
    fulfillment: str | None
    cancelled: bool
    city: str | None
    items: list[str]
    customer_name: str | None = None
    phone: str | None = None             # included for staff; the vault turns it into <PHONE_n> for the model
    shipments: list[ShipmentView] = []


def payment_type(o: Order, shipments: list[Shipment]) -> str | None:
    """The courier record is authoritative. Before shipping: Shopify marks COD orders "pending" until the cash
    is collected, and prepaid ones "paid". (After delivery a COD order is also "paid", hence shipments first.)"""
    for s in shipments:
        if s.payment_type:
            return s.payment_type
    return {"PENDING": "COD", "PAID": "PREPAID"}.get((o.financial_status or "").upper())


def _view(o: Order, shipments: list[Shipment], *, staff: bool) -> OrderView:
    return OrderView(
        order_no=o.order_no, ordered_at=o.ordered_at, total_amount=o.total_amount, payment=o.financial_status,
        payment_type=payment_type(o, shipments),
        fulfillment=o.fulfillment_status, cancelled=o.cancelled_at is not None, city=o.shipping_city,
        items=[f"{i.get('qty', 1)} x {i.get('title', i.get('sku', '?'))}" for i in (o.line_items or [])][:10],
        customer_name=o.customer_name if staff else None, phone=o.phone if staff else None,
        shipments=[ShipmentView(awb=s.awb, courier=s.courier, status=s.status, payment_type=s.payment_type,
                                expected_delivery=s.expected_delivery, last_update=s.status_updated_at)
                   for s in shipments])


def load_order_in_scope(ctx: ToolContext, order_no: str) -> Order:
    """The ONE place that decides whether this caller may see this order."""
    order = OrderRepository(ctx.db, ctx.tenant).get_by_order_no(order_no)          # brand-scoped
    if order is None:
        raise ToolError("order_not_found", f"No order {order_no} found")
    if ctx.channel == "customer":
        if not ctx.customer_phone or _digits10(order.phone) != _digits10(ctx.customer_phone):
            # someone else's order: identical answer to a missing one, so nothing leaks
            raise ToolError("order_not_found", f"No order {order_no} found for this customer")
    return order


# ------------------------------------------------------------------ my_orders (customer)
class MyOrdersArgs(ToolArgs):
    limit: int = Field(default=3, ge=1, le=5, description="how many recent orders")


def my_orders(ctx: ToolContext, a: MyOrdersArgs) -> dict:
    if not ctx.customer_phone:
        raise ToolError("no_customer", "The customer's phone number is not verified in this conversation")
    last10 = _digits10(ctx.customer_phone)
    candidates = ctx.db.scalars(
        select(Order).where(Order.brand_id == ctx.tenant.brand_id, Order.phone.like(f"%{last10[-4:]}"))
        .order_by(Order.ordered_at.desc()).limit(50)).all()
    mine = [o for o in candidates if _digits10(o.phone) == last10][: a.limit]
    repo = OrderRepository(ctx.db, ctx.tenant)
    return {"orders": [_view(o, repo.shipments_for(o), staff=False) for o in mine], "count": len(mine)}


# ------------------------------------------------------------------ find_orders (staff)
class FindOrdersArgs(ToolArgs):
    phone: str | None = Field(default=None, max_length=32, description="customer phone, any format")
    customer_name: str | None = Field(default=None, min_length=2, max_length=100)
    limit: int = Field(default=5, ge=1, le=20)


def find_orders(ctx: ToolContext, a: FindOrdersArgs) -> dict:
    if not a.phone and not a.customer_name:
        raise ToolError("invalid_arguments", "Give a phone or a customer_name")
    q = select(Order).where(Order.brand_id == ctx.tenant.brand_id)
    if a.customer_name:
        q = q.where(Order.customer_name.ilike(f"%{a.customer_name}%"))
    if a.phone:
        q = q.where(Order.phone.like(f"%{_digits10(a.phone)[-4:]}"))
    rows = ctx.db.scalars(q.order_by(Order.ordered_at.desc()).limit(200)).all()
    if a.phone:
        rows = [o for o in rows if _digits10(o.phone) == _digits10(a.phone)]
    repo = OrderRepository(ctx.db, ctx.tenant)
    return {"orders": [_view(o, repo.shipments_for(o), staff=True) for o in rows[: a.limit]], "count": len(rows)}


# ------------------------------------------------------------------ get_order / track_shipment (both)
class OrderNoArgs(ToolArgs):
    order_no: str = Field(pattern=ORDER_NO, description="order number like ZY1042 or #ZY1042")


def get_order(ctx: ToolContext, a: OrderNoArgs) -> OrderView:
    order = load_order_in_scope(ctx, a.order_no)
    return _view(order, OrderRepository(ctx.db, ctx.tenant).shipments_for(order), staff=ctx.channel == "staff")


def track_shipment(ctx: ToolContext, a: OrderNoArgs) -> dict:
    order = load_order_in_scope(ctx, a.order_no)
    shipments = OrderRepository(ctx.db, ctx.tenant).shipments_for(order)
    if not shipments:
        state = "cancelled" if order.cancelled_at else "not_shipped_yet"
        return {"order_no": order.order_no, "state": state, "shipments": []}
    return {"order_no": order.order_no, "state": "shipped",
            "shipments": [ShipmentView(awb=s.awb, courier=s.courier, status=s.status, payment_type=s.payment_type,
                                       expected_delivery=s.expected_delivery,
                                       last_update=s.status_updated_at).model_dump(mode="json") for s in shipments]}
