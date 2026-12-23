"""Declarative base, shared column helpers and the tenant mixin.

Two things here matter for production:

1. NAMING CONVENTION for constraints. Without it, databases invent random names
   for indexes and foreign keys, and later Alembic migrations cannot find them
   to drop or change them. With it, every constraint has a predictable name like
   `fk_orders_brand_id_brands`.

2. TenantMixin. Every table that holds brand data inherits it, which adds a
   required, indexed `brand_id` column with a foreign key to `brands`. Making the
   column NOT NULL means a row can never exist without an owner brand, which is
   the base of tenant isolation (step 3 adds the query-side enforcement).
"""
import uuid
from datetime import datetime, timezone

from sqlalchemy import JSON, DateTime, ForeignKey, MetaData, String, Uuid
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, declared_attr, mapped_column

NAMING_CONVENTION = {
    "ix": "ix_%(column_0_label)s",
    "uq": "uq_%(table_name)s_%(column_0_N_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
    "pk": "pk_%(table_name)s",
}


class Base(DeclarativeBase):
    metadata = MetaData(naming_convention=NAMING_CONVENTION)


# JSONB on PostgreSQL (binary, indexable, faster to query); plain JSON elsewhere (SQLite in tests).
JSONType = JSON().with_variant(JSONB(), "postgresql")


def utcnow() -> datetime:
    """Always store timezone-aware UTC; convert to IST only when displaying."""
    return datetime.now(timezone.utc)


class UUIDPk:
    """Random UUID primary keys: safe to expose in URLs (not guessable like 1, 2, 3)."""
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)


class Timestamps:
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class TenantMixin:
    """Adds `brand_id` (required, indexed, FK to brands) to a table."""

    @declared_attr
    def brand_id(cls) -> Mapped[str]:
        return mapped_column(String(64), ForeignKey("brands.id", ondelete="RESTRICT"),
                             nullable=False, index=True)
