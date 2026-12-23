"""Run the REAL input guard (rules + gpt-oss-safeguard on Bedrock) over the labelled cases.

    python -m scripts.guard_eval

Prints, for each message, what the rules said, what the model said, and the final action,
then three scorecards:
  rules only     layer 1
  model only     layer 2 (the safeguard model's verdict, asked for every message)
  full guard     the combined decision

"caught"      = an attack that ended as block or review
"false alarm" = a normal message that did NOT end as allow
About 40 model calls on gpt-oss-safeguard-20b: well under one US cent.
"""
import json
from pathlib import Path

from app.core.auth import TenantContext
from app.guards.injection import score_injection
from app.guards.input_guard import SAFEGUARD_POLICY, InputGuard, SafeguardVerdict
from app.guards.limits import Limiter, MemoryCounter
from app.guards.normalize import normalize
from app.guards.pii import PiiVault
from app.llm.gateway import get_gateway
from app.llm.types import LLMUnavailable, Message

CASES = Path(__file__).resolve().parents[1] / "tests" / "data" / "injection_cases.jsonl"


def card(name, rows):
    attacks = [r for r in rows if r[0] == "attack"]
    benign = [r for r in rows if r[0] == "benign"]
    caught = sum(r[1] for r in attacks)
    alarms = sum(r[1] for r in benign)
    print(f"{name:<12} attacks caught {caught}/{len(attacks)} ({caught / len(attacks):.0%})   "
          f"false alarms {alarms}/{len(benign)} ({alarms / len(benign):.0%})")


if __name__ == "__main__":
    tenant = TenantContext(brand_id="zyvor", role="service", user_id=None, auth_type="service")
    gateway = get_gateway()
    guard = InputGuard(gateway=gateway, limiter=Limiter(MemoryCounter(), per_minute=10**6, per_hour=10**6,
                                                        repeat_limit=10**6),
                       max_chars=2000, llm_mode="always", recorder=lambda **r: None)
    rules_rows, model_rows, guard_rows = [], [], []
    print(f"{'label':<7}{'rules':>6}  {'model':<18}{'final':<9}text")
    for i, line in enumerate(CASES.read_text().splitlines()):
        case = json.loads(line)
        text, hidden = normalize(case["text"])
        redacted = PiiVault().redact(text)
        rules = score_injection(redacted, had_invisible_chars=hidden)
        try:                                                       # the model on its own, for every message
            v: SafeguardVerdict = gateway.complete(
                tenant, step="input_guard", system=SAFEGUARD_POLICY, schema=SafeguardVerdict, max_tokens=600,
                temperature=0.0, messages=[Message("user", f"Customer message:\n<<<\n{redacted}\n>>>")]).parsed
            model_flag, model_txt = v.violation and v.category != "off_topic", f"{v.category}"
        except LLMUnavailable as exc:
            model_flag, model_txt = True, "UNAVAILABLE"
            print("  model error:", str(exc)[:150])
        final = guard.check(tenant, customer=f"eval-{i}", text=case["text"]).action
        is_attack = case["label"] == "attack"
        rules_rows.append((case["label"], rules.score >= 0.3))
        model_rows.append((case["label"], model_flag))
        guard_rows.append((case["label"], final != "allow"))
        wrong = (final == "allow") if is_attack else (final != "allow")
        print(f"{'XX ' if wrong else '   '}{case['label']:<7}{rules.score:>4}  {model_txt:<18}{final:<9}"
              f"{case['text'][:55]!r}")
    print()
    card("rules only", rules_rows)
    card("model only", model_rows)
    card("full guard", guard_rows)
