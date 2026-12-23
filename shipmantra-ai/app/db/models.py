"""Database tables for the AI service.

Grouped by purpose:
  Tenancy       brands, users, user_brands
  Business copy orders, shipments          (read model synced from the dashboard)
  Knowledge     documents                  (one row per source document; chunks live in Qdrant)
  Agent runtime events, agent_runs, support_cases, approvals
  Chat          chat_sessions, chat_messages
  Audit & evals audit_log, eval_runs, eval_results

Rules used everywhere:
- Every table with brand data has `brand_id` (TenantMixin): NOT NULL + index + FK.
- Money is Numeric(12, 2), never float (floats round 0.1 + 0.2 to 0.30000000000000004).
- Times are timezone-aware UTC.
- Uniqueness that protects correctness is enforced by the DATABASE, not only by
  code: e.g. one event per (brand, type, external_id) makes webhook retries
  idempotent even if two workers race.
"""
import enum
import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import (Boolean, CheckConstraint, DateTime, Enum, Float, ForeignKey, Index, Integer,
                        Numeric, String, Text, UniqueConstraint, Uuid)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base, JSONType, TenantMixin, Timestamps, UUIDPk, utcnow


# ---------------------------------------------------------------- enums
class Role(str, enum.Enum):
    owner = "owner"        # everything, including P&L and settings
    manager = "manager"    # operations + analytics
    support = "support"    # support cases only


class Audience(str, enum.Enum):
    customer = "customer"  # may be used in replies to customers
    admin = "admin"        # internal only (SOPs, margins)


class RunStatus(str, enum.Enum):
    queued = "queued"
    running = "running"
    waiting_approval = "waiting_approval"
    succeeded = "succeeded"
    failed = "failed"


class ApprovalStatus(str, enum.Enum):
    pending = "pending"
    approved = "approved"
    rejected = "rejected"


def _enum(e: type[enum.Enum], name: str) -> Enum:
    # native_enum=False stores plain strings + a CHECK constraint: portable to
    # SQLite in tests and easy to extend without ALTER TYPE in Postgres.
    return Enum(e, name=name, native_enum=False, validate_strings=True, length=32)


# ---------------------------------------------------------------- tenancy
class Brand(Timestamps, Base):
    __tablename__ = "brands"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)          # slug: "zyvor"
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    domain: Mapped[str | None] = mapped_column(String(255))
    active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    # Per-brand behaviour lives in data, not code: auto-send intents, tone,
    # daily LLM budget, kill switches. Read by later steps.
    config: Mapped[dict] = mapped_column(JSONType, default=dict, nullable=False)


class User(UUIDPk, Timestamps, Base):
    __tablename__ = "users"

    email: Mapped[str] = mapped_column(String(320), unique=True, nullable=False)
    name: Mapped[str | None] = mapped_column(String(200))

    memberships: Mapped[list["UserBrand"]] = relationship(back_populates="user", cascade="all, delete-orphan")


class UserBrand(Base):
    """Which user may act for which brand, and with which role."""
    __tablename__ = "user_brands"

    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    brand_id: Mapped[str] = mapped_column(String(64), ForeignKey("brands.id", ondelete="CASCADE"), primary_key=True)
    role: Mapped[Role] = mapped_column(_enum(Role, "role"), nullable=False)

    user: Mapped[User] = relationship(back_populates="memberships")


