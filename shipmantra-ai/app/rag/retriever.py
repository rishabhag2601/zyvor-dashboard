"""The retriever: question in, a small set of relevant, cited chunks out (or "I don't know").

    result = retriever.retrieve(tenant, "earrings return ho sakte hain?", audiences=["customer"])
    result.answerable        False -> the agent must not answer from documents (abstain)
    result.chunks            the evidence, best first, each with a citation number
    result.context           ready-to-paste prompt text: "[1] Zyvor Returns and Refunds > Return window ..."

Steps:
  1. dense search      the query embedding (Cohere, input_type=search_query), top 20 in the brand
  2. keyword search    BM25 sparse vector, top 20 in the brand
  3. RRF fusion        score = sum 1/(60 + rank) over both lists. Uses RANKS, not raw scores, because
                       cosine (0..1) and BM25 (unbounded) aren't on the same scale
  4. rerank (optional) a cross-encoder re-scores the fused top 20
  5. abstain           best evidence too weak -> answerable=False, no chunks. Better "I'll check
                       with the team" than a confident answer built on an unrelated paragraph
  6. expand refs       the top chunks' links ("returns#refunds") are fetched, one hop, same brand
                       and audience, marked as linked context
  7. context           numbered [1] [2] ... for citations; budget in characters so the prompt
                       stays small; the best chunk goes first (models attend most to the
                       beginning and end of long contexts: "lost in the middle")

Brand comes only from the TenantContext; audiences from the caller's role (see allowed_audiences).
"""
import time
from dataclasses import dataclass, field

from app.core.auth import TenantContext
from app.rag.embeddings import Embedder
from app.rag.rerank import NoReranker, Reranker
from app.rag.sparse import query_sparse
from app.rag.store import VectorStore

RRF_K = 60


def allowed_audiences(tenant: TenantContext) -> list[str]:
    """Owners and managers may read internal SOPs; support staff, services and the customer bot may not."""
    return ["customer", "admin"] if tenant.role in ("owner", "manager") else ["customer"]


@dataclass
class RetrievedChunk:
    cite: int                      # [1], [2] ... in the context
    point_id: str
    brand_id: str
    source_key: str
    section_id: str
    title: str
    text: str
    audience: str
    dense_score: float | None      # cosine similarity, if found by dense search
    dense_rank: int | None
    sparse_rank: int | None
    rrf_score: float
    rerank_score: float | None = None
    linked_from: int | None = None # set when fetched by following a reference from chunk [n]
    refs: list[str] = field(default_factory=list)


@dataclass
class RetrievalResult:
    query: str
    answerable: bool
    reason: str                    # "ok" | "no_results" | "low_relevance"
    chunks: list[RetrievedChunk] = field(default_factory=list)
    best_dense: float | None = None   # highest cosine among ALL dense candidates (used to abstain; evals calibrate it)
    best_rerank: float | None = None  # highest reranker score, when a reranker ran
    context: str = ""
    timings_ms: dict = field(default_factory=dict)


def rrf(rankings: list[list[str]], k: int = RRF_K, weights: list[float] | None = None) -> dict[str, float]:
    """Weighted Reciprocal Rank Fusion: score = sum of weight / (k + rank) over the lists."""
    weights = weights or [1.0] * len(rankings)
    scores: dict[str, float] = {}
    for ranking, w in zip(rankings, weights):
        for rank, pid in enumerate(ranking, start=1):
            scores[pid] = scores.get(pid, 0.0) + w / (k + rank)
    return scores


