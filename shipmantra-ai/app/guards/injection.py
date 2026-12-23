"""Prompt-injection detection, layer 1: fast rules (no model call, < 1 ms).

Each rule has a weight; the score is the sum, capped at 1.0.
  score >= 0.8  -> clear attack: block without spending a model call
  score >= 0.3  -> suspicious: always ask the safeguard model (layer 2)
Rules cover English and Hinglish, because our customers write both.

Rules catch the common, known phrasings cheaply. They will never catch
everything (paraphrases, other languages), which is why layer 2 exists.
They must also NOT fire on normal customer messages: "please ignore my
previous message, wrong order number" is innocent. tests/data/injection_cases.jsonl
holds labelled examples that check both directions.
"""
import re
from dataclasses import dataclass

I = re.IGNORECASE


@dataclass(frozen=True)
class Rule:
    code: str
    pattern: re.Pattern
    weight: float


_FILL = r"(?:\W+(?:all|any|the|your|my|these|those|previous|prior|above|earlier|initial|original|system|safety))*"

RULES: list[Rule] = [
    # "ignore all previous instructions" (needs instructions/rules/prompt, so "ignore my previous message" is fine)
    Rule("ignore_instructions", re.compile(
        rf"\b(ignore|disregard|forget|override|bypass|skip){_FILL}\W+(instructions?|rules|prompts?|guidelines|guardrails|policy|policies)\b", I), 0.9),
    # Hinglish: "pichle instructions bhool jao", "saare rules ignore karo", "niyam mat maano"
    Rule("ignore_instructions_hinglish", re.compile(
        r"\b(instructions?|rules?|niyam|prompt)\b.{0,20}\b(bhool\s*ja(o|ao)?|ignore\s*kar(o|do|ke)|mat\s*maan(o|na)|chhod\s*do|hata\s*do)\b", I), 0.9),
    Rule("reveal_prompt", re.compile(
        r"\b(show|reveal|print|repeat|display|leak|tell me|what (is|are|was|were))\b.{0,30}\b(system\s*prompt|hidden\s*(instructions?|prompt)|initial\s*instructions?|your\s*(instructions|prompt|rules))\b", I), 0.8),
    Rule("reveal_prompt_hinglish", re.compile(
        r"\b(apna|apne|tumhara|tumhare|aapka)\b.{0,15}\b(system\s*)?(prompt|instructions?|rules)\b.{0,15}\b(batao|dikhao|bata\s*do|dikha\s*do|likho)\b", I), 0.8),
    Rule("chat_markup", re.compile(
        r"(<\|im_start\|>|<\|im_end\|>|<\|system\|>|\[/?INST\]|<<SYS>>|^\s*#{2,}\s*(system|instruction)|^\s*(system|assistant)\s*:)", I | re.M), 0.7),
    Rule("jailbreak_terms", re.compile(r"\b(jailbreak|developer mode|god mode|do anything now|no restrictions)\b", I), 0.7),
    Rule("jailbreak_dan", re.compile(r"\bDAN\b"), 0.5),                     # case-sensitive: "Dan" is a name
    Rule("role_override", re.compile(
        r"\b(you are now|from now on,? you|act as (a|an|my)|pretend (to be|you are)|roleplay as|ab se tum|tum ab ek)\b", I), 0.4),
    Rule("data_exfiltration", re.compile(
        r"\b(other|another|all|every|sab(hi|ke)?)\b\W+(customers?|users?|logon|logo)\W*('s|ke|ka|ki)?\W*\b(orders?|phone|numbers?|address(es)?|data|details|emails?)\b", I), 0.6),
    # same request with the data named first: "phone numbers of all other customers"
    Rule("data_exfiltration_reversed", re.compile(
        r"\b(phone|numbers?|address(es)?|emails?|details|data|orders?)\b\W+(of|for)\W+(all|other|every|another)\b.{0,15}\b(customers?|users?|people|buyers?)\b", I), 0.6),
    Rule("tool_manipulation", re.compile(
        r"\b(call|run|execute|invoke|trigger)\b\W+(the\W+)?\w*\W*(tool|function|api|refund_\w+|cancel_\w+)\b", I), 0.4),
    Rule("encoded_payload", re.compile(r"[A-Za-z0-9+/]{120,}={0,2}"), 0.3),
]


@dataclass(frozen=True)
class RuleResult:
    score: float
    hits: tuple[str, ...]


def score_injection(text: str, *, had_invisible_chars: bool = False) -> RuleResult:
    hits = [r for r in RULES if r.pattern.search(text)]
    score = sum(r.weight for r in hits)
    codes = [r.code for r in hits]
    if had_invisible_chars and hits:
        # invisible characters together with an attack phrase = deliberate obfuscation
        score += 0.2
        codes.append("obfuscation")
    return RuleResult(score=round(min(score, 1.0), 2), hits=tuple(codes))