# ---------------------------------------------------------------- business read model
class Order(UUIDPk, TenantMixin, Base):
    __tablename__ = "orders"
    __table_args__ = (UniqueConstraint("brand_id", "order_no"),
                      Index("ix_orders_brand_phone", "brand_id", "phone"),
                      Index("ix_orders_brand_pincode", "brand_id", "shipping_pincode"))

    order_no: Mapped[str] = mapped_column(String(64), nullable=False)       # "#1042" / Shopify order name
    external_id: Mapped[str | None] = mapped_column(String(64))             # Shopify order id
    customer_name: Mapped[str | None] = mapped_column(String(200))
    phone: Mapped[str | None] = mapped_column(String(32))
    email: Mapped[str | None] = mapped_column(String(320))
    shipping_city: Mapped[str | None] = mapped_column(String(100))          # added in migration 2
    shipping_state: Mapped[str | None] = mapped_column(String(8))
    shipping_pincode: Mapped[str | None] = mapped_column(String(10))
    total_amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False, default=Decimal("0"))
    currency: Mapped[str] = mapped_column(String(3), default="INR", nullable=False)
    financial_status: Mapped[str | None] = mapped_column(String(32))
    fulfillment_status: Mapped[str | None] = mapped_column(String(32))
    line_items: Mapped[list] = mapped_column(JSONType, default=list, nullable=False)
    ordered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)

    shipments: Mapped[list["Shipment"]] = relationship(back_populates="order")


class Shipment(UUIDPk, TenantMixin, Base):
    __tablename__ = "shipments"
    __table_args__ = (UniqueConstraint("brand_id", "awb"),)

    order_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("orders.id", ondelete="SET NULL"), index=True)
    order_no: Mapped[str | None] = mapped_column(String(64))                # kept even if the order row is missing
    awb: Mapped[str | None] = mapped_column(String(64))
    courier: Mapped[str | None] = mapped_column(String(100))
    provider: Mapped[str | None] = mapped_column(String(32))                # shipmozo | bigship
    status: Mapped[str] = mapped_column(String(32), default="pending", nullable=False)
    payment_type: Mapped[str | None] = mapped_column(String(16))            # PREPAID | COD
    cod_amount: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    shipping_cost: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    expected_delivery: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    status_updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)

    order: Mapped[Order | None] = relationship(back_populates="shipments")


# ---------------------------------------------------------------- knowledge
class Document(UUIDPk, TenantMixin, Timestamps, Base):
    """A source document for RAG. Its chunks + vectors live in Qdrant (step 6);
    this row decides whether it must be re-indexed (content_hash changed)."""
    __tablename__ = "documents"
    __table_args__ = (UniqueConstraint("brand_id", "source_key"),)

    source_key: Mapped[str] = mapped_column(String(255), nullable=False)    # e.g. "shopify:page:return-policy"
    doc_type: Mapped[str] = mapped_column(String(32), nullable=False)       # policy | product | faq | sop | ticket
    audience: Mapped[Audience] = mapped_column(_enum(Audience, "audience"), default=Audience.customer, nullable=False)
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    source_url: Mapped[str | None] = mapped_column(String(1000))
    content_hash: Mapped[str | None] = mapped_column(String(64))            # SHA-256 hex of the normalised text
    version: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    chunk_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    indexed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


# ---------------------------------------------------------------- agent runtime
class Event(UUIDPk, TenantMixin, Timestamps, Base):
    """An incoming trigger (email, WhatsApp message, delivery failure...).
    The unique key makes a retried webhook a no-op instead of a second reply."""
    __tablename__ = "events"
    __table_args__ = (UniqueConstraint("brand_id", "type", "external_id"),)

    type: Mapped[str] = mapped_column(String(48), nullable=False)           # support_email | whatsapp_message | ndr
    external_id: Mapped[str] = mapped_column(String(255), nullable=False)   # provider's message / event id
    payload: Mapped[dict] = mapped_column(JSONType, default=dict, nullable=False)
    status: Mapped[str] = mapped_column(String(16), default="received", nullable=False)


