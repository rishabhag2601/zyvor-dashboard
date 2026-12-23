"""The local playground (/dev): only mounted when APP_ENV=local, and its endpoints work."""
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.agents.runner import SupportResult, get_support_runner
from app.agents.vault_store import MemoryVaultStore
from app.core.config import get_settings
from app.db.models import Brand, SupportCase
from app.db.session import get_sessionmaker
from app.guards.limits import customer_hash


def test_not_mounted_outside_local(monkeypatch):
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("SERVICE_KEY", "s" * 40)
    monkeypatch.setenv("JWT_SECRET", "j" * 48)
    get_settings.cache_clear()
    try:
        from app.main import create_app
        assert TestClient(create_app()).get("/dev/chat").status_code == 404
    finally:
        get_settings.cache_clear()


@pytest.fixture
def client(migrated_db):
    from scripts.generate_sample_data import generate
    from scripts.seed_brands import seed
    from app.main import create_app
    seed(); generate(orders_per_brand=150)
    store = MemoryVaultStore()
    fake = SimpleNamespace(vault_store=store, checkpointer=SimpleNamespace(deleted=[]), guard=None,
                           handle=lambda **kw: SupportResult("needs_approval", "intent_not_auto", None,
                                                             "Draft for <PHONE_1>", {"intent": "other"}))
    fake.checkpointer.delete_thread = fake.checkpointer.deleted.append
    app = create_app()
    app.dependency_overrides[get_support_runner] = lambda: fake
    return TestClient(app), fake


def test_page_and_lists(client):
    c, _ = client
    page = c.get("/dev/chat")
    assert page.status_code == 200 and "support bot playground" in page.text
    brands = c.get("/dev/brands").json()
    assert {b["id"] for b in brands} == {"zyvor", "towish", "shukham"} and "where_is_my_order" in brands[0]["intents"]
    people = c.get("/dev/customers", params={"brand": "zyvor"}).json()
    statuses = {o["status"] for p in people for o in p["orders"]}
    assert len(people) >= 4 and "not shipped" in statuses and len(statuses) >= 3      # a mix of situations


def test_settings_chat_approve_reset(client):
    c, fake = client
    assert c.post("/dev/settings", json={"brand": "zyvor", "auto_send_intents": ["greeting", "nonsense"]}).json() \
        == {"auto_send_intents": ["greeting"]}
    with get_sessionmaker()() as s:
        assert s.get(Brand, "zyvor").config["auto_send_intents"] == ["greeting"]
    phone = c.get("/dev/customers", params={"brand": "zyvor"}).json()[0]["phone"]
    r = c.post("/dev/chat", json={"brand": "zyvor", "customer_phone": phone, "text": "hi"}).json()
    assert r["decision"] == "needs_approval" and r["draft"] == "Draft for <PHONE_1>"
    # approve: the stored draft is sent with the customer's own details restored
    thread = f"support:zyvor:{customer_hash('zyvor', phone)}"
    v = fake.vault_store.load(thread); v.redact(phone); fake.vault_store.save(thread, v)
    with get_sessionmaker().begin() as s:
        case = SupportCase(brand_id="zyvor", channel="whatsapp", inbound_text="hi", draft="Draft for <PHONE_1> [1]")
        s.add(case); s.flush(); case_id = str(case.id)
    a = c.post("/dev/approve", json={"brand": "zyvor", "customer_phone": phone, "case_id": case_id}).json()
    assert a["reply"] == f"Draft for {phone}"
    assert c.post("/dev/approve", json={"brand": "towish", "customer_phone": phone, "case_id": case_id}).status_code == 404
    c.post("/dev/reset", json={"brand": "zyvor", "customer_phone": phone})
    assert fake.checkpointer.deleted == [thread] and thread not in fake.vault_store.data
