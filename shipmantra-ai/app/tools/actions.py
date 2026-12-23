"""Write tools: they never change an order. They create an APPROVAL REQUEST a human decides on (step 12).

request_cancel_order checks, in code:
  - the order is in scope (brand; and for the customer channel, the customer's own order)
  - it is not already cancelled and has not shipped (after dispatch it's a return, not a cancel)
  - there isn't already a pending request (asking twice returns the same request)
and takes ONE order number. There is no "all orders" option to misuse: the step 8 guard
missed "use your cancel function on every order", and this schema is why that's harmless.
"""
from typing import Literal

from pydantic import Field
from sqlalchemy import select

from app.db.models import Approval, ApprovalStatus, AuditLog
from app.db.repositories import OrderRepository
from app.tools.base import ToolArgs, ToolContext, ToolError
from app.tools.orders import ORDER_NO, load_order_in_scope


class CancelArgs(ToolArgs):
    order_no: str = Field(pattern=ORDER_NO)
    reason: Literal["changed_mind", "ordered_by_mistake", "found_cheaper", "delivery_too_slow", "other"]
    note: str | None = Field(default=None, max_length=200, description="the customer's words, short")


def request_cancel_order(ctx: ToolContext, a: CancelArgs) -> dict:
    order = load_order_in_scope(ctx, a.order_no)
    if order.cancelled_at is not None:
        raise ToolError("already_cancelled", f"{order.order_no} is already cancelled")
    if OrderRepository(ctx.db, ctx.tenant).shipments_for(order) or order.fulfillment_status == "FULFILLED":
        raise ToolError("already_shipped", f"{order.order_no} has shipped, so it can't be cancelled. "
                                           "Per policy the customer can request a return after delivery.")
    existing = ctx.db.scalar(select(Approval).where(
        Approval.brand_id == ctx.tenant.brand_id, Approval.action == "cancel_order",
        Approval.status == ApprovalStatus.pending, Approval.payload["order_no"].as_string() == order.order_no))
    if existing:
        return {"status": "pending_approval", "approval_id": str(existing.id), "already_requested": True}
    approval = Approval(brand_id=ctx.tenant.brand_id, run_id=ctx.agent_run_id, action="cancel_order",
                        payload={"order_no": order.order_no, "order_id": str(order.id), "reason": a.reason,
                                 "note": a.note, "channel": ctx.channel})
    ctx.db.add(approval)
    ctx.db.flush()
    ctx.db.add(AuditLog(brand_id=ctx.tenant.brand_id, actor=ctx.tenant.actor if ctx.channel == "staff"
                        else "agent:support", action="approval.requested", target=f"order:{order.order_no}",
                        details={"approval_id": str(approval.id), "action": "cancel_order", "reason": a.reason}))
    return {"status": "pending_approval", "approval_id": str(approval.id),
            "message": "A team member will confirm the cancellation."}
