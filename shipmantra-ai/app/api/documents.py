"""The brand's knowledge documents: list, add or update (markdown), delete.

Adding a document with the same source_key and the same content does nothing (no embedding cost);
changed content creates a new version and replaces the old vectors.
"""
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.auth import Permission, TenantContext, require
from app.db.models import Document
from app.db.session import get_session
from app.rag.factory import get_ingestor
from app.rag.ingest import Ingestor

router = APIRouter(prefix="/v1/documents", tags=["documents"])


class DocIn(BaseModel):
    source_key: str = Field(min_length=1, max_length=255, pattern=r"^[\w.\-/:]+$")
    content: str = Field(min_length=1, max_length=200_000, description="markdown, optionally with front matter")
    title: str | None = Field(default=None, max_length=300)
    doc_type: Literal["policy", "faq", "product", "sop"] | None = None
    audience: Literal["customer", "admin"] | None = None

    @field_validator("source_key")
    @classmethod
    def no_path_tricks(cls, v: str) -> str:
        # The key is a label, not a file path, but it must never LOOK like one that escapes a folder:
        # someone may later use it as a file name or a URL segment.
        if v.startswith("/") or ".." in v.split("/") or "//" in v:
            raise ValueError("source_key must be a relative name like 'returns.md' or 'policies/returns.md'")
        return v


class DocOut(BaseModel):
    source_key: str
    title: str
    doc_type: str
    audience: str
    version: int
    chunk_count: int
    indexed_at: datetime | None


@router.get("", response_model=list[DocOut])
def list_documents(db: Annotated[Session, Depends(get_session)],
                   tenant: Annotated[TenantContext, Depends(require(Permission.DOCS_READ))]):
    docs = db.scalars(select(Document).where(Document.brand_id == tenant.brand_id).order_by(Document.source_key))
    return [DocOut(source_key=d.source_key, title=d.title, doc_type=d.doc_type, audience=d.audience.value,
                   version=d.version, chunk_count=d.chunk_count, indexed_at=d.indexed_at) for d in docs]


@router.post("")
def upsert_document(body: DocIn, ingestor: Annotated[Ingestor, Depends(get_ingestor)],
                    tenant: Annotated[TenantContext, Depends(require(Permission.DOCS_WRITE))]):
    try:
        r = ingestor.ingest_text(tenant, source_key=body.source_key, raw=body.content, title=body.title,
                                 doc_type=body.doc_type, audience=body.audience)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    return r.__dict__


@router.delete("/{source_key:path}")
def delete_document(source_key: str, ingestor: Annotated[Ingestor, Depends(get_ingestor)],
                    tenant: Annotated[TenantContext, Depends(require(Permission.DOCS_WRITE))]):
    r = ingestor.delete(tenant, source_key)
    if r is None:
        raise HTTPException(404, "Document not found")
    return r.__dict__
