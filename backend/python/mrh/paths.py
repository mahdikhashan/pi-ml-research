"""Filesystem layout. Everything lives under one data directory (MRH_DATA_DIR overrides it)."""
from __future__ import annotations

import hashlib
import os
import re
from pathlib import Path

PACKAGE_DIR = Path(__file__).resolve().parent
PROMPTS_DIR = PACKAGE_DIR / "prompts"


def data_dir() -> Path:
    env = os.environ.get("MRH_DATA_DIR")
    base = Path(env) if env else Path.home() / "Library" / "Application Support" / "MRH"
    base.mkdir(parents=True, exist_ok=True)
    return base


def library_dir() -> Path:
    d = data_dir() / "library"
    for sub in ("papers", "p", "pdf", "text", "emb"):
        (d / sub).mkdir(parents=True, exist_ok=True)
    return d


def researches_dir() -> Path:
    d = data_dir() / "researches"
    d.mkdir(parents=True, exist_ok=True)
    return d


def corpora_dir() -> Path:
    d = data_dir() / "corpora"
    d.mkdir(parents=True, exist_ok=True)
    return d


def prompt_overrides_dir() -> Path:
    d = data_dir() / "prompts"
    d.mkdir(parents=True, exist_ok=True)
    return d


def safe_name(paper_id: str) -> str:
    """File-safe name for an id like 'arxiv:1706.03762' -> 'arxiv_1706.03762'."""
    return re.sub(r"[^A-Za-z0-9._-]", "_", paper_id)


def slugify(text: str, max_len: int = 48) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return s[:max_len].strip("-") or "item"


def sha256_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()
