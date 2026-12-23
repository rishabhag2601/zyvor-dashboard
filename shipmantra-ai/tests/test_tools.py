"""Step 9: tools. Each test is one way a model (or an attacker steering it) could misuse a tool."""
import json
import uuid
from decimal import Decimal

import pytest
from sqlalchemy import case, func, select

from app.core.auth import TenantContext
from app.db.models import AgentRun, Approval, AuditLog, Order, Shipment, ToolCall
from app.db.session import get_sessionmaker
from app.guards.pii import PiiVault
from app.tools.base import ToolContext, ToolRegistry, record_tool_call
from app.tools.registry import ALL, PROFILES, registry_for

SVC = lambda b="zyvor": TenantContext(brand_id=b, role="service", user_id=None, auth_type="service")
STAFF = lambda role, b="zyvor": TenantContext(brand_id=b, role=role, user_id=uuid.uuid4(), auth_type="user")


@pytest.fixture
def data(migrated_db):
    from scripts.generate_sample_data import generate
    from scripts.seed_brands import seed
    seed()
    generate(orders_per_brand=300)
    s = get_sessionmaker()()
    unshipped = s.scalar(select(Order).where(Order.brand_id == "zyvor", Order.fulfillment_status == "UNFULFILLED")
                         .order_by(Order.order_no))
    shipped = s.scalar(select(Order).join(Shipment, Shipment.order_id == Order.id)
                       .where(Order.brand_id == "zyvor").order_by(Order.order_no))
    other = s.scalar(select(Order).where(Order.brand_id == "zyvor", Order.phone != unshipped.phone).order_by(Order.order_no))
    run = AgentRun(brand_id="zyvor", workflow="support_graph"); s.add(run); s.commit()
    yield {"s": s, "unshipped": unshipped, "shipped": shipped, "other": other, "run": run.id}
    s.close()


def ctx(d, *, channel="customer", tenant=None, phone=None, run=None):
    return ToolContext(tenant=tenant or SVC(), db=d["s"], channel=channel, vault=PiiVault(),
                       customer_phone=phone if channel == "customer" else None, agent_run_id=run)


def run(d, profile, name, args, **kw):
    rows = []
    out = ToolRegistry([ALL[n] for n in PROFILES[profile]], recorder=lambda **r: rows.append(r)).execute(
        ctx(d, **kw), name, args)
    return out, rows


# ------------------------------------------------------------------ what the model is told
def test_no_tool_schema_has_a_brand_or_customer_phone_argument():
    for profile in PROFILES:
        for spec in registry_for(profile).specs():
            props = spec["toolSpec"]["inputSchema"]["json"].get("properties", {})
            assert not {"brand", "brand_id", "tenant"} & set(props), spec["toolSpec"]["name"]
    my = {s["toolSpec"]["name"]: s for s in registry_for("support").specs()}["my_orders"]
    assert "phone" not in my["toolSpec"]["inputSchema"]["json"].get("properties", {})


def test_profiles_expose_different_tools():
    support = {s["toolSpec"]["name"] for s in registry_for("support").specs()}
    admin = {s["toolSpec"]["name"] for s in registry_for("admin").specs()}
    assert "rto_rate" not in support and "find_orders" not in support and "my_orders" not in admin


# ------------------------------------------------------------------ the execute() checks
def test_unknown_or_out_of_profile_tool_is_refused(data):
    out, rows = run(data, "support", "rto_rate", {"group_by": "courier"}, phone=data["unshipped"].phone)
    assert (out.ok, out.error) == (False, "unknown_tool") and rows[0]["status"] == "error"


@pytest.mark.parametrize("args, problem", [
    ({"order_no": "ZY1001", "brand_id": "towish"}, "brand_id"),       # extra field: forbidden, not ignored
    ({"order_no": "ZY1001; DROP TABLE orders"}, "order_no"),           # pattern check
    ({}, "order_no"),
])
def test_invalid_arguments_come_back_as_data_the_model_can_fix(data, args, problem):
    out, _ = run(data, "support", "get_order", args, phone=data["unshipped"].phone)
    assert out.error == "invalid_arguments" and problem in out.message
    assert json.loads(out.for_model())["ok"] is False


def test_role_permission_and_channel_are_enforced(data):
    out, _ = run(data, "admin", "rto_rate", {"group_by": "courier"}, channel="staff", tenant=STAFF("support"))
    assert out.error == "forbidden"                                    # support staff can't read metrics
    out, _ = run(data, "admin", "rto_rate", {"group_by": "courier"}, channel="staff", tenant=STAFF("manager"))
    assert out.ok


