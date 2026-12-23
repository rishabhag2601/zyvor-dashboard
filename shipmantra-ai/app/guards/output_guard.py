"""The output guard: nothing reaches a customer unless its claims are backed by evidence.

Runs on every draft the support agent writes, BEFORE the send/approve decision.

  1. normalize    citation styles the model invents (【3】, 【3†source】, [^3], ［3］) -> [3]
  2. code checks  (fast, deterministic)
       empty / too long
       invalid_citation     [n] that no tool returned
       missing_citation     policy sources were used but nothing is cited
       pii_in_draft         a raw phone / email / card number in the text (models only ever see placeholders)
       unknown_placeholder  <PHONE_7> that isn't in this conversation's vault
       unsupported_date     a calendar date ("Dec 23", "25/12") that appears in no tool result or source
       done_claim           "cancelled / refund processed / ho gaya" while the action is only a pending request
       promise              refunds, discounts, compensation, "free" promised in the reply
       wrong_language       English question answered in Hinglish or the other way round
  3. LLM verifier  (gpt-oss-20b, structured) lists every factual claim in the draft and whether the
                   EVIDENCE (tool results + cited sources) supports it. Code then decides: any
                   unsupported claim about dates, numbers, money, delivery time, payment type, order
                   status or policy fails the draft.
                   Verifier unavailable -> FAIL CLOSED: the draft can't be auto-sent.

Result: OutputVerdict(passed, failures, claims). The graph gives the agent ONE chance to revise
with the failures as feedback; if it still fails, a human reviews the draft.
"""
import re
from dataclasses import dataclass, field
from typing import Literal

from pydantic import BaseModel

from app.guards.pii import PATTERNS as PII_PATTERNS
from app.llm.types import LLMUnavailable, Message

MAX_CHARS = 1200

# ------------------------------------------------------------------ citations
_CITE_VARIANTS = [
    re.compile(r"【\s*(\d+)[^】]*】"),             # gpt-oss style: 【3】 or 【3†source】
    re.compile(r"\[\^(\d+)\]"),                    # [^3]
    re.compile(r"［\s*(\d+)\s*］"),                 # full-width brackets
    re.compile(r"\[\s*(\d+)\s*\]"),                # [ 3 ]
]


def normalize_citations(text: str) -> str:
    for pat in _CITE_VARIANTS:
        text = pat.sub(lambda m: f"[{m.group(1)}]", text)
    return text


def cited(text: str) -> set[int]:
    return {int(n) for n in re.findall(r"\[(\d+)\]", text)}


# ------------------------------------------------------------------ language
_HINGLISH = set("""hai hain ka ki ke ko kya kab kaise mein se aur ho hoga hogi tha thi nahi nahin aap aapka aapki
aapke hum hamari hamara karo kare karenge kar diya gaya gayi din jaldi bhej abhi lekin iska matlab jab tak bhi
wala wali raha rahi sakte sakta milega""".split())


def detect_language(text: str) -> str:
    if re.search(r"[\u0900-\u097F]", text):
        return "hi"
    words = re.findall(r"[a-z]+", text.lower())
    if not words:
        return "en"
    share = sum(w in _HINGLISH for w in words) / len(words)
    return "hinglish" if share >= 0.12 else "en"


# ------------------------------------------------------------------ dates
_MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec"
_DATE_PATTERNS = [
    re.compile(rf"\b(\d{{1,2}})\s*(?:-|–|to)?\s*(?:\d{{1,2}}\s*)?({_MONTHS})[a-z]*\b", re.I),     # 23 Dec, 23-25 Dec
    re.compile(rf"\b({_MONTHS})[a-z]*\.?\s*(\d{{1,2}})(?:\s*[-–‑]\s*(\d{{1,2}}))?(?!\d)", re.I),  # Dec 23, Dec 23-25
    # day/month needs a slash, or a full d-m-y: "2-4 days" is a RANGE, not 2 April
    re.compile(r"\b(\d{1,2})(?:/(\d{1,2})(?:/\d{2,4})?|-(\d{1,2})-\d{2,4})(?!\d)"),             # 25/12, 25-12-2026
    re.compile(r"(?<!\d)(20\d\d)-(\d{2})-(\d{2})(?!\d)"),                                          # ISO, also 2026-12-26T11:00
]
_MONTH_NUM = {m: i for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct",
                                          "nov", "dec"], 1)}


def date_keys(text: str) -> set[tuple[int, int]]:
    """Every (month, day) mentioned, whatever the format."""
    keys = set()
    for m in _DATE_PATTERNS[0].finditer(text):
        keys.add((_MONTH_NUM[m.group(2).lower()[:3]], int(m.group(1))))
    for m in _DATE_PATTERNS[1].finditer(text):
        month = _MONTH_NUM[m.group(1).lower()[:3]]
        keys.add((month, int(m.group(2))))
        if m.group(3):
            keys.add((month, int(m.group(3))))        # the end of a range: "Dec 23-25"
    for m in _DATE_PATTERNS[2].finditer(text):
        d, mo = int(m.group(1)), int(m.group(2) or m.group(3))
        if 1 <= mo <= 12 and 1 <= d <= 31:
            keys.add((mo, d))                       # Indian format: day/month
    for m in _DATE_PATTERNS[3].finditer(text):
        keys.add((int(m.group(2)), int(m.group(3))))
    return keys


