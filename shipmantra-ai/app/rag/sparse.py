"""Keyword (BM25) vectors for hybrid search.

Dense embeddings capture meaning ("money back" ~ "refund") but can blur exact terms:
"COD", "AWB", "kada", "ZY1042", "₹49". Keyword search nails those. Hybrid = both.

BM25 score of a document for a query = sum over query terms of  IDF(term) x TF-part(term, doc).
We split the work:
  TF part   computed HERE at ingest time, per chunk (term frequency, saturated, length-normalised)
  IDF part  computed by QDRANT at query time (sparse vector with modifier=IDF): rare words
            ("selenite") count more than common ones ("order"), using live collection stats
Terms become sparse-vector indices by hashing (md5 -> 32-bit int): no vocabulary file to keep.
"""
import hashlib
import math
import re
from collections import Counter

K1, B, AVG_LEN = 1.2, 0.75, 60          # standard BM25 constants; AVG_LEN ~ our chunk length in terms

# Very common English + Hinglish words carry no meaning for search.
STOPWORDS = set("""a an and are as at be but by can do does for from has have how i if in is it its me my
no not of on or our so that the their them then there these this to us was we what when where which who
will with you your hai hain ka ki ke ko kya kab kaise mein me se aur ho hota hoti tha thi to bhi ye yeh
wo woh mera meri mere apna apni kar karo kare""".split())

_WORD = re.compile(r"[a-z0-9₹]+(?:[.'][a-z0-9]+)*")


def tokenize(text: str) -> list[str]:
    out = []
    for w in _WORD.findall(text.lower()):
        if w in STOPWORDS:
            continue
        if len(w) > 4 and w.endswith("s") and not w.endswith("ss"):
            w = w[:-1]                     # tiny stemmer: returns -> return, refunds -> refund
        out.append(w)
    return out


def _index(term: str) -> int:
    return int(hashlib.md5(term.encode()).hexdigest()[:8], 16)


def doc_sparse(text: str) -> tuple[list[int], list[float]]:
    terms = tokenize(text)
    counts, length = Counter(terms), max(len(terms), 1)
    norm = K1 * (1 - B + B * length / AVG_LEN)
    pairs = {}
    for term, tf in counts.items():
        pairs[_index(term)] = pairs.get(_index(term), 0.0) + tf * (K1 + 1) / (tf + norm)
    return list(pairs), list(pairs.values())


def query_sparse(text: str) -> tuple[list[int], list[float]]:
    idx = sorted({_index(t) for t in tokenize(text)})
    return idx, [1.0] * len(idx)
