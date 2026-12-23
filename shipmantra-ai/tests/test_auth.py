"""Step 3: authentication, tenancy and roles.

Each test tries one way to reach data the caller should not see.
Sample data: users like owner@zyvor.example.com, founder@example.com (all brands);
orders numbered #ZY1001.. (zyvor), #TO1001.. (towish), #SH1001.. (shukham).
"""
from datetime import datetime, timedelta, timezone

import jwt
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.auth import create_access_token
from app.core.config import get_settings
from app.db.models import AuditLog, Brand, User, UserBrand
from app.db.session import get_sessionmaker


@pytest.fixture
def client(migrated_db):
    from scripts.generate_sample_data import generate
    from scripts.seed_brands import seed
    seed()
    generate(orders_per_brand=30)
    from app.main import create_app
    return TestClient(create_app())


def user_id(email):
    with get_sessionmaker()() as s:
        return s.scalar(select(User.id).where(User.email == email))


def auth(email, brand, **kw):
    return {"Authorization": f"Bearer {create_access_token(user_id(email), brand, **kw)}"}


def sign(claims, secret=None, alg="HS256"):
    return jwt.encode(claims, secret or get_settings().jwt_secret.get_secret_value(), algorithm=alg)


def base_claims(**over):
    s, now = get_settings(), datetime.now(timezone.utc)
    claims = {"sub": str(user_id("owner@zyvor.example.com")), "brand": "zyvor", "iss": s.jwt_issuer,
              "aud": s.jwt_audience, "iat": now, "exp": now + timedelta(minutes=5)}
    claims.update(over)
    return {k: v for k, v in claims.items() if v is not None}


# ------------------------------------------------------------------ authentication: bad tokens are rejected
def test_no_token_is_401_with_www_authenticate(client):
    r = client.get("/v1/orders")
    assert r.status_code == 401
    assert r.headers["www-authenticate"] == "Bearer"
    assert r.json()["error"]["code"] == "unauthorized"


@pytest.mark.parametrize("name, token", [
    ("garbage", lambda: "not-a-jwt"),
    ("wrong secret", lambda: sign(base_claims(), secret="someone-elses-secret-0123456789abcdef")),
    ("wrong audience", lambda: sign(base_claims(aud="another-service"))),
    ("wrong issuer", lambda: sign(base_claims(iss="evil"))),
    ("missing brand claim", lambda: sign(base_claims(brand=None))),
    ("sub not a uuid", lambda: sign(base_claims(sub="admin"))),
    ("alg none", lambda: jwt.encode(base_claims(), None, algorithm="none")),
])
def test_invalid_tokens_are_401(client, name, token):
    r = client.get("/v1/orders", headers={"Authorization": f"Bearer {token()}"})
    assert r.status_code == 401, name


def test_expired_token_is_401(client):
    past = datetime.now(timezone.utc) - timedelta(hours=2)
    r = client.get("/v1/orders", headers=auth("owner@zyvor.example.com", "zyvor", ttl_minutes=15, now=past))
    assert r.status_code == 401
    assert r.json()["error"]["message"] == "Token has expired"


def test_small_clock_skew_is_tolerated(client):
    slightly_ahead = datetime.now(timezone.utc) + timedelta(seconds=10)   # issuer's clock runs fast
    r = client.get("/v1/me", headers=auth("owner@zyvor.example.com", "zyvor", now=slightly_ahead))
    assert r.status_code == 200


# ------------------------------------------------------------------ tenancy: a brand sees only its own data
def test_me_reports_brand_role_and_permissions(client):
    r = client.get("/v1/me", headers=auth("support@zyvor.example.com", "zyvor"))
    assert r.json() == {"brand_id": "zyvor", "role": "support", "auth_type": "user",
                        "user_id": str(user_id("support@zyvor.example.com")), "permissions": ["docs:read", "orders:read", "orders:write"]}


def test_order_list_contains_only_own_brand(client):
    r = client.get("/v1/orders?limit=100", headers=auth("owner@zyvor.example.com", "zyvor"))
    body = r.json()
    assert body["total"] == 30
    assert all(o["order_no"].startswith("#ZY") for o in body["items"])


def test_brand_in_query_string_is_ignored(client):
    r = client.get("/v1/orders?brand_id=towish&brand=towish", headers=auth("owner@zyvor.example.com", "zyvor"))
    assert all(o["order_no"].startswith("#ZY") for o in r.json()["items"])


def test_other_brands_order_is_404_not_403(client):
    h = auth("owner@zyvor.example.com", "zyvor")
    assert client.get("/v1/orders/ZY1001", headers=h).status_code == 200
    r = client.get("/v1/orders/TO1001", headers=h)          # exists, but belongs to towish
    assert r.status_code == 404                              # indistinguishable from a missing order
    missing = client.get("/v1/orders/ZY999999", headers=h).json()["error"]
    other_brand = r.json()["error"]
    assert (missing["code"], missing["message"]) == (other_brand["code"], other_brand["message"])


def test_order_detail_includes_its_shipments_only(client):
    r = client.get("/v1/orders/%23ZY1005", headers=auth("owner@zyvor.example.com", "zyvor"))   # '#' url-encoded
    assert r.status_code == 200
    assert all(s["awb"].startswith("SMPLZY") for s in r.json()["shipments"])


