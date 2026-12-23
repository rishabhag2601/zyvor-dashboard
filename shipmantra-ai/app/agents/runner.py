"""SupportRunner: one inbound WhatsApp message in, one decision out.

    result = runner.handle(brand_id="zyvor", customer_phone="+91 98765 43210", text="order kab aayega?")

  1. load the brand (name, settings) and the conversation's PII vault
  2. INPUT GUARD (step 5) on the raw text. Only its redacted output goes further.
  3. agent_runs row (status running)
  4. the LangGraph graph (support.py), thread = brand + hashed customer, so the conversation continues
  5. reply: citations [n] removed, placeholders restored with the customer's own details
     - auto_send / handoff / blocked  -> reply is ready to send (sending itself is step 12)
     - needs_approval                 -> nothing is sent; a human approves the draft (step 12)
  6. support_cases row (redacted text, draft, decision, flags), agent_runs row finished with
     tokens and cost summed from llm_calls, vault saved
"""
import logging
import re
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from functools import lru_cache

from langgraph.checkpoint.memory import InMemorySaver
from sqlalchemy import func, select

from app.agents.support import SupportDeps, build_support_graph
from app.agents.vault_store import MemoryVaultStore, VaultStore
from app.core.auth import TenantContext
from app.core.logging import request_id_var
from app.db.models import AgentRun, Brand, LLMCall, RunStatus, SupportCase
from app.db.session import get_sessionmaker
from app.guards.limits import customer_hash
from app.guards.output_guard import OutputGuard, normalize_citations

logger = logging.getLogger("app.agents.support")
SENDABLE = {"auto_send", "handoff", "blocked"}

# Conversation checkpoints. In memory for now (lost on restart); step 12 moves them to Postgres.
_CHECKPOINTER = InMemorySaver()


@dataclass
class SupportResult:
    decision: str                       # auto_send | needs_approval | handoff | blocked | throttled
    reason: str | None
    reply: str | None                   # ready to send to the customer (restored, no [n]); None if nothing to send
    draft: str | None                   # redacted draft with citations, for the human reviewer
    intent: dict | None
    tools: list[dict] = field(default_factory=list)
    sources: list[dict] = field(default_factory=list)
    approvals: list[str] = field(default_factory=list)
    trace: list[str] = field(default_factory=list)
    run_id: str | None = None
    case_id: str | None = None
    cost_usd: float = 0.0
    latency_ms: int = 0
    guard_flags: list[str] = field(default_factory=list)     # input guard flags (pii:PHONE, rule:..., llm:...)
    output: dict | None = None                               # output guard verdict: passed, failures, claims
    thread_id: str | None = None


def for_customer(draft: str, vault) -> str:
    """Remove citation markers (any style the model used) and restore the customer's own details."""
    text = re.sub(r"\s*\[\d+\](?:\s*\[\d+\])*", "", normalize_citations(draft)).strip()
    return vault.restore(text)