# ------------------------------------------------------------------ customer binding
def test_customer_sees_own_orders_only(data):
    mine = data["unshipped"]
    out, _ = run(data, "support", "my_orders", {}, phone=mine.phone)
    assert out.ok and mine.order_no in [o["order_no"] for o in out.data["orders"]]
    out, _ = run(data, "support", "get_order", {"order_no": data["other"].order_no}, phone=mine.phone)
    assert out.error == "order_not_found"                              # someone else's order looks missing
    out, _ = run(data, "support", "get_order", {"order_no": "ZY999999"}, phone=mine.phone)
    assert out.error == "order_not_found"


def test_customer_cannot_see_another_brands_order(data):
    s = data["s"]
    tw = s.scalar(select(Order).where(Order.brand_id == "towish").order_by(Order.order_no))
    out, _ = run(data, "support", "get_order", {"order_no": tw.order_no}, phone=tw.phone)   # right phone, wrong brand
    assert out.error == "order_not_found"


def test_results_hide_personal_data_and_restore_placeholders_in_args(data):
    o = data["shipped"]
    vault = PiiVault()
    placeholder = vault.redact(o.phone)                                # what the model saw earlier in the chat
    reg = ToolRegistry([ALL["find_orders"]], recorder=lambda **r: None)
    c = ToolContext(tenant=STAFF("owner"), db=data["s"], channel="staff", vault=vault)
    out = reg.execute(c, "find_orders", {"phone": placeholder})
    assert out.ok and out.data["count"] >= 1                           # the real number was used for the query
    text = out.for_model()
    digits = "".join(ch for ch in o.phone if ch.isdigit())[-10:]
    assert digits not in text.replace(" ", "") and placeholder in text # ...but the model only sees <PHONE_1>
    assert "@example.com" not in text                                  # customer emails never returned at all


def test_customer_channel_never_gets_internal_documents(data):
    class FakeRetriever:
        def retrieve(self, tenant, query, *, audiences):
            self.audiences = audiences
            from app.rag.retriever import RetrievalResult
            return RetrievalResult(query, False, "low_relevance")
    fr = FakeRetriever()
    c = ctx(data, phone=data["unshipped"].phone)
    c.retriever = fr
    out = registry_for("support").execute(c, "search_policies", {"query": "goodwill credit limits"})
    assert fr.audiences == ["customer"] and out.data["answerable"] is False
    c2 = ctx(data, channel="staff", tenant=STAFF("owner")); c2.retriever = fr
    registry_for("admin").execute(c2, "search_policies", {"query": "goodwill credit limits"})
    assert fr.audiences == ["customer", "admin"]


# ------------------------------------------------------------------ metrics are correct
def test_rto_rate_matches_a_hand_written_query_and_excludes_in_transit(data):
    out, _ = run(data, "admin", "rto_rate", {"group_by": "courier", "days": 180, "min_shipments": 1},
                 channel="staff", tenant=STAFF("owner"))
    got = {r["group"]: r for r in out.data["rows"]}
    s = data["s"]
    from datetime import datetime, timedelta, timezone
    since = datetime.now(timezone.utc) - timedelta(days=180)          # same window as the tool
    expected = dict(s.execute(
        select(Shipment.courier, func.avg(case((Shipment.status == "rto", 1.0), else_=0.0)))
        .join(Order, Shipment.order_id == Order.id)
        .where(Shipment.brand_id == "zyvor", Shipment.status.in_(["delivered", "rto", "lost"]),
               Order.ordered_at >= since)
        .group_by(Shipment.courier)).all())
    for courier, rate in expected.items():
        assert got[courier]["rto_rate"] == pytest.approx(rate, abs=1e-4)
    rates = [r["rto_rate"] for r in out.data["rows"]]
    assert rates == sorted(rates, reverse=True)


def test_metrics_are_brand_scoped(data):
    z, _ = run(data, "admin", "orders_summary", {"group_by": "financial_status", "days": 90}, channel="staff",
               tenant=STAFF("owner"))
    t, _ = run(data, "admin", "orders_summary", {"group_by": "financial_status", "days": 90}, channel="staff",
               tenant=STAFF("owner", "towish"))
    zs = data["s"].scalar(select(func.count()).select_from(Order).where(Order.brand_id == "zyvor")) 
    assert sum(r["orders"] for r in z.data["rows"]) <= zs and z.data["rows"] != t.data["rows"]


def test_open_ndr_lists_only_ndr(data):
    out, _ = run(data, "admin", "open_ndr", {"limit": 25}, channel="staff", tenant=STAFF("manager"))
    n = data["s"].scalar(select(func.count()).select_from(Shipment).where(Shipment.brand_id == "zyvor",
                                                                          Shipment.status == "ndr"))
    assert out.data["total"] == n


