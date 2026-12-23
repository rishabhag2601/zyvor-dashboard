"""Metric tools for the admin chat: fixed, tested aggregations instead of letting the model write SQL.

Why not text-to-SQL? A generated query can be wrong in ways that look right (wrong join, wrong
denominator), can forget the brand filter, and can be slow or destructive. A metric tool has
one definition, written and tested once, always brand-scoped. The model only picks WHICH
metric and the allowed parameters (a Literal list, a bounded number of days).

Definitions (written down because they're easy to get wrong):
  RTO rate = rto / (delivered + rto + lost), over shipments whose ORDER was placed in the window.
             In-transit shipments are excluded: they haven't finished, so counting them would
             make recent weeks look better than they are.
"""
from datetime import datetime, timedelta, timezone
from typing import Literal

from pydantic import Field
from sqlalchemy import case, func, select

from app.db.models import Order, Shipment
from app.tools.base import ToolArgs, ToolContext

FINISHED = ("delivered", "rto", "lost")


def _since(days: int) -> datetime:
    return datetime.now(timezone.utc) - timedelta(days=days)


class RtoArgs(ToolArgs):
    group_by: Literal["courier", "city", "payment_type"]
    days: int = Field(default=30, ge=1, le=180, description="orders placed in the last N days")
    min_shipments: int = Field(default=10, ge=1, le=1000, description="hide groups smaller than this")


def rto_rate(ctx: ToolContext, a: RtoArgs) -> dict:
    col = {"courier": Shipment.courier, "city": Order.shipping_city, "payment_type": Shipment.payment_type}[a.group_by]
    rto = func.sum(case((Shipment.status == "rto", 1), else_=0))
    finished = func.count()
    q = (select(col, finished, rto)
         .join(Order, Shipment.order_id == Order.id)
         .where(Shipment.brand_id == ctx.tenant.brand_id, Order.brand_id == ctx.tenant.brand_id,
                Shipment.status.in_(FINISHED), Order.ordered_at >= _since(a.days))
         .group_by(col))
    rows = [{"group": g or "unknown", "finished_shipments": n, "rto": int(r or 0), "rto_rate": round((r or 0) / n, 4)}
            for g, n, r in ctx.db.execute(q) if n >= a.min_shipments]
    rows.sort(key=lambda x: x["rto_rate"], reverse=True)
    total_n = sum(x["finished_shipments"] for x in rows)
    return {"metric": "rto_rate", "group_by": a.group_by, "days": a.days,
            "definition": "rto / (delivered + rto + lost); in-transit excluded",
            "overall_rto_rate": round(sum(x["rto"] for x in rows) / total_n, 4) if total_n else None,
            "rows": rows[:25]}


class OrdersSummaryArgs(ToolArgs):
    # no "payment_type": orders don't store it, and guessing COD from "PENDING" mislabels delivered COD
    # orders (they become PAID). COD vs prepaid lives on shipments: use rto_rate(group_by="payment_type").
    group_by: Literal["day", "financial_status"] = "day"
    days: int = Field(default=7, ge=1, le=90)


def orders_summary(ctx: ToolContext, a: OrdersSummaryArgs) -> dict:
    key = func.date(Order.ordered_at) if a.group_by == "day" else Order.financial_status
    q = (select(key, func.count(), func.sum(Order.total_amount),
                func.sum(case((Order.cancelled_at.is_not(None), 1), else_=0)))
         .where(Order.brand_id == ctx.tenant.brand_id, Order.ordered_at >= _since(a.days))
         .group_by(key).order_by(key))
    rows = [{"group": str(k), "orders": n, "revenue_inr": str(round(rev or 0, 2)), "cancelled": int(c or 0)}
            for k, n, rev, c in ctx.db.execute(q)]
    return {"metric": "orders_summary", "group_by": a.group_by, "days": a.days, "rows": rows[:90],
            "note": "revenue is order value incl. cancelled and COD not yet collected"}


class OpenNdrArgs(ToolArgs):
    limit: int = Field(default=10, ge=1, le=25)


def open_ndr(ctx: ToolContext, a: OpenNdrArgs) -> dict:
    q = (select(Shipment.order_no, Shipment.courier, Order.shipping_city, Shipment.status_updated_at)
         .join(Order, Shipment.order_id == Order.id)
         .where(Shipment.brand_id == ctx.tenant.brand_id, Shipment.status == "ndr")
         .order_by(Shipment.status_updated_at))
    rows = ctx.db.execute(q).all()
    now = datetime.now(timezone.utc)
    def age(ts):
        if ts is None:
            return None
        ts = ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)
        return (now - ts).days
    return {"metric": "open_ndr", "total": len(rows),
            "oldest_first": [{"order_no": o, "courier": c, "city": city, "days_in_ndr": age(ts)}
                             for o, c, city, ts in rows[: a.limit]]}
