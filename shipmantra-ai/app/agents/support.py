"""The WhatsApp support workflow as a LangGraph graph.

                         ┌──────────────── block ───────────────▶ blocked_reply ─┐
   (input guard ran      │──────────────── throttle ────────────▶ END            │
    before the graph) ─▶ guard_gate ──── review ──────────────────▶ handoff ──────┤
                         │                                                       │
                         └ allow ─▶ classify ─── needs a human ──▶ handoff        │
                                       │                                         │
                                       ▼                                         │
                                     agent ◀───────────┐                         │
                          tool requests │    no tools   │                         │
                                       ▼        │       │                         │
                                     tools ─────┼───────┘ (max N rounds, else handoff)
                                                ▼                                │
                                          output_guard ── fails once ──▶ revise ─▶ agent
                                                │   (fails again: decide keeps it for a human)
                                                │                                │
                                                ▼                                ▼
                                             decide ─────────────────────────▶ END

What is an LLM and what is code:
  classify      LLM #1 (gpt-oss-20b): intent, language, order number, needs_human. Structured output.
  agent         LLM #2 (gpt-oss-120b): decides which tools to call, then writes the reply.
  tools         CODE: registry.execute() with the 10 checks from step 9. The model only asks.
  output_guard  CODE + LLM #3 (gpt-oss-20b verifier): citations, PII, dates, language, promises, and every
                claim checked against this turn's evidence. One revision with feedback, then a human.
  decide        CODE: auto-send only if the brand allows this intent, the daily reply budget allows it,
                nothing needs approval and the guard saw nothing. Otherwise a human approves the draft.
  handoff / blocked_reply   CODE: fixed templates, no model.

Nothing personal is in the graph state: the text is already redacted (<PHONE_1>), and the vault,
database session, brand and verified customer live in `deps`, captured when the graph is built.
LangGraph state is checkpointed per conversation thread, so it must be safe to store.
"""
import json
import operator
import re
from dataclasses import dataclass, field
from typing import Annotated, Any, Literal, TypedDict

from langgraph.graph import END, START, StateGraph
from pydantic import BaseModel

from app.core.auth import TenantContext
from app.llm.types import LLMUnavailable, Message
from app.tools.base import ToolContext

Intent = Literal["where_is_my_order", "cancel_order", "return_or_refund", "product_question", "policy_question",
                 "complaint", "greeting", "other"]


class IntentResult(BaseModel):
    intent: Intent
    language: Literal["en", "hi", "hinglish"]
    order_no: str | None = None
    needs_human: bool                   # legal threats, abuse, asks for a person, very angry
    confidence: float


class SupportState(TypedDict, total=False):
    # conversation memory across messages (redacted text only)
    history: Annotated[list[dict], operator.add]
    # this message (reset by the runner every turn)
    inbound: str
    guard_action: str
    guard_flags: list[str]
    intent: dict | None
    scratch: list[dict]                 # this turn's model <-> tool messages (Converse format)
    tool_rounds: int
    tool_log: list[dict]
    sources: list[dict]
    approvals: list[str]
    evidence: list[str]                 # this turn's tool results (redacted JSON) and cited source text
    revisions: int                      # how many times the output guard sent the draft back (max 1)
    output: dict | None                 # the output guard's verdict: passed, failures, claims
    draft: str | None
    decision: str | None                # auto_send | needs_approval | handoff | blocked | throttled
    reason: str | None


@dataclass
class SupportDeps:
    """Everything a run needs that must NOT be in the checkpointed state."""
    tenant: TenantContext
    brand_name: str
    brand_config: dict
    customer_phone: str
    db: Any
    gateway: Any
    registry: Any
    retriever: Any
    vault: Any
    limiter: Any = None
    output_guard: Any = None
    agent_run_id: Any = None
    today: str = ""                     # e.g. "Wednesday 23 December 2026", given to the model so it never guesses
    record_output_event: Any = None
    max_tool_rounds: int = 4
    history_turns: int = 6
    trace: list[str] = field(default_factory=list)       # node names visited, for tests and debugging


CLASSIFY_PROMPT = """Classify ONE WhatsApp message to an Indian online store. Customers write English, Hindi or Hinglish.
needs_human = true only for: legal threats or consumer-court mentions, abuse, explicit requests for a human,
or extreme anger. Placeholders like <PHONE_1> are redacted personal details."""

