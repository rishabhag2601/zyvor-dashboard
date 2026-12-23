"""Brand-scoped data access.

Routes, tools and agents never write `select(Order)` themselves. They go through
a repository that is created WITH a TenantContext, and every query it runs adds
`WHERE brand_id = <tenant's brand>`. Forgetting the filter becomes impossible,
because there is no method that skips it.

Later steps (tools for the agents, step 9) reuse these same classes, so an LLM
choosing a tool can pick WHAT to look up, but never WHICH brand.

Not found vs forbidden: asking for another brand's order returns None (-> 404),
exactly like an order that doesn't exist. Answering 403 would confirm to the
caller that the order exists in some other brand.
"""
from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session

from app.core.auth import TenantContext
from app.db.models import AuditLog, Brand, Order, Shipment

MAX_PAGE = 100


class BrandScoped:
    def __init__(self, db: Session, tenant: TenantContext):
        self.db = db
        self.tenant = tenant

    def _scoped(self, model) -> Select:
        return select(model).where(model.brand_id == self.tenant.brand_id)


class OrderRepository(BrandScoped):
    @staticmethod
    def normalise_order_no(order_no: str) -> str:
        """Accept 'ZY1001' or '#ZY1001' ('#' is awkward in URLs)."""
        order_no = order_no.strip()
        return order_no if order_no.startswith("#") else f"#{order_no}"

    def get_by_order_no(self, order_no: str) -> Order | None:
        return self.db.scalar(self._scoped(Order).where(Order.order_no == self.normalise_order_no(order_no)))

    def page(self, *, limit: int = 20, offset: int = 0, financial_status: str | None = None) -> tuple[list[Order], int]:
        q = self._scoped(Order)
        if financial_status:
            q = q.where(Order.financial_status == financial_status.upper())
        total = self.db.scalar(select(func.count()).select_from(q.subquery()))
        rows = self.db.scalars(q.order_by(Order.ordered_at.desc(), Order.order_no)
                               .limit(min(limit, MAX_PAGE)).offset(offset)).all()
        return list(rows), total

    def shipments_for(self, order: Order) -> list[Shipment]:
        # double filter: the order id AND the brand, in case an id ever leaks across brands
        return list(self.db.scalars(self._scoped(Shipment).where(Shipment.order_id == order.id)))


class BrandSettingsRepository(BrandScoped):
    # Which keys may change is decided by the request model in app/api/brand.py (extra="forbid").

    def get(self) -> dict:
        return dict(self.db.get(Brand, self.tenant.brand_id).config or {})

    def update(self, changes: dict) -> dict:
        brand = self.db.get(Brand, self.tenant.brand_id)
        before = dict(brand.config or {})
        brand.config = {**before, **changes}        # new dict, so SQLAlchemy sees the change
        self.db.add(AuditLog(brand_id=self.tenant.brand_id, actor=self.tenant.actor, action="settings.update",
                             target="brand.config",
                             details={"before": {k: before.get(k) for k in changes}, "after": changes}))
        return dict(brand.config)