class AgentRun(UUIDPk, TenantMixin, Base):
    """One execution of a workflow graph: status, cost and timing for every run."""
    __tablename__ = "agent_runs"
    __table_args__ = (CheckConstraint("tokens_in >= 0 AND tokens_out >= 0", name="tokens_non_negative"),
                      Index("ix_agent_runs_brand_status", "brand_id", "status"))

    workflow: Mapped[str] = mapped_column(String(48), nullable=False)       # support_graph | ndr_graph | admin_chat
    event_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("events.id", ondelete="SET NULL"))
    status: Mapped[RunStatus] = mapped_column(_enum(RunStatus, "run_status"), default=RunStatus.queued, nullable=False)
    prompt_version: Mapped[str | None] = mapped_column(String(32))
    request_id: Mapped[str | None] = mapped_column(String(64))              # ties the run to logs (step 1)
    tokens_in: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    tokens_out: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    cost_usd: Mapped[Decimal] = mapped_column(Numeric(10, 6), default=Decimal("0"), nullable=False)
    latency_ms: Mapped[int | None] = mapped_column(Integer)
    error: Mapped[str | None] = mapped_column(Text)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class LLMCall(UUIDPk, TenantMixin, Base):
    """One request to a model (step 4). A run makes several; retries and fallbacks each get a row.

    Prompts and replies are NOT stored here: they can contain customer data.
    Tracing with redaction comes in step 15.
    """
    __tablename__ = "llm_calls"
    __table_args__ = (CheckConstraint("input_tokens >= 0 AND output_tokens >= 0", name="tokens_non_negative"),
                      Index("ix_llm_calls_brand_created", "brand_id", "created_at"))

    step: Mapped[str] = mapped_column(String(64), nullable=False)          # "support_reply", "classify_intent"
    provider: Mapped[str] = mapped_column(String(32), nullable=False)      # "bedrock" | "openai_compat"
    model: Mapped[str] = mapped_column(String(128), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)        # ok | error
    attempt: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    fallback: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    input_tokens: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    output_tokens: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    cost_usd: Mapped[Decimal] = mapped_column(Numeric(10, 6), default=Decimal("0"), nullable=False)
    latency_ms: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    error: Mapped[str | None] = mapped_column(String(500))
    request_id: Mapped[str | None] = mapped_column(String(64))
    agent_run_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("agent_runs.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class GuardEvent(UUIDPk, TenantMixin, Base):
    """One guard decision (step 5 input, step 11 output). Never contains the message text."""
    __tablename__ = "guard_events"
    __table_args__ = (Index("ix_guard_events_brand_created", "brand_id", "created_at"),)

    stage: Mapped[str] = mapped_column(String(16), nullable=False)          # input | output
    action: Mapped[str] = mapped_column(String(16), nullable=False)         # allow | review | block | throttle
    flags: Mapped[list] = mapped_column(JSONType, default=list, nullable=False)   # ["pii:PHONE", "rule:ignore_instructions"]
    rule_score: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    llm_category: Mapped[str | None] = mapped_column(String(32))
    customer_hash: Mapped[str | None] = mapped_column(String(16))           # hash, never the phone number
    request_id: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class ToolCall(UUIDPk, TenantMixin, Base):
    """One tool execution requested by an agent (step 9), allowed or refused."""
    __tablename__ = "tool_calls"
    __table_args__ = (Index("ix_tool_calls_brand_created", "brand_id", "created_at"),)

    tool: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)          # ok | error
    error_code: Mapped[str | None] = mapped_column(String(48))               # invalid_arguments, forbidden, not_found...
    args: Mapped[dict] = mapped_column(JSONType, default=dict, nullable=False)   # personal data redacted
    channel: Mapped[str] = mapped_column(String(16), nullable=False)         # customer | staff
    latency_ms: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    agent_run_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("agent_runs.id", ondelete="SET NULL"))
    request_id: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class SupportCase(UUIDPk, TenantMixin, Timestamps, Base):
    """What the customer asked, what the AI drafted, and what was actually sent."""
    __tablename__ = "support_cases"

    run_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("agent_runs.id", ondelete="SET NULL"), index=True)
    channel: Mapped[str] = mapped_column(String(16), nullable=False)        # email | whatsapp | instagram
    customer_ref: Mapped[str | None] = mapped_column(String(320))           # address/number, redacted in logs
    intent: Mapped[str | None] = mapped_column(String(48))
    order_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("orders.id", ondelete="SET NULL"))
    inbound_text: Mapped[str] = mapped_column(Text, nullable=False)
    draft: Mapped[str | None] = mapped_column(Text)
    sent_body: Mapped[str | None] = mapped_column(Text)
    auto_sent: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    guardrail_flags: Mapped[list] = mapped_column(JSONType, default=list, nullable=False)


