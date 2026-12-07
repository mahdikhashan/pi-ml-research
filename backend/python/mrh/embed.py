"""Local text embeddings (fastembed, BAAI/bge-small-en-v1.5, ONNX on CPU; no torch)."""
from __future__ import annotations

import threading

import numpy as np

from .paths import data_dir

MODEL = "BAAI/bge-small-en-v1.5"
DIM = 384
_lock = threading.Lock()
_model = None


def _get():
    global _model
    if _model is None:
        from fastembed import TextEmbedding

        cache = data_dir() / "models"
        cache.mkdir(exist_ok=True)
        _model = TextEmbedding(MODEL, cache_dir=str(cache))
    return _model


def embed(texts: list[str], batch_size: int = 64) -> np.ndarray:
    if not texts:
        return np.zeros((0, DIM), dtype=np.float32)
    clean = [(t or " ")[:2000] for t in texts]
    with _lock:
        vecs = list(_get().embed(clean, batch_size=batch_size))
    return np.asarray(vecs, dtype=np.float32)


def embed_one(text: str) -> list[float]:
    return embed([text])[0].tolist()
