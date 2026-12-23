"""Generate realistic SAMPLE orders, shipments and users for every brand.

Run:
    python -m scripts.generate_sample_data                 # 10,000 orders per brand
    python -m scripts.generate_sample_data --orders 2000   # smaller
    python -m scripts.generate_sample_data --reset         # delete sample rows only

Why sample data: we can test tools, analytics questions, RAG answers, evals and
load at realistic volume without touching real customers' data.

Design choices:
- DETERMINISTIC: a fixed random seed and a fixed "now", so every run gets the
  same names, amounts, dates and statuses (only the internal UUIDs differ), and
  eval expectations stay stable.
- CLEARLY FAKE: external ids start with "sample-", AWBs with "SMPL", emails use
  example.com (a domain reserved for examples), and phone numbers start with 5,
  which no Indian mobile number does. Nothing can be mistaken for a real customer.
- REALISTIC PATTERNS, so analytics has something to find: COD returns more than
  prepaid, some couriers and cities have much higher RTO, recent orders are still
  in transit, a few orders are cancelled or stuck in NDR.
- FAST: rows are built in Python and written with bulk INSERTs (thousands per
  statement), not one INSERT per row.
- SAFE TO RERUN: --reset deletes only rows created by this script.
"""
import argparse
import random
import time
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from sqlalchemy import delete, insert, select

from app.db.models import Brand, Order, Role, Shipment, User, UserBrand
from app.db.session import get_sessionmaker

SEED = 42
SAMPLE_PREFIX = "sample-"
DAYS_OF_HISTORY = 180

# ------------------------------------------------------------------ catalogs (fake SKUs, realistic prices in INR)
CATALOG = {
    "zyvor": [("ZY-RING-01", "Oxidised silver ring", 699), ("ZY-CHAIN-02", "Cuban link chain", 1299),
              ("ZY-PEND-03", "Om pendant", 899), ("ZY-BRAC-04", "Leather bracelet", 599),
              ("ZY-CUFF-05", "Ear cuff", 449), ("ZY-KADA-06", "Steel kada", 999)],
    "towish": [("TW-OTT-ROUND", "Round ottoman", 2499), ("TW-POUF-CUBE", "Cubical pouf", 1899),
               ("TW-BOARD-TEAK", "Teak chopping board", 1199), ("TW-OTT-STORAGE", "Storage ottoman", 3299)],
    "shukham": [("SK-TREE-AMETH", "Amethyst wish tree", 1499), ("SK-PYR-ROSE", "Rose quartz pyramid", 899),
                ("SK-BRAC-7CH", "Seven chakra bracelet", 699), ("SK-BOWL-SELEN", "Selenite charging bowl", 1199)],
}

# courier -> base RTO probability (some couriers are clearly worse)
COURIERS = {"Delhivery": 0.08, "Xpressbees": 0.12, "Ecom Express": 0.16, "Blue Dart": 0.05,
            "Shadowfax": 0.14, "DTDC": 0.18}
COURIER_COST = {"Delhivery": 62, "Xpressbees": 55, "Ecom Express": 58, "Blue Dart": 95, "Shadowfax": 52, "DTDC": 60}

# city, state, pincode prefix, extra RTO risk
CITIES = [("Delhi", "DL", "110", 0.00), ("Gurugram", "HR", "122", 0.00), ("Mumbai", "MH", "400", 0.01),
          ("Bengaluru", "KA", "560", 0.00), ("Hyderabad", "TS", "500", 0.01), ("Chennai", "TN", "600", 0.01),
          ("Kolkata", "WB", "700", 0.03), ("Pune", "MH", "411", 0.00), ("Jaipur", "RJ", "302", 0.04),
          ("Lucknow", "UP", "226", 0.06), ("Gorakhpur", "UP", "273", 0.09), ("Patna", "BR", "800", 0.10),
          ("Guwahati", "AS", "781", 0.08), ("Indore", "MP", "452", 0.03), ("Bhubaneswar", "OD", "751", 0.05)]
