"""search_policies: the retriever (step 7) as a tool.

Audience is decided by CHANNEL and ROLE in code: the customer channel only ever searches
customer documents, whatever the model asks for.
"""
from pydantic import Field

from app.rag.retriever import allowed_audiences
from app.tools.base import ToolArgs, ToolContext, ToolError


class SearchArgs(ToolArgs):
    query: str = Field(min_length=2, max_length=500, description="the customer's question in their own words")


def search_policies(ctx: ToolContext, a: SearchArgs) -> dict:
    if ctx.retriever is None:
        raise ToolError("unavailable", "Document search is not configured")
    audiences = ["customer"] if ctx.channel == "customer" else allowed_audiences(ctx.tenant)
    r = ctx.retriever.retrieve(ctx.tenant, a.query, audiences=audiences)
    if not r.answerable:
        return {"answerable": False, "reason": r.reason,
                "instruction": "The documents do not answer this. Do not guess; offer to check with the team."}
    return {"answerable": True, "sources": [
        {"cite": c.cite, "source": f"{c.source_key}#{c.section_id}", "text": c.text} for c in r.chunks]}
