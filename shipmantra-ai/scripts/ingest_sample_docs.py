"""Ingest data/sample_docs/<brand>/*.md into Qdrant for every brand (or one).

    python -m scripts.ingest_sample_docs                 # all brands, Bedrock embeddings
    python -m scripts.ingest_sample_docs --brand zyvor
    RAG_EMBEDDER=fake python -m scripts.ingest_sample_docs   # offline, no AWS

Run it twice: the second run says "unchanged" for everything and embeds nothing.
"""
import argparse
from pathlib import Path

from app.core.auth import TenantContext
from app.rag.factory import get_ingestor

ROOT = Path(__file__).resolve().parents[1] / "data" / "sample_docs"

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--brand", default="all")
    p.add_argument("--drop-old", action="store_true", help="delete older brand_docs__* collections")
    a = p.parse_args()
    brands = sorted(d.name for d in ROOT.iterdir() if d.is_dir()) if a.brand == "all" else [a.brand]
    ingestor = get_ingestor()
    print(f"collection: {ingestor.store.collection}   embedder: {ingestor.embedder.model}\n")
    for brand in brands:
        tenant = TenantContext(brand_id=brand, role="service", user_id=None, auth_type="service")
        for r in ingestor.sync_folder(tenant, ROOT / brand):
            print(f"{brand:<8} {r.source_key:<24} {r.status:<10} v{r.version}  {r.chunks:>2} chunks")
        print(f"{brand:<8} vectors in Qdrant: {ingestor.store.count(brand)}\n")

    # Collections from older embedding models or index layouts (e.g. step 6's "brand_docs__<model>")
    current = ingestor.store.collection
    old = [c.name for c in ingestor.store.client.get_collections().collections
           if c.name.startswith("brand_docs__") and c.name != current]
    for name in old:
        if a.drop_old:
            ingestor.store.client.delete_collection(name)
            print(f"deleted old collection {name}")
        else:
            print(f"old collection still present: {name}  (remove with --drop-old)")
