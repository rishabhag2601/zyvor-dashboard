"""The repository itself, without HTTP: every query is locked to the tenant's brand."""
from app.core.auth import TenantContext
from app.db.repositories import OrderRepository
from app.db.session import get_sessionmaker


def tenant(brand):
    return TenantContext(brand_id=brand, role="owner", user_id=None, auth_type="service")


def test_repository_never_crosses_brands(migrated_db):
    from scripts.generate_sample_data import generate
    from scripts.seed_brands import seed
    seed(); generate(orders_per_brand=40)
    with get_sessionmaker()() as s:
        zy = OrderRepository(s, tenant("zyvor"))
        items, total = zy.page(limit=100)
        assert total == 40 and {o.brand_id for o in items} == {"zyvor"}
        assert zy.get_by_order_no("TO1001") is None             # towish order, zyvor repository
        assert zy.get_by_order_no("#ZY1001").brand_id == "zyvor"
        assert OrderRepository(s, tenant("towish")).get_by_order_no("TO1001") is not None


def test_page_size_is_capped(migrated_db):
    from scripts.generate_sample_data import generate
    from scripts.seed_brands import seed
    seed(); generate(orders_per_brand=150)
    with get_sessionmaker()() as s:
        items, total = OrderRepository(s, tenant("zyvor")).page(limit=10_000)
        assert len(items) == 100 and total == 150