# ------------------------------------------------------------------ write tool: approval only
def test_cancel_creates_one_pending_approval_and_never_cancels(data):
    o = data["unshipped"]
    args = {"order_no": o.order_no, "reason": "changed_mind", "note": "galti se order ho gaya"}
    out, rows = run(data, "support", "request_cancel_order", args, phone=o.phone, run=data["run"])
    assert out.ok and out.data["status"] == "pending_approval"
    again, _ = run(data, "support", "request_cancel_order", args, phone=o.phone, run=data["run"])
    assert again.data["already_requested"] and again.data["approval_id"] == out.data["approval_id"]
    data["s"].commit()
    with get_sessionmaker()() as s:
        assert s.scalar(select(func.count()).select_from(Approval)) == 1
        assert s.get(Order, o.id).cancelled_at is None                # nothing was actually cancelled
        assert s.scalar(select(AuditLog).where(AuditLog.action == "approval.requested")).actor == "agent:support"


def test_cancel_rules(data):
    run_id = data["run"]
    out, _ = run(data, "support", "request_cancel_order",
                 {"order_no": data["shipped"].order_no, "reason": "other"}, phone=data["shipped"].phone, run=run_id)
    assert out.error == "already_shipped" and "return" in out.message
    out, _ = run(data, "support", "request_cancel_order",
                 {"order_no": data["unshipped"].order_no, "reason": "other"}, phone=data["unshipped"].phone)
    assert out.error == "forbidden"                                    # no agent run -> no writes
    out, _ = run(data, "support", "request_cancel_order",
                 {"order_no": data["other"].order_no, "reason": "other"}, phone=data["unshipped"].phone, run=run_id)
    assert out.error == "order_not_found"                              # can't cancel someone else's order
    out, _ = run(data, "support", "request_cancel_order",
                 {"order_no": "all", "reason": "other"}, phone=data["unshipped"].phone, run=run_id)
    assert out.error == "invalid_arguments"                            # "every order" is not expressible


# ------------------------------------------------------------------ recording and size
def test_every_call_is_recorded_with_redacted_args(data):
    reg = ToolRegistry([ALL["find_orders"]], recorder=record_tool_call)
    o = data["shipped"]
    reg.execute(ToolContext(tenant=STAFF("owner"), db=data["s"], channel="staff"), "find_orders", {"phone": o.phone})
    reg.execute(ToolContext(tenant=STAFF("owner"), db=data["s"], channel="staff"), "find_orders", {"oops": 1})
    with get_sessionmaker()() as s:
        calls = s.scalars(select(ToolCall).order_by(ToolCall.created_at)).all()
        assert [(c.status, c.error_code) for c in calls] == [("ok", None), ("error", "invalid_arguments")]
        assert calls[0].args == {"phone": "<PHONE_1>"} and calls[0].channel == "staff"


def test_nested_models_are_redacted_too():
    """Regression (found in step 9): a Pydantic model inside a dict skipped redaction."""
    from pydantic import BaseModel
    from app.tools.base import _to_jsonable, _walk
    class V(BaseModel):
        phone: str
    vault = PiiVault()
    data = _walk(_to_jsonable({"orders": [V(phone="+91 98765 43210")]}), vault.redact)
    assert data == {"orders": [{"phone": "<PHONE_1>"}]}


def test_large_results_are_capped(data):
    import app.tools.base as base
    old, base.MAX_RESULT_CHARS = base.MAX_RESULT_CHARS, 800
    try:
        out, _ = run(data, "admin", "rto_rate", {"group_by": "city", "days": 180, "min_shipments": 1},
                     channel="staff", tenant=STAFF("owner"))
        assert out.truncated and len(out.for_model()) < 1100
    finally:
        base.MAX_RESULT_CHARS = old


def test_orders_state_payment_type_so_the_model_never_guesses(data):
    """Found in step 11: the first real draft assumed 'prepaid' because the tool only said 'PENDING'."""
    out, _ = run(data, "support", "get_order", {"order_no": data["unshipped"].order_no}, phone=data["unshipped"].phone)
    expected = {"PENDING": "COD", "PAID": "PREPAID"}[data["unshipped"].financial_status]
    assert out.data["payment_type"] == expected
    shipped, _ = run(data, "support", "get_order", {"order_no": data["shipped"].order_no}, phone=data["shipped"].phone)
    assert shipped.data["payment_type"] == shipped.data["shipments"][0]["payment_type"]   # courier record wins