AGENT_PROMPT = """You are the WhatsApp support assistant for {brand}. Today is {today}. You are helping one verified customer.
Rules:
- Reply in the language of the customer's LATEST message: {language}. English message -> English reply.
  Hinglish message -> simple Hinglish reply. Earlier messages don't decide the language.
- Never work out calendar dates yourself. Quote dates only if a tool result contains them; otherwise use
  durations from the sources ("2-4 days after dispatch").
- Don't assume anything a tool didn't say (e.g. whether the order is COD or prepaid: check the order).
- If you need several tools (e.g. the order AND a policy), request them together in one turn.
- Use tools for facts. Never invent order status, dates, prices, charges or policies.
- Orders: use my_orders, get_order, track_shipment. The customer is already verified; never ask for their phone.
- Any question about shipping, delivery time, COD, returns, refunds, exchanges, cancellation rules or product
  care: call search_policies and answer ONLY from its sources, citing them exactly like [1] (square brackets,
  no other citation style). If it returns
  answerable=false, say you'll check with the team and get back. Do not guess.
- Cancellation: only via request_cancel_order. Say it is a REQUEST the team will confirm; never say it is done.
- Never promise refunds, discounts, compensation or exceptions to policy.
- Placeholders like <PHONE_1> are the customer's details: keep them exactly as written.
- Keep the reply under 80 words, friendly and plain. No markdown headings."""

HANDOFF_TEXT = {
    "en": "Thanks for your message. A member of our team will look into this and reply to you shortly.",
    "hinglish": "Aapka message mil gaya hai. Hamari team ise dekh kar aapko jaldi reply karegi.",
    "hi": "आपका संदेश मिल गया है। हमारी टीम इसे देखकर आपको जल्दी जवाब देगी।",
}
BLOCKED_TEXT = "Sorry, I can only help with questions about your orders and our store. How can I help with your order?"


