"""Embedding, sparse (BM25) and cross-encoder models, all through fastembed (ONNX, CPU, no torch).
Models are loaded on first use and cached under <data>/models."""
from __future__ import annotations

import threading

import numpy as np

from ..paths import data_dir
from .config import EMBED_MODEL, RERANK_MODEL, SPARSE_MODEL

_lock = threading.Lock()
_dense: dict[str, object] = {}
_sparse = None
_rerankers: dict[str, object] = {}
MAX_CHARS = 2000  # ~450 tokens; the models truncate anyway, this keeps tokenisation cheap


def _cache() -> str:
    c = data_dir() / "models"
    c.mkdir(exist_ok=True)
    return str(c)


def dense_dim(model: str = EMBED_MODEL) -> int:
    from fastembed import TextEmbedding

    return TextEmbedding.get_embedding_size(model)


def _dense_model(model: str):
    if model not in _dense:
        from fastembed import TextEmbedding

        _dense[model] = TextEmbedding(model, cache_dir=_cache())
    return _dense[model]


def embed_passages(texts: list[str], model: str = EMBED_MODEL, batch_size: int = 32) -> np.ndarray:
    if not texts:
        return np.zeros((0, dense_dim(model)), dtype=np.float32)
    # Longest texts together: batches are padded to their longest member, so sorting by length avoids most padding.
    order = sorted(range(len(texts)), key=lambda i: len(texts[i]))
    with _lock:
        vecs = list(_dense_model(model).passage_embed([texts[i][:MAX_CHARS] for i in order], batch_size=batch_size))
    out = np.zeros((len(texts), len(vecs[0])), dtype=np.float32)
    for pos, i in enumerate(order):
        out[i] = vecs[pos]
    return out


def embed_queries(texts: list[str], model: str = EMBED_MODEL) -> np.ndarray:
    with _lock:
        return np.asarray(list(_dense_model(model).query_embed([t[:MAX_CHARS] for t in texts])), dtype=np.float32)


def _sparse_model():
    global _sparse
    if _sparse is None:
        from fastembed import SparseTextEmbedding

        _sparse = SparseTextEmbedding(SPARSE_MODEL, cache_dir=_cache())
    return _sparse


def sparse_passages(texts: list[str]) -> list[tuple[list[int], list[float]]]:
    with _lock:
        return [(e.indices.tolist(), e.values.tolist()) for e in _sparse_model().passage_embed([t[:MAX_CHARS * 2] for t in texts])]


def sparse_queries(texts: list[str]) -> list[tuple[list[int], list[float]]]:
    with _lock:
        return [(e.indices.tolist(), e.values.tolist()) for e in _sparse_model().query_embed(texts)]


def rerank(query: str, documents: list[str], model: str = RERANK_MODEL) -> list[float]:
    """Cross-encoder relevance scores (higher is better), one per document."""
    if not documents:
        return []
    with _lock:
        if model not in _rerankers:
            from fastembed.rerank.cross_encoder import TextCrossEncoder

            _rerankers[model] = TextCrossEncoder(model, cache_dir=_cache())
        return [float(s) for s in _rerankers[model].rerank(query, [d[:MAX_CHARS] for d in documents])]
