"""Step 2 tests: migrations, constraints that protect data, seed and import."""
import sqlite3
import uuid
from decimal import Decimal

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import inspect, select
from sqlalchemy.exc import IntegrityError, StatementError

from app.db.models import Brand, Event, Order, Role, Shipment, User, UserBrand
from app.db.session import get_engine, get_sessionmaker, ping_database

EXPECTED_TABLES = {
    "brands", "users", "user_brands", "orders", "shipments", "documents", "events", "agent_runs",
    "support_cases", "approvals", "chat_sessions", "chat_messages", "audit_log", "eval_runs", "eval_results",
}


# ------------------------------------------------------------ migrations
def test_migrations_create_every_table(migrated_db):
    tables = set(inspect(get_engine()).get_table_names())
    assert EXPECTED_TABLES <= tables


def test_migrations_downgrade_cleanly(migrated_db):
    command.downgrade(Config("alembic.ini"), "base")
    tables = set(inspect(get_engine()).get_table_names()) - {"alembic_version"}
    assert tables == set()


def test_every_brand_table_requires_brand_id(migrated_db):
    insp = inspect(get_engine())
    for table in EXPECTED_TABLES - {"brands", "users", "eval_runs", "eval_results"}:
        cols = {c["name"]: c for c in insp.get_columns(table)}
        assert "brand_id" in cols, table
        if table != "eval_runs":
            assert cols["brand_id"]["nullable"] is False, table


# ------------------------------------------------------------ data protection
def _brand(session, bid="zyvor"):
    session.add(Brand(id=bid, name=bid.title(), config={}))
    session.flush()


def test_row_without_brand_is_rejected(session):
    session.add(Order(order_no="#1", total_amount=Decimal("10")))
    with pytest.raises(IntegrityError):
        session.flush()


def test_row_with_unknown_brand_is_rejected(session):
    session.add(Order(brand_id="ghost", order_no="#1", total_amount=Decimal("10")))
    with pytest.raises(IntegrityError):
        session.flush()


def test_duplicate_webhook_event_is_rejected(session):
    _brand(session)
    session.add(Event(brand_id="zyvor", type="whatsapp_message", external_id="wamid.1"))
    session.flush()
    session.add(Event(brand_id="zyvor", type="whatsapp_message", external_id="wamid.1"))
    with pytest.raises(IntegrityError):
        session.flush()


def test_same_external_id_in_another_brand_is_allowed(session):
    _brand(session, "zyvor"); _brand(session, "towish")
    session.add_all([Event(brand_id="zyvor", type="support_email", external_id="m-1"),
                     Event(brand_id="towish", type="support_email", external_id="m-1")])
    session.flush()


def test_money_keeps_exact_decimals(session):
    _brand(session)
    session.add(Order(brand_id="zyvor", order_no="#7", total_amount=Decimal("1299.10")))
    session.commit()
    o = session.scalar(select(Order).where(Order.order_no == "#7"))
    assert o.total_amount == Decimal("1299.10")


def test_invalid_role_is_rejected(session):
    _brand(session)
    u = User(email="a@b.com")
    session.add(u); session.flush()
    with pytest.raises((StatementError, LookupError, ValueError)):
        session.add(UserBrand(user_id=u.id, brand_id="zyvor", role="superadmin"))
        session.flush()


def test_valid_role_is_stored(session):
    _brand(session)
    u = User(email="owner@zyvor.fashion")
    session.add(u); session.flush()
    session.add(UserBrand(user_id=u.id, brand_id="zyvor", role=Role.owner)); session.flush()
    assert session.get(UserBrand, (u.id, "zyvor")).role is Role.owner


def test_ping_database(migrated_db):
    assert ping_database() is True


# ------------------------------------------------------------ seed
def test_seed_is_idempotent(migrated_db):
    from scripts.seed_brands import seed
    first, second = seed(), seed()
    assert first == ["created zyvor", "created towish", "created shukham"]
    assert second == ["updated zyvor", "updated towish", "updated shukham"]
    with get_sessionmaker()() as s:
        assert s.get(Brand, "zyvor").config["max_auto_replies_per_day"] == 3