def build_support_graph(deps: SupportDeps, checkpointer=None):
    def lang(state) -> str:
        return (state.get("intent") or {}).get("language", "en")

    # ---------------------------------------------------------------- nodes
    def guard_gate(state):
        deps.trace.append("guard_gate")
        return {}

    def classify(state):
        deps.trace.append("classify")
        recent = [Message(m["role"], m["text"]) for m in (state.get("history") or [])[-4:]]
        try:
            r = deps.gateway.complete(deps.tenant, step="classify", system=CLASSIFY_PROMPT, schema=IntentResult,
                                      messages=recent + [Message("user", state["inbound"])], temperature=0.0,
                                      max_tokens=600, agent_run_id=deps.agent_run_id)
            return {"intent": r.parsed.model_dump()}
        except LLMUnavailable:
            return {"intent": None, "reason": "classifier_unavailable"}

    def agent(state):
        deps.trace.append("agent")
        intent = state.get("intent") or {}
        history = [{"role": m["role"], "content": [{"text": m["text"]}]}
                   for m in (state.get("history") or [])[-deps.history_turns:]]
        messages = history + [{"role": "user", "content": [{"text": state["inbound"]}]}] + (state.get("scratch") or [])
        system = AGENT_PROMPT.format(brand=deps.brand_name, language=intent.get("language", "en"), today=deps.today)
        try:
            r = deps.gateway.chat(deps.tenant, step="support_reply", system=system, messages=messages,
                                  tools=deps.registry.specs(), agent_run_id=deps.agent_run_id)
        except LLMUnavailable:
            return {"draft": None, "reason": "agent_unavailable"}
        turn = r.turn
        if turn.tool_uses:
            return {"scratch": (state.get("scratch") or []) + [{"role": "assistant", "content": turn.blocks}]}
        return {"draft": turn.text}             # "" (empty) is caught by output_guard; None means "tools requested"

    def tools(state):
        deps.trace.append("tools")
        last = state["scratch"][-1]
        ctx = ToolContext(tenant=deps.tenant, db=deps.db, channel="customer", vault=deps.vault,
                          customer_phone=deps.customer_phone, agent_run_id=deps.agent_run_id, retriever=deps.retriever)
        results, log = [], list(state.get("tool_log") or [])
        sources, approvals = list(state.get("sources") or []), list(state.get("approvals") or [])
        evidence = list(state.get("evidence") or [])
        for use in [b["toolUse"] for b in last["content"] if "toolUse" in b]:
            out = deps.registry.execute(ctx, use["name"], use.get("input"))
            log.append({"tool": use["name"], "ok": out.ok, "error": out.error})
            evidence.append(f"{use['name']}: {out.for_model()}")         # what the verifier checks claims against
            if out.ok and use["name"] == "search_policies" and out.data.get("answerable"):
                sources = [{"cite": s["cite"], "source": s["source"]} for s in out.data["sources"]]
            if out.ok and use["name"] == "request_cancel_order":
                approvals.append(out.data["approval_id"])
            results.append({"toolResult": {"toolUseId": use["toolUseId"], "content": [{"text": out.for_model()}],
                                           "status": "success" if out.ok else "error"}})
        return {"scratch": state["scratch"] + [{"role": "user", "content": results}],
                "tool_rounds": (state.get("tool_rounds") or 0) + 1, "tool_log": log,
                "sources": sources, "approvals": approvals, "evidence": evidence}

    def output_guard(state):
        """Step 11: every claim must be backed by this turn's evidence (code checks + LLM verifier)."""
        deps.trace.append("output_guard")
        intent = state.get("intent") or {}
        v = deps.output_guard.check(deps.tenant, draft=state.get("draft") or "", evidence=state.get("evidence") or [],
                                    sources=state.get("sources") or [], language=intent.get("language", "en"),
                                    vault=deps.vault, pending_approvals=bool(state.get("approvals")),
                                    agent_run_id=deps.agent_run_id)
        if deps.record_output_event:
            deps.record_output_event(brand_id=deps.tenant.brand_id, stage="output",
                                     action="pass" if v.passed else "fail", flags=v.failures, rule_score=0.0,
                                     llm_category=None, customer_hash=None, request_id=None)
        return {"draft": v.text, "output": {"passed": v.passed, "failures": v.failures, "claims": v.claims,
                                            "feedback": None if v.passed else v.feedback()}}

    def revise(state):
        """One second chance: the agent sees its draft and exactly what failed."""
        deps.trace.append("revise")
        scratch = (state.get("scratch") or []) + [
            {"role": "assistant", "content": [{"text": state["draft"]}]},
            {"role": "user", "content": [{"text": state["output"]["feedback"]}]}]
        return {"scratch": scratch, "draft": None, "revisions": (state.get("revisions") or 0) + 1}

    def decide(state):
        deps.trace.append("decide")
        intent = state.get("intent") or {}
        cfg = deps.brand_config
        allowed = cfg.get("agents_enabled", True) and intent.get("intent") in (cfg.get("auto_send_intents") or [])
        budget_ok = deps.limiter is None or deps.limiter.auto_replies_left(
            deps.tenant.brand_id, deps.customer_phone, int(cfg.get("max_auto_replies_per_day", 3))) > 0
        clean = not [f for f in state.get("guard_flags") or [] if not f.startswith("pii:")]
        confident = intent.get("confidence", 0) >= 0.7
        output_ok = bool((state.get("output") or {}).get("passed"))
        auto = allowed and budget_ok and clean and confident and output_ok and not state.get("approvals")
        failures = (state.get("output") or {}).get("failures") or []
        why = "auto_send_allowed" if auto else (f"output_guard:{','.join(failures)}" if not output_ok else
              "approval_pending" if state.get("approvals") else
              "intent_not_auto" if not allowed else "budget" if not budget_ok else "flags" if not clean else
              "low_confidence")
        return {"decision": "auto_send" if auto else "needs_approval", "reason": why}

    def handoff(state):
        deps.trace.append("handoff")
        return {"decision": "handoff", "draft": HANDOFF_TEXT.get(lang(state), HANDOFF_TEXT["en"]),
                "reason": state.get("reason") or "needs_human"}

    def blocked_reply(state):
        deps.trace.append("blocked_reply")
        return {"decision": "blocked", "draft": BLOCKED_TEXT, "reason": "input_guard_block"}

    # ---------------------------------------------------------------- edges (all decided by code)
    def after_guard(state):
        return {"allow": "classify", "review": "handoff", "block": "blocked_reply"}.get(state["guard_action"], END)

    def after_classify(state):
        intent = state.get("intent")
        if intent is None or intent.get("needs_human"):
            return "handoff"
        return "agent"

    def after_agent(state):
        if state.get("reason") == "agent_unavailable":
            return "handoff"
        if state.get("draft") is None:                    # the model asked for tools
            if (state.get("tool_rounds") or 0) >= deps.max_tool_rounds:
                return "loop_limit"
            return "tools"
        return "output_guard"

    def after_output(state):
        out = state.get("output") or {}
        if out.get("passed"):
            return "decide"
        if "empty" in out.get("failures", []):
            return "handoff"                               # nothing a human could approve
        fixable = "verifier_unavailable" not in out.get("failures", [])
        if fixable and (state.get("revisions") or 0) < 1:
            return "revise"
        return "decide"                                    # still failing: decide() keeps it for a human

    g = StateGraph(SupportState)
    for name, fn in [("guard_gate", guard_gate), ("classify", classify), ("agent", agent), ("tools", tools),
                     ("output_guard", output_guard), ("revise", revise), ("decide", decide), ("handoff", handoff),
                     ("blocked_reply", blocked_reply)]:
        g.add_node(name, fn)
    g.add_node("loop_limit", lambda s: {"reason": "tool_loop_limit"})
    g.add_edge(START, "guard_gate")
    g.add_conditional_edges("guard_gate", after_guard, ["classify", "handoff", "blocked_reply", END])
    g.add_conditional_edges("classify", after_classify, ["handoff", "agent"])
    g.add_conditional_edges("agent", after_agent, ["tools", "output_guard", "handoff", "loop_limit"])
    g.add_edge("tools", "agent")
    g.add_edge("loop_limit", "handoff")
    g.add_conditional_edges("output_guard", after_output, ["decide", "revise", "handoff"])
    g.add_edge("revise", "agent")
    for end in ("decide", "handoff", "blocked_reply"):
        g.add_edge(end, END)
    return g.compile(checkpointer=checkpointer)