def test_valid_token_for_a_brand_the_user_does_not_belong_to_is_403(client):
    # correctly signed, but support@zyvor has no membership in towish
    r = client.get("/v1/orders", headers=auth("support@zyvor.example.com", "towish"))
    assert r.status_code == 403


def test_founder_can_switch_between_owned_brands(client):
    for brand, prefix in (("zyvor", "#ZY"), ("towish", "#TO"), ("shukham", "#SH")):
        items = client.get("/v1/orders", headers=auth("founder@example.com", brand)).json()["items"]
        assert items and all(o["order_no"].startswith(prefix) for o in items)


def test_removed_membership_takes_effect_before_token_expiry(client):
    h = auth("manager@zyvor.example.com", "zyvor")
    assert client.get("/v1/orders", headers=h).status_code == 200
    with get_sessionmaker().begin() as s:
        s.delete(s.get(UserBrand, (user_id("manager@zyvor.example.com"), "zyvor")))
    assert client.get("/v1/orders", headers=h).status_code == 403     # same, still-valid token


def test_deactivated_brand_is_403(client):
    h = auth("owner@towish.example.com", "towish")
    with get_sessionmaker().begin() as s:
        s.get(Brand, "towish").active = False
    assert client.get("/v1/orders", headers=h).status_code == 403


def test_role_comes_from_database_not_token(client):
    # even if someone adds "role": "owner" to the claims, it is ignored
    token = sign(base_claims(sub=str(user_id("support@zyvor.example.com")), role="owner"))
    r = client.get("/v1/brand/settings", headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 403


# ------------------------------------------------------------------ roles
@pytest.mark.parametrize("role, read, write", [("owner", 200, 200), ("manager", 200, 403), ("support", 403, 403)])
def test_settings_permissions_by_role(client, role, read, write):
    h = auth(f"{role}@zyvor.example.com", "zyvor")
    assert client.get("/v1/brand/settings", headers=h).status_code == read
    assert client.patch("/v1/brand/settings", headers=h, json={"max_auto_replies_per_day": 5}).status_code == write


def test_settings_update_is_scoped_validated_and_audited(client):
    h = auth("owner@zyvor.example.com", "zyvor")
    r = client.patch("/v1/brand/settings", headers=h, json={"daily_llm_budget_usd": 3.5})
    assert r.json()["config"]["daily_llm_budget_usd"] == 3.5
    with get_sessionmaker()() as s:
        assert s.get(Brand, "towish").config["daily_llm_budget_usd"] == 2.0      # other brand untouched
        log = s.scalar(select(AuditLog).where(AuditLog.action == "settings.update"))
        assert (log.brand_id, log.actor) == ("zyvor", f"user:{user_id('owner@zyvor.example.com')}")
        assert log.details == {"before": {"daily_llm_budget_usd": 2.0}, "after": {"daily_llm_budget_usd": 3.5}}
    assert client.patch("/v1/brand/settings", headers=h, json={"is_admin": True}).status_code == 422   # unknown key
    assert client.patch("/v1/brand/settings", headers=h, json={"daily_llm_budget_usd": 10_000}).status_code == 422


def test_order_list_hides_phone_and_email(client):
    item = client.get("/v1/orders", headers=auth("support@zyvor.example.com", "zyvor")).json()["items"][0]
    assert "phone" not in item and "email" not in item


# ------------------------------------------------------------------ service key (webhooks, worker)
def test_service_key_with_brand_header(client):
    key = get_settings().service_key.get_secret_value()
    r = client.get("/v1/orders", headers={"X-Service-Key": key, "X-Brand-ID": "shukham"})
    assert r.status_code == 200 and all(o["order_no"].startswith("#SH") for o in r.json()["items"])
    assert client.get("/v1/me", headers={"X-Service-Key": key, "X-Brand-ID": "shukham"}).json()["role"] == "service"


def test_service_key_errors(client):
    key = get_settings().service_key.get_secret_value()
    assert client.get("/v1/orders", headers={"X-Service-Key": "wrong", "X-Brand-ID": "zyvor"}).status_code == 401
    assert client.get("/v1/orders", headers={"X-Service-Key": key}).status_code == 400
    assert client.get("/v1/orders", headers={"X-Service-Key": key, "X-Brand-ID": "nope"}).status_code == 403
    # services can read orders but not change brand settings
    assert client.get("/v1/brand/settings", headers={"X-Service-Key": key, "X-Brand-ID": "zyvor"}).status_code == 403


# ------------------------------------------------------------------ production safety
def test_production_refuses_default_secrets(monkeypatch):
    monkeypatch.setenv("APP_ENV", "production")
    get_settings.cache_clear()
    try:
        with pytest.raises(RuntimeError, match="SERVICE_KEY, JWT_SECRET"):
            get_settings().assert_safe_for_production()
        monkeypatch.setenv("SERVICE_KEY", "s" * 40)
        monkeypatch.setenv("JWT_SECRET", "j" * 48)
        get_settings.cache_clear()
        get_settings().assert_safe_for_production()          # strong values: no error
    finally:
        get_settings.cache_clear()
