"""Qdrant vector store: ONE collection for all brands, isolated by a brand_id filter.

Collection name includes the embedding model AND the index layout version:
    brand_docs__cohere-embed-multilingual-v3__h1   (h1 = named "dense" + "bm25" vectors, step 7)
Changing the embedding model therefore means a NEW collection and a full re-index (the old
one keeps serving until the new one is ready), and vectors from two models can never mix.

Payload stored with each vector (so a search result is self-contained):
  brand_id, document_id, source_key, version, title, doc_type, audience,
  section_path, section_id, refs, chunk_index, kind, text

Payload indexes (so filters are fast on the Qdrant server):
  brand_id   keyword, is_tenant=True: Qdrant groups each brand's vectors together on
             disk, which keeps one brand's search fast as other brands grow
  source_key, audience, doc_type, section_id, doc_name   keyword

Two vectors per point (step 7):
  "dense"  the embedding (meaning)
  "bm25"   sparse keyword weights; Qdrant applies IDF at query time (modifier=IDF)

Every method that reads takes brand_id as a REQUIRED argument. There is no way to
search "all brands", by design.
"""
import re
import uuid

from qdrant_client import QdrantClient, models

POINT_NS = uuid.UUID("6f1d3c52-6c1e-4a77-9a39-0c1c6d1a2b11")     # fixed namespace -> deterministic ids
INDEX_VERSION = "h1"          # bump when the collection layout changes -> new collection, full re-index
DENSE, SPARSE = "dense", "bm25"


def collection_name(embedding_model: str) -> str:
    return "brand_docs__" + re.sub(r"[^a-z0-9-]+", "-", embedding_model.lower()).strip("-") + f"__{INDEX_VERSION}"


def point_id(brand_id: str, source_key: str, version: int, index: int) -> str:
    """Same chunk of the same version -> same id, so re-running an ingest overwrites, never duplicates."""
    return str(uuid.uuid5(POINT_NS, f"{brand_id}|{source_key}|{version}|{index}"))


def _must(brand_id: str, **equals) -> models.Filter:
    conds = [models.FieldCondition(key="brand_id", match=models.MatchValue(value=brand_id))]
    for key, value in equals.items():
        if value is None:
            continue
        match = models.MatchAny(any=value) if isinstance(value, (list, tuple)) else models.MatchValue(value=value)
        conds.append(models.FieldCondition(key=key, match=match))
    return models.Filter(must=conds)


class VectorStore:
    def __init__(self, client: QdrantClient, *, embedding_model: str, dim: int):
        self.client, self.dim = client, dim
        self.collection = collection_name(embedding_model)

    def ensure_collection(self) -> None:
        if not self.client.collection_exists(self.collection):
            self.client.create_collection(
                self.collection,
                vectors_config={DENSE: models.VectorParams(size=self.dim, distance=models.Distance.COSINE)},
                sparse_vectors_config={SPARSE: models.SparseVectorParams(modifier=models.Modifier.IDF)})
            self.client.create_payload_index(self.collection, "brand_id", field_schema=models.KeywordIndexParams(
                type=models.KeywordIndexType.KEYWORD, is_tenant=True))
            for key in ("source_key", "audience", "doc_type", "section_id", "doc_name"):
                self.client.create_payload_index(self.collection, key, field_schema=models.PayloadSchemaType.KEYWORD)
        else:
            size = self.client.get_collection(self.collection).config.params.vectors[DENSE].size
            if size != self.dim:
                raise RuntimeError(f"{self.collection} has {size}-dim vectors, embedder gives {self.dim}")

    def upsert(self, brand_id: str, points: list[tuple[str, list[float], tuple[list[int], list[float]], dict]]) -> None:
        """points: (id, dense vector, (sparse indices, sparse values), payload)."""
        for _, _, _, payload in points:
            assert payload["brand_id"] == brand_id, "payload brand must match"     # defence in depth
        self.client.upsert(self.collection, wait=True, points=[
            models.PointStruct(id=pid, payload=payload, vector={
                DENSE: dense, SPARSE: models.SparseVector(indices=sparse[0], values=sparse[1])})
            for pid, dense, sparse, payload in points])

    def delete_document(self, brand_id: str, source_key: str, *, except_version: int | None = None) -> None:
        flt = _must(brand_id, source_key=source_key)
        if except_version is not None:
            flt.must_not = [models.FieldCondition(key="version", match=models.MatchValue(value=except_version))]
        self.client.delete(self.collection, points_selector=models.FilterSelector(filter=flt), wait=True)

    def count(self, brand_id: str, **equals) -> int:
        return self.client.count(self.collection, count_filter=_must(brand_id, **equals), exact=True).count

    def search(self, brand_id: str, vector: list[float], *, limit: int = 5, audience: str | list[str] | None = None,
               doc_type: str | list[str] | None = None):
        """Dense (meaning) search inside one brand."""
        return self.client.query_points(self.collection, query=vector, using=DENSE, limit=limit, with_payload=True,
                                        query_filter=_must(brand_id, audience=audience, doc_type=doc_type)).points

    def search_sparse(self, brand_id: str, sparse: tuple[list[int], list[float]], *, limit: int = 5,
                      audience: str | list[str] | None = None):
        """Keyword (BM25) search inside one brand."""
        if not sparse[0]:
            return []
        return self.client.query_points(self.collection, query=models.SparseVector(indices=sparse[0], values=sparse[1]),
                                        using=SPARSE, limit=limit, with_payload=True,
                                        query_filter=_must(brand_id, audience=audience)).points

    def fetch_section(self, brand_id: str, doc_name: str, section_id: str, *, audience=None, limit: int = 3):
        """All chunks of one section, e.g. to follow the reference 'returns#refunds'."""
        points, _ = self.client.scroll(self.collection, limit=limit, with_payload=True, with_vectors=False,
                                       scroll_filter=_must(brand_id, doc_name=doc_name, section_id=section_id,
                                                           audience=audience))
        return sorted(points, key=lambda p: p.payload["chunk_index"])
