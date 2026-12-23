"""LLM usage for the caller's brand: what models were called, how often, and what it cost."""
from datetime import datetime, timedelta, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.auth import Permission, TenantContext, require
from app.db.models import LLMCall
from app.db.session import get_session

router = APIRouter(prefix="/v1/llm", tags=["llm"])


@router.get("/usage")
def usage(db: Annotated[Session, Depends(get_session)],
          tenant: Annotated[TenantContext, Depends(require(Permission.SETTINGS_READ))],
          days: int = Query(1, ge=1, le=90)):
    since = datetime.now(timezone.utc) - timedelta(days=days)
    q = (select(LLMCall.model, LLMCall.status, func.count(), func.sum(LLMCall.input_tokens),
                func.sum(LLMCall.output_tokens), func.sum(LLMCall.cost_usd), func.avg(LLMCall.latency_ms))
         .where(LLMCall.brand_id == tenant.brand_id, LLMCall.created_at >= since)
         .group_by(LLMCall.model, LLMCall.status).order_by(LLMCall.model, LLMCall.status))
    rows = [{"model": m, "status": st, "calls": n, "input_tokens": int(ti or 0), "output_tokens": int(to or 0),
             "cost_usd": float(c or 0), "avg_latency_ms": round(float(lat or 0))}
            for m, st, n, ti, to, c, lat in db.execute(q)]
    return {"brand_id": tenant.brand_id, "days": days, "total_cost_usd": round(sum(r["cost_usd"] for r in rows), 6),
            "by_model": rows}
