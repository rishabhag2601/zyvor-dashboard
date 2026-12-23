"""Tests for the sample data generator."""
from decimal import Decimal

from sqlalchemy import func, select

from app.db.models import Order, Role, Shipment, User, UserBrand
from app.db.session import get_sessionmaker


def _setup():
    from scripts.seed_brands import seed
    seed()


def test_generates_requested_volume_per_brand(migrated_db):
    from scripts.generate_sample_data import generate
    _setup()
    summary = generate(orders_per_brand=300)
    for brand in ("zyvor", "towish", "shukham"):
        assert summary[brand]["orders"] == 300
        assert 0 < summary[brand]["shipments"] < 300          # cancelled and unshipped orders have none
    with get_sessionmaker()() as s:
        assert s.scalar(select(func.count()).select_from(Order)) == 900


def test_rerun_replaces_instead_of_duplicating(migrated_db):
    from scripts.generate_sample_data import generate
    _setup()
    generate(orders_per_brand=100)
    generate(orders_per_brand=100)
    with get_sessionmaker()() as s:
        assert s.scalar(select(func.count()).select_from(Order)) == 300


def test_content_is_deterministic(migrated_db):
    from scripts.generate_sample_data import generate
    _setup()

    def snapshot():
        with get_sessionmaker()() as s:
            return s.execute(select(Order.order_no, Order.customer_name, Order.total_amount, Order.shipping_city)
                             .where(Order.brand_id == "zyvor").order_by(Order.order_no)).all()
    generate(orders_per_brand=50); first = snapshot()
    generate(orders_per_brand=50); second = snapshot()
    assert first == second


def test_personal_data_is_clearly_fake(migrated_db):
    from scripts.generate_sample_data import generate
    _setup()
    generate(orders_per_brand=100)
    with get_sessionmaker()() as s:
        for phone, email in s.execute(select(Order.phone, Order.email)):
            assert phone.startswith("+91 5")                      # no Indian mobile starts with 5
            assert email.endswith("@example.com")                 # reserved example domain
        assert all(awb.startswith("SMPL") for (awb,) in s.execute(select(Shipment.awb)))


def test_every_shipment_belongs_to_an_order_of_the_same_brand(migrated_db):
    from scripts.generate_sample_data import generate
    _setup()
    generate(orders_per_brand=200)
    with get_sessionmaker()() as s:
        mismatched = s.scalar(select(func.count()).select_from(Shipment).join(Order, Shipment.order_id == Order.id)
                              .where(Shipment.brand_id != Order.brand_id))
        assert mismatched == 0


def test_cod_returns_more_than_prepaid(migrated_db):
    """The data must contain the patterns analytics questions will look for."""
    from scripts.generate_sample_data import generate
    _setup()
    generate(orders_per_brand=3000)
    with get_sessionmaker()() as s:
        def rto_rate(payment):
            total = s.scalar(select(func.count()).select_from(Shipment).where(Shipment.payment_type == payment))
            rto = s.scalar(select(func.count()).select_from(Shipment)
                           .where(Shipment.payment_type == payment, Shipment.status == "rto"))
            return rto / total
        assert rto_rate("COD") > rto_rate("PREPAID") + 0.05


def test_users_and_roles_for_auth_tests(migrated_db):
    from scripts.generate_sample_data import generate
    _setup()
    generate(orders_per_brand=10)
    with get_sessionmaker()() as s:
        founder = s.scalar(select(User).where(User.email == "founder@example.com"))
        roles = {m.brand_id: m.role for m in founder.memberships}
        assert roles == {"zyvor": Role.owner, "towish": Role.owner, "shukham": Role.owner}
        support = s.scalar(select(User).where(User.email == "support@zyvor.example.com"))
        assert [(m.brand_id, m.role) for m in support.memberships] == [("zyvor", Role.support)]


def test_reset_removes_only_sample_rows(migrated_db):
    from scripts.generate_sample_data import generate, reset
    _setup()
    with get_sessionmaker().begin() as s:                        # a "real" imported order must survive
        s.add(Order(brand_id="zyvor", order_no="#REAL-1", external_id="5551234", total_amount=Decimal("999")))
    generate(orders_per_brand=50)
    with get_sessionmaker().begin() as s:
        result = reset(s)
    assert result["orders_deleted"] == 150
    with get_sessionmaker()() as s:
        assert [o.order_no for o in s.scalars(select(Order))] == ["#REAL-1"]
        assert s.scalar(select(func.count()).select_from(UserBrand)) == 0
