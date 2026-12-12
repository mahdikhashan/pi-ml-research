"""Locations, model names and constants of the retrieval engine. Environment overrides: PMR_EMBED_MODEL,
PMR_RERANK_MODEL, PMR_QDRANT_URL (use a Qdrant server instead of the embedded local store)."""
from __future__ import annotations

import uuid
from pathlib import Path

from ..paths import data_dir, env

COLLECTION = "research_papers"
SCHEMA_VERSION = "1"  # enrichment record schema; bump when PaperFacts changes incompatibly
DENSE_FIELDS = ("abstract", "problem", "method", "experimental", "contribution")
SPARSE = "bm25"
SPARSE_MODEL = "Qdrant/bm25"
# BGE-M3 (the issue's first candidate) is not available in fastembed's ONNX catalogue; bge-small is what the
# rest of the app already uses. Any fastembed dense model works (PMR_EMBED_MODEL), e.g. BAAI/bge-base-en-v1.5.
EMBED_MODEL = env("EMBED_MODEL", "BAAI/bge-small-en-v1.5")
# The issue names the BGE reranker; on CPU it takes seconds per candidate, so the default is a small
# cross-encoder. PMR_RERANK_MODEL=BAAI/bge-reranker-base switches to BGE.
RERANK_MODEL = env("RERANK_MODEL", "Xenova/ms-marco-MiniLM-L-6-v2")
SOURCE_NAME = "OpenPapers (mustcite.com) crawl"
_NS = uuid.UUID("6d2f5a0e-3c1b-4f5e-9a57-0b6a1c0de198")


def retrieval_dir() -> Path:
    d = data_dir() / "retrieval"
    for sub in ("raw", "processed", "enriched", "qdrant"):
        (d / sub).mkdir(parents=True, exist_ok=True)
    return d


def processed_path() -> Path:
    return retrieval_dir() / "processed" / "papers.parquet"


def enriched_dir() -> Path:
    return retrieval_dir() / "enriched"


def qdrant_path() -> Path:
    return retrieval_dir() / "qdrant"


def point_id(paper_id: str) -> str:
    """Stable Qdrant point id for a paper id (so re-indexing upserts instead of duplicating)."""
    return str(uuid.uuid5(_NS, paper_id))
