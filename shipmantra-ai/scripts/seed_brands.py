"""Create (or update) the three brands this build uses.

Run:  python -m scripts.seed_brands
Safe to run many times: existing brands are updated, not duplicated ("idempotent").

`config` holds per-brand behaviour that later steps read, so changing a brand's
behaviour is a data change, not a code deploy.
"""
from app.db.models import Brand
from app.db.session import get_sessionmaker

DEFAULT_CONFIG = {
    "auto_send_intents": [],          # step 11: intents allowed to auto-send (none until proven)
    "max_auto_replies_per_day": 3,    # step 5: loop guard per customer address
    "daily_llm_budget_usd": 2.0,      # step 15: cost budget
    "agents_enabled": {"support": True, "ndr": True, "admin_chat": True},  # kill switches
}

BRANDS = [
    {"id": "zyvor", "name": "Zyvor", "domain": "zyvor.fashion"},
    {"id": "towish", "name": "ToWish", "domain": "towish.in"},
    {"id": "shukham", "name": "Shukham", "domain": "shukham.com"},
]


def seed() -> list[str]:
    Session = get_sessionmaker()
    done = []
    with Session.begin() as s:                      # commits at the end, rolls back on error
        for b in BRANDS:
            brand = s.get(Brand, b["id"])
            if brand is None:
                s.add(Brand(**b, config=dict(DEFAULT_CONFIG)))
                done.append(f"created {b['id']}")
            else:
                brand.name, brand.domain = b["name"], b["domain"]
                brand.config = {**DEFAULT_CONFIG, **(brand.config or {})}   # keep existing overrides
                done.append(f"updated {b['id']}")
    return done


if __name__ == "__main__":
    for line in seed():
        print(line)