class SupportRunner:
    def __init__(self, *, guard, gateway, registry, retriever, limiter=None, vault_store: VaultStore | None = None,
                 checkpointer=None, max_tool_rounds: int = 4, history_turns: int = 6, output_guard=None,
                 record_output_event=None):
        self.guard, self.gateway, self.registry, self.retriever = guard, gateway, registry, retriever
        self.limiter, self.vault_store = limiter, vault_store or MemoryVaultStore()
        self.checkpointer = checkpointer or _CHECKPOINTER
        self.max_tool_rounds, self.history_turns = max_tool_rounds, history_turns
        self.output_guard = output_guard or OutputGuard(gateway)
        self.record_output_event = record_output_event

    def handle(self, *, brand_id: str, customer_phone: str, text: str) -> SupportResult:
        t0 = time.perf_counter()
        tenant = TenantContext(brand_id=brand_id, role="service", user_id=None, auth_type="service")
        thread_id = f"support:{brand_id}:{customer_hash(brand_id, customer_phone)}"
        vault = self.vault_store.load(thread_id)

        with get_sessionmaker()() as db:
            brand = db.get(Brand, brand_id)
            if brand is None or not brand.active:
                raise ValueError(f"brand {brand_id} not available")
            cfg = dict(brand.config or {})

            # ---- 2. the input guard, before anything else sees the message
            g = self.guard.check(tenant, customer=customer_phone, text=text, vault=vault)
            if g.action == "throttle":
                self.vault_store.save(thread_id, vault)
                return SupportResult("throttled", ",".join(g.flags), None, None, None, guard_flags=g.flags,
                                     latency_ms=int((time.perf_counter() - t0) * 1000), thread_id=thread_id)

            # ---- 3. the run record
            run = AgentRun(brand_id=brand_id, workflow="support_graph", status=RunStatus.running,
                           request_id=request_id_var.get(), prompt_version="support-v2")
            db.add(run); db.commit()

            deps = SupportDeps(tenant=tenant, brand_name=brand.name, brand_config=cfg, customer_phone=customer_phone,
                               db=db, gateway=self.gateway, registry=self.registry, retriever=self.retriever,
                               vault=vault, limiter=self.limiter, agent_run_id=run.id,
                               output_guard=self.output_guard, record_output_event=self.record_output_event,
                               today=datetime.now(timezone.utc).astimezone().strftime("%A %d %B %Y"),
                               max_tool_rounds=self.max_tool_rounds, history_turns=self.history_turns)
            graph = build_support_graph(deps, self.checkpointer)
            config = {"configurable": {"thread_id": thread_id}, "recursion_limit": 30}
            # ---- 4. the graph. Per-turn fields are reset; "history" accumulates in the checkpoint.
            try:
                state = graph.invoke({"inbound": g.text, "guard_action": g.action, "guard_flags": g.flags,
                                      "intent": None, "scratch": [], "tool_rounds": 0, "tool_log": [],
                                      "sources": [], "approvals": [], "evidence": [], "revisions": 0,
                                      "output": None, "draft": None, "decision": None, "reason": None}, config)
                status = RunStatus.waiting_approval if state["decision"] == "needs_approval" else RunStatus.succeeded
                error = None
            except Exception as exc:                   # a bug must not lose the customer's message
                logger.exception("support graph failed")
                state = {"decision": "handoff", "reason": "graph_error", "draft": None, "intent": None}
                status, error = RunStatus.failed, f"{type(exc).__name__}: {exc}"[:500]
            db.commit()                                 # approvals created by tools

            # ---- 5. reply and memory
            draft = state.get("draft")
            reply = for_customer(draft, vault) if draft and state["decision"] in SENDABLE else None
            if draft and status != RunStatus.failed:
                graph.update_state(config, {"history": [{"role": "user", "text": g.text}, {
                    "role": "assistant", "text": re.sub(r"\[\d+\]", "", normalize_citations(draft))}]})
            if reply and self.limiter is not None:
                self.limiter.record_auto_reply(brand_id, customer_phone)

            # ---- 6. records
            tokens_in, tokens_out, cost = db.execute(
                select(func.coalesce(func.sum(LLMCall.input_tokens), 0), func.coalesce(func.sum(LLMCall.output_tokens), 0),
                       func.coalesce(func.sum(LLMCall.cost_usd), 0)).where(LLMCall.agent_run_id == run.id)).one()
            latency = int((time.perf_counter() - t0) * 1000)
            run = db.get(AgentRun, run.id)
            run.status, run.error, run.latency_ms = status, error, latency
            run.tokens_in, run.tokens_out, run.cost_usd = int(tokens_in), int(tokens_out), cost
            run.finished_at = datetime.now(timezone.utc)
            case = SupportCase(brand_id=brand_id, run_id=run.id, channel="whatsapp",
                               customer_ref=customer_hash(brand_id, customer_phone),        # never the number
                               intent=(state.get("intent") or {}).get("intent"), inbound_text=g.text,  # redacted
                               draft=draft, sent_body=re.sub(r"\[\d+\]", "", normalize_citations(draft)) if reply else None,
                               auto_sent=reply is not None,
                               guardrail_flags=g.flags + [f"output:{f}" for f in (state.get("output") or {}).get("failures", [])]
                               + ([f"decision:{state.get('reason')}"] if state.get("reason") else []))
            db.add(case); db.commit()
            self.vault_store.save(thread_id, vault)

        return SupportResult(decision=state["decision"], reason=state.get("reason"), reply=reply, draft=draft,
                             intent=state.get("intent"), tools=state.get("tool_log", []),
                             sources=state.get("sources", []), approvals=state.get("approvals", []),
                             trace=deps.trace, run_id=str(run.id), case_id=str(case.id), cost_usd=float(cost),
                             latency_ms=latency, guard_flags=g.flags, output=state.get("output"), thread_id=thread_id)


@lru_cache
def get_support_runner():
    import redis
    from app.agents.vault_store import RedisVaultStore
    from app.core.config import get_settings
    from app.guards.input_guard import get_input_guard
    from app.llm.gateway import get_gateway
    from app.rag.factory import get_retriever
    from app.tools.registry import registry_for
    s = get_settings()
    guard = get_input_guard()
    from app.guards.input_guard import record_guard_event
    return SupportRunner(guard=guard, gateway=get_gateway(), registry=registry_for("support"),
                         output_guard=OutputGuard(get_gateway()), record_output_event=record_guard_event,
                         retriever=get_retriever(), limiter=guard.limiter,
                         vault_store=RedisVaultStore(redis.Redis.from_url(s.redis_url)),
                         max_tool_rounds=s.agent_max_tool_rounds, history_turns=s.agent_history_turns)