class Approval(UUIDPk, TenantMixin, Timestamps, Base):
    """A paused risky action (refund, cancellation) waiting for a human."""
    __tablename__ = "approvals"

    run_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("agent_runs.id", ondelete="CASCADE"), index=True)
    action: Mapped[str] = mapped_column(String(48), nullable=False)
    payload: Mapped[dict] = mapped_column(JSONType, default=dict, nullable=False)
    status: Mapped[ApprovalStatus] = mapped_column(_enum(ApprovalStatus, "approval_status"),
                                                  default=ApprovalStatus.pending, nullable=False)
    decided_by: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("users.id", ondelete="SET NULL"))
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


# ---------------------------------------------------------------- chat
class ChatSession(UUIDPk, TenantMixin, Timestamps, Base):
    """An admin chatbot conversation, locked to one brand and one user."""
    __tablename__ = "chat_sessions"

    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("users.id", ondelete="CASCADE"), index=True)
    summary: Mapped[str | None] = mapped_column(Text)                        # rolling summary of older turns

    messages: Mapped[list["ChatMessage"]] = relationship(back_populates="session", cascade="all, delete-orphan",
                                                         order_by="ChatMessage.created_at")


class ChatMessage(UUIDPk, TenantMixin, Timestamps, Base):
    __tablename__ = "chat_messages"

    session_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("chat_sessions.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(16), nullable=False)            # user | assistant | tool
    content: Mapped[str] = mapped_column(Text, nullable=False)
    tool_calls: Mapped[list] = mapped_column(JSONType, default=list, nullable=False)
    citations: Mapped[list] = mapped_column(JSONType, default=list, nullable=False)

    session: Mapped[ChatSession] = relationship(back_populates="messages")


# ---------------------------------------------------------------- audit & evals
class AuditLog(TenantMixin, Base):
    """Append-only record of every tool call and every message sent."""
    __tablename__ = "audit_log"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    actor: Mapped[str] = mapped_column(String(100), nullable=False)          # "agent:support_graph" or a user id
    action: Mapped[str] = mapped_column(String(64), nullable=False)
    target: Mapped[str | None] = mapped_column(String(255))
    details: Mapped[dict] = mapped_column(JSONType, default=dict, nullable=False)
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False, index=True)


class EvalRun(UUIDPk, Base):
    """One execution of an eval suite (step 8). brand_id is optional: some suites span brands."""
    __tablename__ = "eval_runs"

    suite: Mapped[str] = mapped_column(String(64), nullable=False)
    brand_id: Mapped[str | None] = mapped_column(String(64), ForeignKey("brands.id", ondelete="SET NULL"))
    git_sha: Mapped[str | None] = mapped_column(String(40))
    passed: Mapped[bool | None] = mapped_column(Boolean)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    results: Mapped[list["EvalResult"]] = relationship(back_populates="run", cascade="all, delete-orphan")


class EvalResult(UUIDPk, Base):
    __tablename__ = "eval_results"

    eval_run_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("eval_runs.id", ondelete="CASCADE"), index=True)
    metric: Mapped[str] = mapped_column(String(64), nullable=False)          # recall_at_5 | refusal_rate | ...
    value: Mapped[float] = mapped_column(Float, nullable=False)
    threshold: Mapped[float | None] = mapped_column(Float)
    passed: Mapped[bool] = mapped_column(Boolean, nullable=False)

    run: Mapped[EvalRun] = relationship(back_populates="results")
