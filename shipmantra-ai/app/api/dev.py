"""Local-only tools for trying the support bot in a browser: http://localhost:8000/dev/chat

Mounted ONLY when APP_ENV=local (see app/main.py). No authentication on purpose, so it must never
be reachable outside your machine; a test checks it isn't mounted in production.
"""
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.agents.runner import SupportRunner, for_customer, get_support_runner
from app.db.models import Brand, Order, Shipment, SupportCase
from app.db.session import get_sessionmaker
from app.guards.limits import customer_hash
from app.tools.orders import payment_type

router = APIRouter(prefix="/dev", tags=["dev (local only)"])
PAGE = Path(__file__).resolve().parents[1] / "static" / "dev_chat.html"
INTENTS = ["where_is_my_order", "cancel_order", "return_or_refund", "product_question", "policy_question",
           "complaint", "greeting", "other"]


@router.get("/chat", include_in_schema=False)
def chat_page():
    return FileResponse(PAGE, media_type="text/html")


@router.get("/brands")
def brands():
    with get_sessionmaker()() as s:
        return [{"id": b.id, "name": b.name, "auto_send_intents": (b.config or {}).get("auto_send_intents", []),
                 "intents": INTENTS} for b in s.scalars(select(Brand).where(Brand.active).order_by(Brand.id))]


@router.get("/customers")
def customers(brand: str, limit: int = 8):
    """A mix of sample customers: unshipped, in transit, delivered, RTO, cancelled."""
    out, seen = [], set()
    with get_sessionmaker()() as s:
        def take(q):
            for o in s.scalars(q.limit(3)):
                if o.phone in seen or len(out) >= limit:
                    continue
                seen.add(o.phone)
                orders = s.scalars(select(Order).where(Order.brand_id == brand, Order.phone == o.phone)
                                   .order_by(Order.ordered_at.desc())).all()
                out.append({"phone": o.phone, "name": o.customer_name, "city": o.shipping_city, "orders": [
                    {"order_no": x.order_no, "status": _status(s, x), "payment_type": payment_type(x, x.shipments),
                     "total": str(x.total_amount)} for x in orders]})
        base = select(Order).where(Order.brand_id == brand).order_by(Order.ordered_at.desc())
        take(base.where(Order.fulfillment_status == "UNFULFILLED", Order.cancelled_at.is_(None)))
        for status in ("in_transit", "ndr", "delivered", "rto"):
            take(base.join(Shipment, Shipment.order_id == Order.id).where(Shipment.status == status))
        take(base.where(Order.cancelled_at.is_not(None)))
    return out


def _status(s, o: Order) -> str:
    if o.cancelled_at:
        return "cancelled"
    return o.shipments[0].status if o.shipments else "not shipped"


class AutoIn(BaseModel):
    brand: str
    auto_send_intents: list[str]


@router.post("/settings")
def set_auto(body: AutoIn):
    with get_sessionmaker().begin() as s:
        b = s.get(Brand, body.brand)
        if b is None:
            raise HTTPException(404, "brand not found")
        b.config = {**(b.config or {}), "auto_send_intents": [i for i in body.auto_send_intents if i in INTENTS]}
        return {"auto_send_intents": b.config["auto_send_intents"]}


class ChatIn(BaseModel):
    brand: str
    customer_phone: str
    text: str = Field(min_length=1, max_length=4000)


@router.post("/chat")
def chat(body: ChatIn, runner: Annotated[SupportRunner, Depends(get_support_runner)]):
    r = runner.handle(brand_id=body.brand, customer_phone=body.customer_phone, text=body.text)
    return r.__dict__


class CaseIn(BaseModel):
    brand: str
    customer_phone: str
    case_id: str


@router.post("/approve")
def approve(body: CaseIn, runner: Annotated[SupportRunner, Depends(get_support_runner)]):
    """Play the human reviewer: send a held draft as it is. (Step 12 builds the real approval flow.)"""
    import uuid
    with get_sessionmaker().begin() as s:
        case = s.get(SupportCase, uuid.UUID(body.case_id))
        if case is None or case.brand_id != body.brand or not case.draft:
            raise HTTPException(404, "case not found")
        thread = f"support:{body.brand}:{customer_hash(body.brand, body.customer_phone)}"
        reply = for_customer(case.draft, runner.vault_store.load(thread))
        case.sent_body = case.draft
        return {"reply": reply}


class ResetIn(BaseModel):
    brand: str
    customer_phone: str


@router.post("/reset")
def reset(body: ResetIn, runner: Annotated[SupportRunner, Depends(get_support_runner)]):
    """Start a fresh conversation: forget the graph history, the PII vault and the rate-limit counters."""
    h = customer_hash(body.brand, body.customer_phone)
    thread = f"support:{body.brand}:{h}"
    if hasattr(runner.checkpointer, "delete_thread"):
        runner.checkpointer.delete_thread(thread)
    store = runner.vault_store
    if hasattr(store, "r"):
        store.r.delete(f"vault:{thread}")
        for key in store.r.scan_iter(f"guard:{body.brand}:{h}:*"):
            store.r.delete(key)
    elif hasattr(store, "data"):
        store.data.pop(thread, None)
    limiter = getattr(runner.guard, "limiter", None)
    if limiter is not None and hasattr(limiter.c, "data"):
        for key in [k for k in limiter.c.data if k.startswith(f"guard:{body.brand}:{h}:")]:
            limiter.c.data.pop(key)
    return {"reset": thread}


@router.get("/stats")
def stats(brand: str):
    with get_sessionmaker()() as s:
        rows = s.execute(select(SupportCase.auto_sent, func.count()).where(SupportCase.brand_id == brand)
                         .group_by(SupportCase.auto_sent)).all()
    return {"auto_sent": sum(n for a, n in rows if a), "held_or_handoff": sum(n for a, n in rows if not a)}
