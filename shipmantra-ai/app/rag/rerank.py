"""Rerankers: re-score the top candidates by reading query and chunk TOGETHER.

Embedding search compares two vectors made separately ("bi-encoder"): fast, but it never
sees the question and the chunk side by side. A reranker ("cross-encoder") reads both at
once and scores relevance much more precisely, but is slower, so it only re-scores the
~20 candidates that hybrid search already found.

BedrockReranker   Bedrock's Rerank API (bedrock-agent-runtime.rerank), e.g. Cohere Rerank 3.5
                  or Amazon Rerank. Check availability in your region first (see docs/STEP-07.md).
NoReranker        keep the hybrid order (default until a rerank model is confirmed in Mumbai).
LLMReranker       ask a small LLM (gpt-oss-20b via the gateway) to grade each candidate 0-3.
                  Works in any region, costs one small call per question.
"""
import time
from decimal import Decimal
from typing import Protocol

from pydantic import BaseModel

from app.llm.types import ProviderError


class Reranker(Protocol):
    name: str

    def rerank(self, query: str, texts: list[str], *, top_n: int, brand_id: str) -> list[tuple[int, float]] | None:
        """[(index into texts, relevance 0..1)] best first, or None to keep the current order."""


class NoReranker:
    name = "none"

    def rerank(self, query, texts, *, top_n, brand_id):
        return None


class BedrockReranker:
    def __init__(self, *, model_id: str, region: str, session_factory, recorder=None, price_per_1k_queries: float = 2.0):
        # Rerank is billed per query (per 100 documents); the price here is only for our own cost log.
        self.name, self.model_id, self.region = f"bedrock:{model_id}", model_id, region
        self._session_factory, self._client = session_factory, None
        self.price = price_per_1k_queries / 1000
        if recorder is None:
            from app.llm.gateway import record_call
            recorder = record_call
        self.recorder = recorder

    @property
    def client(self):
        if self._client is None:
            self._client = self._session_factory().client("bedrock-agent-runtime", region_name=self.region)
        return self._client

    def rerank(self, query, texts, *, top_n, brand_id):
        from botocore.exceptions import BotoCoreError, ClientError
        t0 = time.perf_counter()
        row = dict(brand_id=brand_id, step="rerank", provider="bedrock", model=self.model_id, attempt=1,
                   input_tokens=0, output_tokens=0)
        try:
            resp = self.client.rerank(
                queries=[{"type": "TEXT", "textQuery": {"text": query}}],
                sources=[{"type": "INLINE", "inlineDocumentSource": {"type": "TEXT", "textDocument": {"text": t}}}
                         for t in texts],
                rerankingConfiguration={"type": "BEDROCK_RERANKING_MODEL", "bedrockRerankingConfiguration": {
                    "numberOfResults": min(top_n, len(texts)),
                    "modelConfiguration": {"modelArn": f"arn:aws:bedrock:{self.region}::foundation-model/{self.model_id}"}}})
        except (ClientError, BotoCoreError) as exc:
            code = getattr(exc, "response", {}).get("Error", {}).get("Code", type(exc).__name__)
            self.recorder(**row, status="error", error=f"rerank {code}", cost_usd=Decimal("0"),
                          latency_ms=int((time.perf_counter() - t0) * 1000))
            raise ProviderError(f"rerank {code}", retryable=False) from None
        self.recorder(**row, status="ok", error=None, cost_usd=Decimal(str(self.price)),
                      latency_ms=int((time.perf_counter() - t0) * 1000))
        return [(r["index"], float(r["relevanceScore"])) for r in resp["results"]]


class _Grades(BaseModel):
    grades: list[int]           # one 0-3 grade per passage, in order


class LLMReranker:
    """Listwise grading by an LLM: 3 = directly answers, 2 = closely related, 1 = same topic, 0 = unrelated."""
    name = "llm"
    PROMPT = ("You grade search results for a customer-support assistant of an Indian online store. "
              "For EACH passage, give one integer: 3 = it directly answers the question, 2 = closely related, "
              "1 = same general topic only, 0 = unrelated. Return exactly one grade per passage, in order.")

    def __init__(self, gateway, *, max_candidates: int = 12, passage_chars: int = 500):
        self.gateway, self.max_candidates, self.passage_chars = gateway, max_candidates, passage_chars

    def rerank(self, query, texts, *, top_n, brand_id):
        from app.core.auth import TenantContext
        from app.llm.types import LLMUnavailable, Message
        texts = texts[: self.max_candidates]
        listing = "\n\n".join(f"<passage {i}>\n{t[: self.passage_chars]}\n</passage {i}>" for i, t in enumerate(texts))
        tenant = TenantContext(brand_id=brand_id, role="service", user_id=None, auth_type="service")
        try:
            r = self.gateway.complete(tenant, step="rerank", system=self.PROMPT, schema=_Grades, temperature=0.0,
                                      max_tokens=1500, messages=[Message("user", f"Question: {query}\n\n{listing}")])
        except LLMUnavailable:
            return None                                     # keep the fused order rather than fail the search
        grades = r.parsed.grades
        if len(grades) != len(texts):
            return None
        order = sorted(range(len(texts)), key=lambda i: (-grades[i], i))   # ties keep the fused order
        return [(i, max(0, min(grades[i], 3)) / 3) for i in order][:top_n]
