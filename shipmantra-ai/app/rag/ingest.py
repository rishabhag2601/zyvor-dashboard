"""Ingestion: document -> chunks -> vectors in Qdrant, kept in sync with the `documents` table.

    ingestor.ingest_text(tenant, source_key="returns.md", raw=markdown)
      created    new document: chunk, embed, store, version 1
      unchanged  same content hash: NOTHING is embedded (no cost)
      updated    content changed: store version N+1 first, THEN delete version N
                 (searches never see a moment with the document missing)

    ingestor.sync_folder(tenant, folder, prune=True)   one call for a brand's whole folder;
                 documents that disappeared from the folder are deleted from Qdrant and Postgres

The content hash covers the text, the collection (embedding model + index layout version) and
the chunker version, so changing any of them re-indexes everything automatically on the next sync.

Failure safety: vectors are written before the Postgres row is committed. If the commit fails,
the row still has the old hash, so the next sync redoes the work; point ids are deterministic,
so redoing it overwrites instead of duplicating.
"""
import hashlib
import logging
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import select

from app.core.auth import TenantContext
from app.db.models import Audience, Document
from app.db.session import get_sessionmaker
from app.rag.chunking import CHUNKER_VERSION, chunk_markdown, parse_front_matter
from app.rag.embeddings import Embedder
from app.rag.sparse import doc_sparse
from app.rag.store import VectorStore, point_id

logger = logging.getLogger("app.rag.ingest")
DOC_TYPES = {"policy", "faq", "product", "sop"}


@dataclass
class IngestResult:
    source_key: str
    status: str            # created | updated | unchanged | deleted
    version: int
    chunks: int


class Ingestor:
    def __init__(self, store: VectorStore, embedder: Embedder):
        self.store, self.embedder = store, embedder
        self.store.ensure_collection()

    def _hash(self, text: str) -> str:
        # the collection name carries the embedding model and the index layout version
        return hashlib.sha256(f"{self.store.collection}|{CHUNKER_VERSION}|{text.strip()}".encode()).hexdigest()

    def ingest_text(self, tenant: TenantContext, *, source_key: str, raw: str, title: str | None = None,
                    doc_type: str | None = None, audience: str | None = None) -> IngestResult:
        meta, body = parse_front_matter(raw)
        doc_name = Path(source_key).stem
        title = title or meta.get("title") or doc_name.replace("-", " ").title()
        doc_type = doc_type or meta.get("doc_type", "policy")
        audience = audience or meta.get("audience", "customer")
        if doc_type not in DOC_TYPES:
            raise ValueError(f"doc_type must be one of {sorted(DOC_TYPES)}")
        audience_enum = Audience(audience)                      # ValueError for anything else
        content_hash = self._hash(raw)

        with get_sessionmaker().begin() as s:
            doc = s.scalar(select(Document).where(Document.brand_id == tenant.brand_id,
                                                  Document.source_key == source_key))
            if doc is not None and doc.content_hash == content_hash:
                return IngestResult(source_key, "unchanged", doc.version, doc.chunk_count)

            chunks = chunk_markdown(body, title=title, doc_name=doc_name)
            if not chunks:
                raise ValueError("document has no content")
            version = 1 if doc is None else doc.version + 1
            if doc is None:
                doc = Document(brand_id=tenant.brand_id, source_key=source_key, title=title, doc_type=doc_type,
                               audience=audience_enum)
                s.add(doc); s.flush()                            # get doc.id for the payload
            vectors = self.embedder.embed_documents([c.text for c in chunks], brand_id=tenant.brand_id)
            self.store.upsert(tenant.brand_id, [
                (point_id(tenant.brand_id, source_key, version, c.index), vec, doc_sparse(c.text), {
                    "brand_id": tenant.brand_id, "document_id": str(doc.id), "source_key": source_key,
                    "version": version, "title": title, "doc_type": doc_type, "audience": audience,
                    "section_path": c.section_path, "section_id": c.section_id, "doc_name": doc_name,
                    "refs": c.refs, "chunk_index": c.index, "kind": c.kind, "text": c.text})
                for c, vec in zip(chunks, vectors)])
            self.store.delete_document(tenant.brand_id, source_key, except_version=version)
            status = "created" if version == 1 else "updated"
            doc.title, doc.doc_type, doc.audience = title, doc_type, audience_enum
            doc.content_hash, doc.version, doc.chunk_count = content_hash, version, len(chunks)
            doc.indexed_at = datetime.now(timezone.utc)
        logger.info("ingested", extra={"fields": {"brand": tenant.brand_id, "source_key": source_key,
                                                  "status": status, "version": version, "chunks": len(chunks)}})
        return IngestResult(source_key, status, version, len(chunks))

    def delete(self, tenant: TenantContext, source_key: str) -> IngestResult | None:
        with get_sessionmaker().begin() as s:
            doc = s.scalar(select(Document).where(Document.brand_id == tenant.brand_id,
                                                  Document.source_key == source_key))
            if doc is None:
                return None
            self.store.delete_document(tenant.brand_id, source_key)
            version = doc.version
            s.delete(doc)
        return IngestResult(source_key, "deleted", version, 0)

    def sync_folder(self, tenant: TenantContext, folder: Path, *, prune: bool = True) -> list[IngestResult]:
        files = sorted(p for p in Path(folder).glob("*.md"))
        results = [self.ingest_text(tenant, source_key=p.name, raw=p.read_text(encoding="utf-8")) for p in files]
        if prune:
            present = {p.name for p in files}
            with get_sessionmaker()() as s:
                stale = s.scalars(select(Document.source_key).where(Document.brand_id == tenant.brand_id)).all()
            results += [r for key in stale if key not in present and (r := self.delete(tenant, key))]
        return results