CITY_WEIGHTS = [14, 9, 12, 11, 8, 7, 6, 6, 4, 4, 3, 3, 2, 3, 2]

FIRST = ["Aarav", "Vivaan", "Aditya", "Arjun", "Rohan", "Kabir", "Ishaan", "Rahul", "Amit", "Karan",
         "Ananya", "Diya", "Saanvi", "Priya", "Neha", "Pooja", "Riya", "Sneha", "Kavya", "Meera"]
LAST = ["Sharma", "Verma", "Gupta", "Singh", "Kumar", "Patel", "Reddy", "Iyer", "Nair", "Das",
        "Yadav", "Mishra", "Agarwal", "Joshi", "Chauhan", "Khan", "Bose", "Mehta", "Rao", "Pandey"]


def fake_phone(rng: random.Random) -> str:
    # Indian mobile numbers start with 6-9, so a leading 5 can never be a real customer.
    return "+91 5" + "".join(rng.choice("0123456789") for _ in range(9))


def money(x: float) -> Decimal:
    return Decimal(str(round(x, 2))).quantize(Decimal("0.01"))


def build_rows(brand: str, n: int, rng: random.Random, now: datetime):
    """Return (order_rows, shipment_rows) for one brand."""
    catalog = CATALOG[brand]
    orders, shipments = [], []
    for i in range(1, n + 1):
        oid = uuid.uuid4()
        # more orders in recent days: skewed draw over the history window
        days_ago = int(DAYS_OF_HISTORY * (rng.random() ** 1.6))
        ordered_at = (now - timedelta(days=days_ago, hours=rng.randint(0, 23), minutes=rng.randint(0, 59)))
        city, state, pin_prefix, city_risk = rng.choices(CITIES, weights=CITY_WEIGHTS)[0]
        pincode = pin_prefix + f"{rng.randint(0, 999):03d}"
        first, last = rng.choice(FIRST), rng.choice(LAST)

        items, total = [], 0.0
        for _ in range(rng.choices([1, 2, 3], weights=[78, 18, 4])[0]):
            sku, title, price = rng.choice(catalog)
            qty = 1 if rng.random() < 0.9 else 2
            items.append({"sku": sku, "title": title, "qty": qty, "price": price})
            total += price * qty
        if rng.random() < 0.25:                         # coupon on a quarter of orders
            total *= 0.9

        cod = rng.random() < 0.55                       # Indian D2C: COD is common
        cancelled = rng.random() < 0.04
        shipped = not cancelled and days_ago >= 1
        order_no = f"#{brand[:2].upper()}{1000 + i}"

        status, financial = None, ("PENDING" if cod else "PAID")
        if cancelled:
            financial = "VOIDED" if cod else "REFUNDED"
        elif shipped:
            courier = rng.choices(list(COURIERS), weights=[30, 22, 14, 8, 14, 12])[0]
            rto_p = COURIERS[courier] + city_risk + (0.10 if cod else 0.0)
            if days_ago <= 3:
                status = rng.choices(["in_transit", "out_for_delivery", "ndr"], weights=[70, 20, 10])[0]
            elif days_ago <= 7:
                status = rng.choices(["in_transit", "delivered", "ndr", "rto"],
                                     weights=[25, 60, 7, 8])[0]
            else:
                r = rng.random()
                status = "rto" if r < rto_p else ("lost" if r < rto_p + 0.004 else "delivered")
            if status == "delivered" and cod:
                financial = "PAID"
            cost = COURIER_COST[courier] * (1.0 + 0.3 * (len(items) - 1)) * (2 if status == "rto" else 1)
            status_at = ordered_at + timedelta(days=min(days_ago, rng.randint(2, 7)), hours=rng.randint(0, 12))
            shipments.append(dict(
                id=uuid.uuid4(), brand_id=brand, order_id=oid, order_no=order_no,
                awb=f"SMPL{brand[:2].upper()}{i:07d}", courier=courier, provider="shipmozo",
                status=status, payment_type="COD" if cod else "PREPAID",
                cod_amount=money(total) if cod else None, shipping_cost=money(cost),
                expected_delivery=ordered_at + timedelta(days=rng.randint(3, 7)),
                status_updated_at=min(status_at, now), synced_at=now,
            ))

        orders.append(dict(
            id=oid, brand_id=brand, order_no=order_no, external_id=f"{SAMPLE_PREFIX}{brand}-{i}",
            customer_name=f"{first} {last}", phone=fake_phone(rng),
            email=f"{first.lower()}.{last.lower()}{i}@example.com",
            total_amount=money(total), currency="INR", financial_status=financial,
            fulfillment_status="FULFILLED" if shipped else ("CANCELLED" if cancelled else "UNFULFILLED"),
            shipping_city=city, shipping_state=state, shipping_pincode=pincode, line_items=items,
            ordered_at=ordered_at, cancelled_at=(ordered_at + timedelta(hours=rng.randint(1, 30))) if cancelled else None,
            synced_at=now,
        ))
    return orders, shipments


