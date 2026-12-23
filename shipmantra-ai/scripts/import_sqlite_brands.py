"""Copy orders and shipments from the dashboard's SQLite file into Postgres.

The Next.js dashboard (Prisma) stays the source of truth. This script builds the
AI service's read-only copy, which tools will query in step 9.

Run:  python -m scripts.import_sqlite_brands --sqlite ../prisma/zyvor.db --brand zyvor

Properties that make it production-safe:
- IDEMPOTENT: rows are matched on (brand_id, order_no) and (brand_id, awb), so
  running it twice updates instead of duplicating.
- READ-ONLY on the source: the SQLite file is opened with mode=ro.
- NO SILENT DROPS: every skipped row is counted and reported with a reason.
- ONE TRANSACTION per run: either everything is imported, or nothing is.
"""
import argparse
import json
import sqlite3
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Brand, Order, Shipment
from app.db.session import get_sessionmaker


@dataclass
class Report:
    orders_created: int = 0
    orders_updated: int = 0
    shipments_created: int = 0
    shipments_updated: int = 0
    skipped: dict = field(default_factory=dict)    # rows NOT imported, by reason
    warnings: dict = field(default_factory=dict)   # rows imported but with a problem

    def skip(self, reason: str) -> None:
        self.skipped[reason] = self.skipped.get(reason, 0) + 1

    def warn(self, reason: str) -> None:
        self.warnings[reason] = self.warnings.get(reason, 0) + 1


def to_dt(value) -> datetime | None:
    """Prisma on SQLite stores DateTime as epoch milliseconds; older rows may be ISO text."""
    if value in (None, ""):
        return None
    if isinstance(value, (int, float)):
        seconds = value / 1000 if value > 10**11 else value
        return datetime.fromtimestamp(seconds, tz=timezone.utc)
    text = str(value).replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def to_money(value) -> Decimal | None:
    if value in (None, ""):
        return None
    try:
        return Decimal(str(value)).quantize(Decimal("0.01"))
    except InvalidOperation:
        return None


def to_list(value) -> list:
    if not value:
        return []
    try:
        parsed = json.loads(value) if isinstance(value, str) else value
        return parsed if isinstance(parsed, list) else []
    except (TypeError, json.JSONDecodeError):
        return []


def read_rows(conn: sqlite3.Connection, table: str, brand: str) -> list[sqlite3.Row]:
    cols = {r[1] for r in conn.execute(f'PRAGMA table_info("{table}")')}
    if not cols:
        return []
    if "brand" in cols:
        return conn.execute(f'SELECT * FROM "{table}" WHERE brand = ?', (brand,)).fetchall()
    return conn.execute(f'SELECT * FROM "{table}"').fetchall()


def import_orders(s: Session, rows, brand: str, rep: Report) -> dict[str, Order]:
    existing = {o.order_no: o for o in s.scalars(select(Order).where(Order.brand_id == brand))}
    for r in rows:
        order_no = (r["name"] or "").strip()
        total = to_money(r["totalPrice"])
        if not order_no:
            rep.skip("order without number"); continue
        if total is None:
            rep.skip("order with invalid total"); continue
        values = dict(
            external_id=str(r["id"]), customer_name=r["customerName"], phone=r["phone"], email=r["email"],
            total_amount=total, financial_status=r["financialStatus"], fulfillment_status=r["fulfillmentStatus"],
            line_items=to_list(r["lineItems"]), ordered_at=to_dt(r["createdAt"]), cancelled_at=to_dt(r["cancelledAt"]),
        )
        if order_no in existing:
            for k, v in values.items():
                setattr(existing[order_no], k, v)
            rep.orders_updated += 1
        else:
            o = Order(brand_id=brand, order_no=order_no, **values)
            s.add(o)
            existing[order_no] = o
            rep.orders_created += 1
    s.flush()                                        # assigns ids so shipments can link to orders
    return existing


def import_shipments(s: Session, rows, brand: str, orders: dict[str, Order], rep: Report) -> None:
    existing = {sh.awb: sh for sh in s.scalars(select(Shipment).where(Shipment.brand_id == brand))}
    for r in rows:
        awb = (r["awbNumber"] or "").strip()
        if not awb:
            rep.skip("shipment without AWB"); continue   # not shipped yet; nothing to track
        order_no = (r["shopifyOrderName"] or "").strip() or None
        order = orders.get(order_no) if order_no else None
        values = dict(
            order_id=order.id if order else None, order_no=order_no, courier=r["courier"], provider=r["provider"],
            status=r["status"] or "pending", payment_type=r["paymentType"], cod_amount=to_money(r["codAmount"]),
            shipping_cost=to_money(r["shippingCost"]), expected_delivery=to_dt(r["expectedDelivery"]),
            status_updated_at=to_dt(r["statusUpdatedAt"]),
        )
        if awb in existing:
            for k, v in values.items():
                setattr(existing[awb], k, v)
            rep.shipments_updated += 1
        else:
            sh = Shipment(brand_id=brand, awb=awb, **values)
            s.add(sh)
            existing[awb] = sh
            rep.shipments_created += 1
        if order_no and order is None:
            rep.warn("shipment for an order not in the import (order_id left empty)")


def run(sqlite_path: str, brand: str) -> Report:
    rep = Report()
    src = sqlite3.connect(f"file:{sqlite_path}?mode=ro", uri=True)
    src.row_factory = sqlite3.Row
    try:
        order_rows = read_rows(src, "Order", brand)
        shipment_rows = read_rows(src, "Shipment", brand)
    finally:
        src.close()

    with get_sessionmaker().begin() as s:
        if s.get(Brand, brand) is None:
            raise SystemExit(f"Brand '{brand}' does not exist. Run: python -m scripts.seed_brands")
        orders = import_orders(s, order_rows, brand, rep)
        import_shipments(s, shipment_rows, brand, orders, rep)
    return rep


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--sqlite", required=True, help="path to the dashboard's SQLite file")
    parser.add_argument("--brand", required=True, help="brand id, e.g. zyvor")
    args = parser.parse_args()
    report = run(args.sqlite, args.brand)
    print(json.dumps(report.__dict__, indent=2))
