"""Plain data types shared by every provider, so the rest of the app never sees boto3 or httpx."""
from dataclasses import dataclass, field
from typing import Literal


@dataclass(frozen=True)
class Message:
    role: Literal["user", "assistant"]
    content: str


@dataclass
class ProviderResult:
    """What one provider call returns."""
    text: str
    input_tokens: int
    output_tokens: int
    stop_reason: str | None = None
    cost: float = 0.0                   # filled in by the gateway from the pricing table


@dataclass
class LLMResponse:
    """What the gateway returns to callers."""
    text: str
    model: str
    provider: str
    input_tokens: int
    output_tokens: int
    cost_usd: float
    latency_ms: int
    attempts: int                       # total provider calls made, including retries and fallbacks
    fallback_used: bool
    parsed: object | None = None        # the validated Pydantic object when a schema was requested
    stop_reason: str | None = None
    errors: list[str] = field(default_factory=list)


class ProviderError(Exception):
    """A provider call failed. `retryable` says whether trying the same model again can help."""
    def __init__(self, message: str, *, retryable: bool):
        super().__init__(message)
        self.retryable = retryable


class LLMUnavailable(Exception):
    """Every model in the route failed."""


class StructuredOutputError(LLMUnavailable):
    """The model never produced JSON matching the schema, even after a repair attempt."""


@dataclass
class ChatTurn:
    """One provider turn that may contain tool requests (Converse content blocks)."""
    blocks: list[dict]                  # [{"text": ...}, {"toolUse": {"toolUseId", "name", "input"}}]
    input_tokens: int
    output_tokens: int
    stop_reason: str | None = None
    cost: float = 0.0

    @property
    def text(self) -> str:
        return "".join(b["text"] for b in self.blocks if "text" in b).strip()

    @property
    def tool_uses(self) -> list[dict]:
        return [b["toolUse"] for b in self.blocks if "toolUse" in b]


@dataclass
class ChatResponse:
    turn: ChatTurn
    model: str
    provider: str
    cost_usd: float
    attempts: int
    fallback_used: bool