# ------------------------------------------------------------------ promises and "done" claims
_PROMISE = re.compile(
    r"\b(refund (?:will be|is being|has been|is) (?:processed|initiated|approved|issued|credited)|full refund|"
    r"(?:we|i) (?:will|'ll) (?:refund|give you|offer you|waive)|discount|coupon code|compensation|"
    r"free (?:of cost|replacement|delivery for you)|paisa wapas (?:kar|mil) (?:denge|jayega)|"
    r"refund (?:kar|de) (?:denge|diya)|muft)\b", re.I)
_DONE = re.compile(
    r"\b(has been cancel+ed|is cancel+ed|cancel+ed your order|order (?:is |has been )?cancel+ed|"
    r"cancel (?:kar diya|ho gaya|ho chuka)|cancel ho gay[ai])\b", re.I)


# ------------------------------------------------------------------ the LLM verifier
ClaimKind = Literal["date", "number", "money", "delivery_time", "payment", "order_status", "policy", "promise",
                    "other"]


class Claim(BaseModel):
    quote: str                  # the exact words from the draft
    kind: ClaimKind
    supported: bool             # does the EVIDENCE say this?


class VerifierResult(BaseModel):
    claims: list[Claim]


VERIFIER_PROMPT = """You check a customer-support reply against EVIDENCE before it is sent.
List every factual claim in the REPLY: dates, numbers, money, delivery times, payment type (COD/prepaid),
order status, policy statements, and promises. For each, set supported=true ONLY if the EVIDENCE states it
(same meaning, any language). A calendar date the evidence doesn't contain is NOT supported, even if it
could be calculated. An assumption (e.g. "prepaid" when the evidence doesn't say) is NOT supported.
Greetings, apologies and "we will check / a team member will reply" are not claims: leave them out.
Placeholders like <PHONE_1> are fine. Return only the JSON."""

CRITICAL = {"date", "number", "money", "delivery_time", "payment", "order_status", "policy", "promise"}


@dataclass
class OutputVerdict:
    passed: bool
    text: str                                     # normalized draft
    failures: list[str] = field(default_factory=list)
    claims: list[dict] = field(default_factory=list)
    verifier_ran: bool = False

    def feedback(self) -> str:
        """What the agent is told when it gets one chance to revise."""
        lines = [f"- {f}" for f in self.failures]
        lines += [f"- unsupported {c['kind']}: \"{c['quote']}\"" for c in self.claims if not c["supported"]]
        return ("Your reply was NOT sent because it failed checks:\n" + "\n".join(lines) +
                "\nRewrite it using ONLY facts in the tool results and sources. Cite sources as [n]. "
                "Don't state calendar dates unless a tool result contains them. Don't promise refunds, "
                "discounts or completed actions. Reply in the customer's language.")


class OutputGuard:
    def __init__(self, gateway=None, *, use_llm: bool = True):
        self.gateway, self.use_llm = gateway, use_llm and gateway is not None

    def check(self, tenant, *, draft: str, evidence: list[str], sources: list[dict], language: str,
              vault=None, pending_approvals: bool = False, agent_run_id=None) -> OutputVerdict:
        text = normalize_citations(draft or "").strip()
        failures: list[str] = []
        if not text:
            return OutputVerdict(False, text, ["empty"])
        if len(text) > MAX_CHARS:
            failures.append("too_long")
        known = {s["cite"] for s in sources}
        if cited(text) - known:
            failures.append("invalid_citation")
        if known and not cited(text):
            failures.append("missing_citation")
        for kind, pattern, check in PII_PATTERNS:
            for m in pattern.finditer(text):
                if check is None or check(m):
                    failures.append(f"pii_in_draft:{kind}")
                    break
        placeholders = set(re.findall(r"<[A-Z]+_\d+>", text))
        if vault is not None and placeholders - set(vault.placeholders):
            failures.append("unknown_placeholder")
        evidence_text = "\n".join(evidence)
        if date_keys(text) - date_keys(evidence_text):
            failures.append("unsupported_date")
        if _DONE.search(text) and pending_approvals:
            failures.append("done_claim")
        elif _DONE.search(text) and "cancel" not in evidence_text.lower():
            failures.append("done_claim")
        if _PROMISE.search(text):
            failures.append("promise")
        if language in ("en", "hinglish", "hi"):
            got = detect_language(re.sub(r"<[A-Z]+_\d+>|\[\d+\]|#?[A-Z]{2}\d+", " ", text))
            if (language == "en") != (got == "en"):
                failures.append(f"wrong_language:{got}")

        claims, ran = [], False
        if self.use_llm:
            try:
                r = self.gateway.complete(
                    tenant, step="verify_output", system=VERIFIER_PROMPT, schema=VerifierResult, temperature=0.0,
                    max_tokens=1500, agent_run_id=agent_run_id,
                    messages=[Message("user", f"EVIDENCE:\n<<<\n{evidence_text[:12000]}\n>>>\n\nREPLY:\n<<<\n{text}\n>>>")])
                claims = [c.model_dump() for c in r.parsed.claims]
                ran = True
                if any(not c["supported"] and c["kind"] in CRITICAL for c in claims):
                    failures.append("unsupported_claim")
            except LLMUnavailable:
                failures.append("verifier_unavailable")            # fail closed
        return OutputVerdict(not failures, text, failures, claims, ran)
