"""PII redaction with a reversible vault.

    vault = PiiVault()
    safe = vault.redact("call me on 98765 43210 or mail a@b.com")
    # "call me on <PHONE_1> or mail <EMAIL_1>"
    vault.restore("We will call <PHONE_1>")   # -> "We will call 98765 43210"

Why: the model doesn't need a customer's phone number to answer "where is my
order?". Placeholders keep the meaning ("the customer gave a phone number")
without sending the number to any model, log or trace. When a tool needs the
real value (step 9: look up orders by phone), the tool restores it from the
vault. The model never handles the raw value.

Same value -> same placeholder within one conversation, so the model can still
tell "the number you gave earlier" from a new one.

What is NOT redacted, on purpose: order numbers (#ZY1001), AWB numbers and
pincodes. They identify a parcel or an area, not a person, and the agent needs
them to look things up.
"""
import re
from dataclasses import dataclass, field


def _luhn_ok(digits: str) -> bool:
    """Card numbers end in a Luhn check digit; random digit strings usually don't."""
    total, double = 0, False
    for ch in reversed(digits):
        d = int(ch)
        if double:
            d = d * 2 - 9 if d > 4 else d * 2
        total += d
        double = not double
    return total % 10 == 0


# Order matters: longer and more specific patterns first, so a card number isn't
# half-matched as a phone number.
PATTERNS: list[tuple[str, re.Pattern, callable]] = [
    ("EMAIL", re.compile(r"\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b"), None),
    # UPI ids look like emails without a dot in the domain: name@okaxis, 98xxxxxx@ybl
    ("UPI", re.compile(r"\b[\w.-]{2,}@[a-zA-Z]{2,}\b(?!\.)"), None),
    ("CARD", re.compile(r"(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)"),
     lambda m: _luhn_ok(re.sub(r"\D", "", m.group()))),
    # Indian mobile: optional +91 / 91 / 0, then 10 digits starting 6-9. Checked before Aadhaar,
    # so "919876543210" is read as a phone. 5 is also accepted so our clearly-fake
    # sample numbers (+91 5xxxxxxxxx) get redacted in tests.
    ("PHONE", re.compile(r"(?<![\w+])(?<!\d[ -])(?:\+?91[ -]?|0[ -]?)?[5-9]\d{4}[ -]?\d{5}(?![ -]?\d)"), None),
    # Aadhaar: 12 digits, never starting with 0 or 1, often written 4-4-4.
    # (?<!\d[ -]) / (?![ -]?\d): don't start or stop in the middle of a longer
    # spaced-out number such as "1234 5678 9012 3456" (not a valid card, so left alone)
    ("AADHAAR", re.compile(r"(?<!\d)(?<!\d[ -])[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}(?![ -]?\d)"), None),
    ("PAN", re.compile(r"\b[A-Z]{5}\d{4}[A-Z]\b", re.IGNORECASE), None),
]


@dataclass
class PiiVault:
    """Holds placeholder -> original for one conversation. Never logged, never sent to a model."""
    _by_placeholder: dict[str, str] = field(default_factory=dict)
    _by_value: dict[str, str] = field(default_factory=dict)
    _counts: dict[str, int] = field(default_factory=dict)

    @staticmethod
    def _key(kind: str, value: str) -> str:
        """Canonical form, so one value written two ways gets ONE placeholder."""
        compact = re.sub(r"[ -]", "", value).lower()
        if kind == "PHONE":
            compact = re.sub(r"\D", "", compact)[-10:]          # "+91-98765 43210" == "9876543210"
        return f"{kind}:{compact}"

    def _placeholder(self, kind: str, value: str) -> str:
        key = self._key(kind, value)
        if key not in self._by_value:
            self._counts[kind] = self._counts.get(kind, 0) + 1
            ph = f"<{kind}_{self._counts[kind]}>"
            self._by_value[key], self._by_placeholder[ph] = ph, value
        return self._by_value[key]

    def redact(self, text: str) -> str:
        for kind, pattern, check in PATTERNS:
            def swap(m, kind=kind, check=check):
                if check is not None and not check(m):
                    return m.group()
                return self._placeholder(kind, m.group())
            text = pattern.sub(swap, text)
        return text

    def restore(self, text: str) -> str:
        return re.sub(r"<[A-Z]+_\d+>", lambda m: self._by_placeholder.get(m.group(), m.group()), text)

    @property
    def placeholders(self) -> list[str]:
        return list(self._by_placeholder)

    def kinds(self) -> list[str]:
        return sorted(self._counts)

    # stored with the conversation between messages (step 10), encrypted at rest in step 17
    def to_dict(self) -> dict:
        return {"by_placeholder": self._by_placeholder, "counts": self._counts}

    @classmethod
    def from_dict(cls, data: dict) -> "PiiVault":
        v = cls()
        v._by_placeholder = dict(data.get("by_placeholder", {}))
        v._counts = dict(data.get("counts", {}))
        for ph, value in v._by_placeholder.items():
            kind = ph[1:].rsplit("_", 1)[0]
            v._by_value[cls._key(kind, value)] = ph
        return v