def ensure_users(s) -> int:
    """Users for auth tests (step 3): one per role per brand, plus a founder who owns all brands."""
    created = 0
    plan = [(f"{role.value}@{b}.example.com", b, role) for b in CATALOG for role in Role]
    plan += [("founder@example.com", b, Role.owner) for b in CATALOG]
    for email, brand, role in plan:
        user = s.scalar(select(User).where(User.email == email))
        if user is None:
            user = User(email=email, name=email.split("@")[0].title())
            s.add(user); s.flush(); created += 1
        if s.get(UserBrand, (user.id, brand)) is None:
            s.add(UserBrand(user_id=user.id, brand_id=brand, role=role))
    return created


def reset(s) -> dict:
    """Delete only rows this script created (sample- external ids, SMPL AWBs, example.com users)."""
    sh = s.execute(delete(Shipment).where(Shipment.awb.like("SMPL%"))).rowcount
    od = s.execute(delete(Order).where(Order.external_id.like(f"{SAMPLE_PREFIX}%"))).rowcount
    us = s.execute(delete(User).where(User.email.like("%example.com"))).rowcount
    return {"shipments_deleted": sh, "orders_deleted": od, "users_deleted": us}


def generate(orders_per_brand: int = 10_000, batch: int = 2_000) -> dict:
    rng = random.Random(SEED)
    # fixed "now" so the same seed always gives the same dates
    now = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)
    summary = {}
    with get_sessionmaker().begin() as s:
        missing = [b for b in CATALOG if s.get(Brand, b) is None]
        if missing:
            raise SystemExit(f"Brands missing: {missing}. Run: python -m scripts.seed_brands")
        reset(s)                                      # rerunning replaces, never duplicates
        for brand in CATALOG:
            t0 = time.perf_counter()
            orders, shipments = build_rows(brand, orders_per_brand, rng, now)
            for i in range(0, len(orders), batch):
                s.execute(insert(Order), orders[i:i + batch])
            for i in range(0, len(shipments), batch):
                s.execute(insert(Shipment), shipments[i:i + batch])
            rto = sum(1 for x in shipments if x["status"] == "rto")
            summary[brand] = {"orders": len(orders), "shipments": len(shipments),
                              "rto_rate": round(rto / max(1, len(shipments)), 3),
                              "seconds": round(time.perf_counter() - t0, 1)}
        summary["users_created"] = ensure_users(s)
    return summary


if __name__ == "__main__":
    import json
    p = argparse.ArgumentParser(description="Generate or remove sample data")
    p.add_argument("--orders", type=int, default=10_000, help="orders per brand (default 10000)")
    p.add_argument("--reset", action="store_true", help="only delete previously generated sample data")
    a = p.parse_args()
    if a.reset:
        with get_sessionmaker().begin() as s:
            print(json.dumps(reset(s), indent=2))
    else:
        print(json.dumps(generate(a.orders), indent=2))
