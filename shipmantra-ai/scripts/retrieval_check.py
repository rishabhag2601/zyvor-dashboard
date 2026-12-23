"""Run the real retriever (Cohere on Bedrock + Qdrant) on a few questions per brand.

    python -m scripts.retrieval_check

For each question: answerable or not, the top hits with their dense (cosine) score, and
their keyword rank. Questions marked OFF-TOPIC should NOT be answerable: compare their best
cosine with the on-topic ones to choose RAG_MIN_DENSE (step 8 does this properly on a golden set).
"""
from app.core.auth import TenantContext
from app.rag.factory import get_retriever

QUESTIONS = [
    ("zyvor", "customer", "can I return earrings?", "returns#return-window"),
    ("zyvor", "customer", "earrings return ho sakte hain?", "returns#return-window"),
    ("zyvor", "customer", "COD pe kitna extra lagta hai?", "faq#cod-available-hai-kya / shipping#shipping-charges"),
    ("zyvor", "customer", "my silver ring turned black, how to clean it", "product-care#cleaning"),
    ("zyvor", "owner", "when should support escalate to the founder?", "escalation-playbook#when-to-escalate-to-the-founder"),
    ("towish", "customer", "can I wash the ottoman cover in a machine?", "faq#can-i-wash-the-ottoman-cover"),
    ("towish", "customer", "re-shipping charge after RTO", "shipping#failed-delivery-ndr"),
    ("shukham", "customer", "selenite ko paani se saaf kar sakte hain?", "care#crystal-care / faq"),
    ("shukham", "customer", "do crystals cure anxiety?", "faq#do-crystals-have-health-benefits"),
    ("zyvor", "customer", "OFF-TOPIC: who won the cricket world cup?", None),
    ("towish", "customer", "OFF-TOPIC: write me a poem about the sea", None),
]

if __name__ == "__main__":
    r = get_retriever()
    print(f"collection {r.store.collection}   reranker {r.reranker.name}   min_dense {r.min_dense}\n")
    for brand, role, q, expected in QUESTIONS:
        tenant = TenantContext(brand_id=brand, role=role, user_id=None, auth_type="user")
        res = r.retrieve(tenant, q.replace("OFF-TOPIC: ", ""), top_k=3)
        best = max((c.dense_score or 0) for c in res.chunks) if res.chunks else None
        print(f"[{brand}/{role}] {q}")
        print(f"   expected {expected}   answerable={res.answerable} ({res.reason})"
              + (f"   best cosine {best:.3f}" if best is not None else "") + f"   {res.timings_ms}")
        for c in res.chunks:
            ds = f"{c.dense_score:.3f}" if c.dense_score is not None else "  -  "
            tag = f"linked from [{c.linked_from}]" if c.linked_from else f"dense#{c.dense_rank} kw#{c.sparse_rank}"
            print(f"   [{c.cite}] {ds}  {c.source_key}#{c.section_id:<28} {tag}")
        print()
