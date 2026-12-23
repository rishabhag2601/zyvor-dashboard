"""Embedders: text -> vector. Behind one small interface so the model can be swapped.

BedrockCohereEmbedder   cohere.embed-multilingual-v3 on Bedrock (Invoke API, not Converse).
                        100+ languages incl. Hindi; 1024 dimensions; max 96 texts per call,
                        2,048 characters each. input_type tells the model whether the text is
                        a document being stored ("search_document") or a question
                        ("search_query"): asymmetric search works better with the right one.
FakeEmbedder            deterministic hashing of words, no network. Similar texts still get
                        similar vectors, so tests about search behaviour are meaningful.

Rule: NEVER fall back from one embedding model to another. Vectors from different models
live in different spaces; comparing them gives nonsense. Embedders retry, they don't fall back.
"""
import hashlib
import json
import logging
import math
import random
import re
import time
from decimal import Decimal
from typing import Protocol

from app.llm.pricing import cost_usd
from app.llm.types import ProviderError

logger = logging.getLogger("app.rag.embed")


class Embedder(Protocol):
    model: str
    dim: int

    def embed_documents(self, texts: list[str], *, brand_id: str) -> list[list[float]]: ...
    def embed_query(self, text: str, *, brand_id: str) -> list[float]: ...


class FakeEmbedder:
    model, dim = "fake-hash-256", 256

    def _vec(self, text: str) -> list[float]:
        v = [0.0] * self.dim
        for word in re.findall(r"\w+", text.lower()):
            h = int(hashlib.md5(word.encode()).hexdigest(), 16)
            v[h % self.dim] += 1.0 if (h >> 8) % 2 else -1.0
        norm = math.sqrt(sum(x * x for x in v)) or 1.0
        return [x / norm for x in v]

    def embed_documents(self, texts, *, brand_id):
        return [self._vec(t) for t in texts]

    def embed_query(self, text, *, brand_id):
        return self._vec(text)


class BedrockCohereEmbedder:
    model, dim = "cohere.embed-multilingual-v3", 1024
    BATCH = 96
    RETRYABLE = {"ThrottlingException", "ServiceUnavailableException", "InternalServerException",
                 "ModelNotReadyException", "ModelTimeoutException"}

    def __init__(self, provider, *, recorder=None, max_retries: int = 2, sleep=time.sleep):
        # `provider` is the step-4 BedrockProvider: we reuse its lazily built, profile-based client.
        self.provider, self.max_retries, self.sleep = provider, max_retries, sleep
        if recorder is None:
            from app.llm.gateway import record_call
            recorder = record_call
        self.recorder = recorder

    def _invoke(self, texts: list[str], input_type: str, brand_id: str) -> list[list[float]]:
        from botocore.exceptions import BotoCoreError, ClientError
        body = json.dumps({"texts": texts, "input_type": input_type, "truncate": "END"})
        est_tokens = sum(len(t) for t in texts) // 4
        for attempt in range(1, self.max_retries + 2):
            t0 = time.perf_counter()
            try:
                resp = self.provider.client.invoke_model(modelId=self.model, body=body,
                                                        contentType="application/json", accept="application/json")
                vectors = json.loads(resp["body"].read())["embeddings"]
            except ClientError as exc:
                code = exc.response.get("Error", {}).get("Code", "ClientError")
                retryable = code in self.RETRYABLE
                self._record(brand_id, input_type, "error", attempt, 0, t0, f"bedrock {code}")
                if retryable and attempt <= self.max_retries:
                    self.sleep(0.5 * 2 ** (attempt - 1) + random.uniform(0, 0.5))
                    continue
                raise ProviderError(f"bedrock {code}", retryable=retryable) from None
            except BotoCoreError as exc:
                self._record(brand_id, input_type, "error", attempt, 0, t0, type(exc).__name__)
                raise ProviderError(f"bedrock: {type(exc).__name__}", retryable=False) from None
            self._record(brand_id, input_type, "ok", attempt, est_tokens, t0, None)
            return vectors
        raise ProviderError("unreachable", retryable=False)

    def _record(self, brand_id, input_type, status, attempt, tokens, t0, error):
        self.recorder(brand_id=brand_id, step=f"embed:{input_type}", provider="bedrock", model=self.model,
                      status=status, attempt=attempt, input_tokens=tokens, output_tokens=0,
                      cost_usd=Decimal(str(cost_usd("bedrock", self.model, tokens, 0))),
                      latency_ms=int((time.perf_counter() - t0) * 1000), error=error)

    def embed_documents(self, texts, *, brand_id):
        out = []
        for i in range(0, len(texts), self.BATCH):
            out += self._invoke(texts[i:i + self.BATCH], "search_document", brand_id)
        return out

    def embed_query(self, text, *, brand_id):
        return self._invoke([text], "search_query", brand_id)[0]