# ------------------------------------------------------------ import
def _prisma_sqlite(path):
    """A tiny copy of the dashboard's Prisma tables with realistic messy rows."""
    con = sqlite3.connect(path)
    con.executescript("""
      CREATE TABLE "Order" (id TEXT, brand TEXT, name TEXT, createdAt INTEGER, customerName TEXT,
        totalPrice REAL, financialStatus TEXT, fulfillmentStatus TEXT, lineItemCount INTEGER, lineItems TEXT,
        phone TEXT, email TEXT, cancelledAt INTEGER);
      CREATE TABLE "Shipment" (id INTEGER, brand TEXT, provider TEXT, shopifyOrderName TEXT, awbNumber TEXT,
        status TEXT, courier TEXT, paymentType TEXT, codAmount REAL, shippingCost REAL,
        expectedDelivery INTEGER, statusUpdatedAt INTEGER);
    """)
    con.executemany('INSERT INTO "Order" VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', [
        ("g1", "zyvor", "#1001", 1766400000000, "Aman", 1299.0, "PAID", "FULFILLED", 1, '[{"sku":"R1"}]', "9999", None, None),
        ("g2", "zyvor", "#1002", 1766403600000, "Riya", 899.5, "PENDING", "UNFULFILLED", 1, "not-json", None, None, None),
        ("g3", "zyvor", "", 1766403600000, "NoNumber", 100, "PAID", "", 1, "[]", None, None, None),
        ("g4", "towish", "#5001", 1766403600000, "OtherBrand", 2500, "PAID", "", 1, "[]", None, None, None),
    ])
    con.executemany('INSERT INTO "Shipment" VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', [
        (1, "zyvor", "shipmozo", "#1001", "AWB111", "delivered", "Delhivery", "PREPAID", None, 62.5, None, 1766500000000),
        (2, "zyvor", "shipmozo", "#1002", None, "pending", None, "COD", 899.5, None, None, None),
        (3, "zyvor", "shipmozo", "#0999", "AWB999", "rto", "XpressBees", "COD", 450, 70, None, None),
    ])
    con.commit(); con.close()


def test_import_maps_rows_and_reports_problems(migrated_db, tmp_path):
    from scripts.import_sqlite_brands import run
    from scripts.seed_brands import seed
    seed()
    src = tmp_path / "zyvor.db"; _prisma_sqlite(src)

    rep = run(str(src), "zyvor")
    assert (rep.orders_created, rep.shipments_created) == (2, 2)
    assert rep.skipped == {"order without number": 1, "shipment without AWB": 1}
    assert rep.warnings == {"shipment for an order not in the import (order_id left empty)": 1}

    with get_sessionmaker()() as s:
        o = s.scalar(select(Order).where(Order.order_no == "#1001"))
        assert o.total_amount == Decimal("1299.00") and o.line_items == [{"sku": "R1"}]
        assert o.ordered_at.year == 2025 or o.ordered_at.year == 2026
        sh = s.scalar(select(Shipment).where(Shipment.awb == "AWB111"))
        assert sh.order_id == o.id and sh.shipping_cost == Decimal("62.50")
        # the other brand's rows were not imported
        assert s.scalar(select(Order).where(Order.order_no == "#5001")) is None


def test_import_twice_does_not_duplicate(migrated_db, tmp_path):
    from scripts.import_sqlite_brands import run
    from scripts.seed_brands import seed
    seed()
    src = tmp_path / "zyvor.db"; _prisma_sqlite(src)
    run(str(src), "zyvor")
    rep = run(str(src), "zyvor")
    assert (rep.orders_created, rep.orders_updated) == (0, 2)
    assert (rep.shipments_created, rep.shipments_updated) == (0, 2)
    with get_sessionmaker()() as s:
        assert len(s.scalars(select(Order)).all()) == 2


def test_import_refuses_unknown_brand(migrated_db, tmp_path):
    from scripts.import_sqlite_brands import run
    src = tmp_path / "zyvor.db"; _prisma_sqlite(src)
    with pytest.raises(SystemExit):
        run(str(src), "zyvor")
