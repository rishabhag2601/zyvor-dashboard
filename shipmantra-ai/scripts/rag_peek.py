"""Quick look at what plain vector search returns for a question (step 7 adds the real retriever).

    python -m scripts.rag_peek "can I return earrings?" --brand zyvor
    python -m scripts.rag_peek "COD charges" --brand towish --audience customer
"""
import argparse

from app.rag.factory import get_ingestor

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("question")
    p.add_argument("--brand", required=True)
    p.add_argument("--k", type=int, default=3)
    p.add_argument("--audience", default=None, help="customer = what the support bot may see")
    a = p.parse_args()
    ing = get_ingestor()
    vec = ing.embedder.embed_query(a.question, brand_id=a.brand)
    for hit in ing.store.search(a.brand, vec, limit=a.k, audience=a.audience):
        pl = hit.payload
        print(f"{hit.score:.3f}  {pl['source_key']}#{pl['section_id']}  ({pl['audience']})")
        print("       " + pl["text"].replace("\n", " ")[:160] + "\n")
