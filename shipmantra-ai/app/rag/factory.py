"""Builds the shared Qdrant client, embedder, store and ingestor from settings."""
from functools import lru_cache

from app.core.config import get_settings


@lru_cache
def get_embedder():
    from app.rag.embeddings import BedrockCohereEmbedder, FakeEmbedder
    s = get_settings()
    if s.rag_embedder == "fake":
        return FakeEmbedder()
    from app.llm.providers import BedrockProvider
    return BedrockCohereEmbedder(BedrockProvider(profile=s.aws_profile, region=s.aws_region, timeout_s=s.llm_timeout_s))


@lru_cache
def get_qdrant():
    from qdrant_client import QdrantClient
    s = get_settings()
    return QdrantClient(host=s.qdrant_host, port=s.qdrant_port, timeout=10)


@lru_cache
def get_ingestor():
    from app.rag.ingest import Ingestor
    from app.rag.store import VectorStore
    emb = get_embedder()
    return Ingestor(VectorStore(get_qdrant(), embedding_model=emb.model, dim=emb.dim), emb)


@lru_cache
def get_retriever():
    from app.rag.rerank import BedrockReranker, NoReranker
    from app.rag.retriever import Retriever
    s = get_settings()
    ingestor = get_ingestor()                        # also makes sure the collection exists
    reranker = NoReranker()
    if s.rag_reranker == "llm":
        from app.llm.gateway import get_gateway
        from app.rag.rerank import LLMReranker
        reranker = LLMReranker(get_gateway())
    elif s.rag_reranker == "bedrock":
        import boto3
        reranker = BedrockReranker(model_id=s.rag_rerank_model, region=s.aws_region,
                                   session_factory=lambda: boto3.Session(profile_name=s.aws_profile or None))
    return Retriever(ingestor.store, ingestor.embedder, reranker, candidates=s.rag_candidates, top_k=s.rag_top_k,
                     min_dense=s.rag_min_dense, min_rerank=s.rag_min_rerank, context_chars=s.rag_context_chars,
                     dense_weight=s.rag_dense_weight, sparse_weight=s.rag_sparse_weight)