class Retriever:
    def __init__(self, store: VectorStore, embedder: Embedder, reranker: Reranker | None = None, *,
                 candidates: int = 20, top_k: int = 5, min_dense: float = 0.30, min_rerank: float = 0.10,
                 context_chars: int = 6000, max_linked: int = 2, dense_weight: float = 1.0,
                 sparse_weight: float = 1.0):
        self.store, self.embedder, self.reranker = store, embedder, reranker or NoReranker()
        self.candidates, self.top_k, self.min_dense, self.min_rerank = candidates, top_k, min_dense, min_rerank
        self.context_chars, self.max_linked = context_chars, max_linked
        self.weights = [dense_weight, sparse_weight]

    def retrieve(self, tenant: TenantContext, query: str, *, audiences: list[str] | None = None,
                 top_k: int | None = None) -> RetrievalResult:
        audiences = audiences or allowed_audiences(tenant)
        top_k, brand, t = top_k or self.top_k, tenant.brand_id, {}

        t0 = time.perf_counter()
        qvec = self.embedder.embed_query(query, brand_id=brand)
        t["embed"] = time.perf_counter() - t0
        t0 = time.perf_counter()
        dense = self.store.search(brand, qvec, limit=self.candidates, audience=audiences)
        sparse = self.store.search_sparse(brand, query_sparse(query), limit=self.candidates, audience=audiences)
        t["search"] = time.perf_counter() - t0

        points = {str(p.id): p for p in [*dense, *sparse]}
        if not points:
            return RetrievalResult(query, False, "no_results", timings_ms=_ms(t))
        dense_rank = {str(p.id): i for i, p in enumerate(dense, 1)}
        dense_score = {str(p.id): p.score for p in dense}
        sparse_rank = {str(p.id): i for i, p in enumerate(sparse, 1)}
        fused = rrf([[str(p.id) for p in dense], [str(p.id) for p in sparse]], weights=self.weights)
        best_dense = max(dense_score.values(), default=None)
        order = sorted(fused, key=fused.get, reverse=True)[: self.candidates]

        rerank_scores: dict[str, float] = {}
        t0 = time.perf_counter()
        ranked = self.reranker.rerank(query, [points[pid].payload["text"] for pid in order], top_n=len(order),
                                      brand_id=brand)
        t["rerank"] = time.perf_counter() - t0
        if ranked is not None:
            rerank_scores = {order[i]: score for i, score in ranked}
            order = [order[i] for i, _ in ranked]

        # ---- abstain: is the best evidence relevant enough to answer from?
        best = order[0]
        best_rerank = max(rerank_scores.values()) if rerank_scores else None
        if rerank_scores:
            weak = rerank_scores[best] < self.min_rerank
        else:
            weak = (best_dense or 0.0) < self.min_dense
        if weak:
            return RetrievalResult(query, False, "low_relevance", timings_ms=_ms(t), best_dense=best_dense,
                                   best_rerank=best_rerank)

        chunks = [self._chunk(i, pid, points[pid], dense_score, dense_rank, sparse_rank, fused, rerank_scores)
                  for i, pid in enumerate(order[:top_k], 1)]
        chunks += self._follow_refs(brand, chunks, audiences)
        result = RetrievalResult(query, True, "ok", chunks=chunks, timings_ms=_ms(t), best_dense=best_dense,
                                 best_rerank=best_rerank)
        result.chunks, result.context = self._build_context(chunks)
        return result

    @staticmethod
    def _chunk(cite, pid, p, dense_score, dense_rank, sparse_rank, fused, rerank_scores) -> RetrievedChunk:
        pl = p.payload
        return RetrievedChunk(cite=cite, point_id=pid, brand_id=pl["brand_id"], source_key=pl["source_key"],
                              section_id=pl["section_id"],
                              title=pl["title"], text=pl["text"], audience=pl["audience"],
                              dense_score=dense_score.get(pid), dense_rank=dense_rank.get(pid),
                              sparse_rank=sparse_rank.get(pid), rrf_score=round(fused.get(pid, 0.0), 5),
                              rerank_score=rerank_scores.get(pid), refs=list(pl.get("refs", [])))

    def _follow_refs(self, brand, chunks, audiences) -> list[RetrievedChunk]:
        have = {(c.source_key.rsplit(".", 1)[0], c.section_id) for c in chunks}
        linked, n = [], len(chunks)
        for c in chunks[:3]:                                    # only from the strongest evidence
            for ref in c.refs:
                doc, _, section = ref.partition("#")
                if not section or (doc, section) in have or len(linked) >= self.max_linked:
                    continue
                for p in self.store.fetch_section(brand, doc, section, audience=audiences, limit=1):
                    n += 1
                    have.add((doc, section))
                    pl = p.payload
                    linked.append(RetrievedChunk(cite=n, point_id=str(p.id), brand_id=pl["brand_id"],
                                                 source_key=pl["source_key"],
                                                 section_id=pl["section_id"], title=pl["title"], text=pl["text"],
                                                 audience=pl["audience"], dense_score=None, dense_rank=None,
                                                 sparse_rank=None, rrf_score=0.0, linked_from=c.cite))
        return linked

    def _build_context(self, chunks: list[RetrievedChunk]):
        kept, used, parts = [], 0, []
        for c in chunks:
            block = f"[{len(kept) + 1}] {c.text}"
            if kept and used + len(block) > self.context_chars:
                break
            c.cite = len(kept) + 1                              # renumber after the budget cut
            kept.append(c); parts.append(block); used += len(block) + 2
        return kept, "\n\n".join(parts)


def _ms(t: dict) -> dict:
    return {k: round(v * 1000, 1) for k, v in t.items()}
