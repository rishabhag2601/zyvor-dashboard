"""POST /v1/search: run the retriever for your brand and see exactly what an agent would get.

Support staff only ever get customer-facing documents; owners and managers also get internal SOPs.
"""
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.core.auth import Permission, TenantContext, require
from app.rag.factory import get_retriever
from app.rag.retriever import Retriever, allowed_audiences

router = APIRouter(prefix="/v1", tags=["search"])


class SearchIn(BaseModel):
    query: str = Field(min_length=1, max_length=1000)
    top_k: int = Field(default=5, ge=1, le=10)


@router.post("/search")
def search(body: SearchIn, retriever: Annotated[Retriever, Depends(get_retriever)],
           tenant: Annotated[TenantContext, Depends(require(Permission.DOCS_READ))]):
    r = retriever.retrieve(tenant, body.query, audiences=allowed_audiences(tenant), top_k=body.top_k)
    return {"answerable": r.answerable, "reason": r.reason, "timings_ms": r.timings_ms, "context": r.context,
            "chunks": [{k: v for k, v in c.__dict__.items() if k != "text"} | {"preview": c.text[:200]}
                       for c in r.chunks]}
