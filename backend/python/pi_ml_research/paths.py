"""Filesystem layout. Everything lives under one data directory (PMR_DATA_DIR overrides it)."""
from __future__ import annotations

import hashlib
import os
import re
import sys
from pathlib import Path

PACKAGE_DIR = Path(__file__).resolve().parent
PROMPTS_DIR = PACKAGE_DIR / "prompts"


APP_DIR_NAME = "pi-ml-research"
LEGACY_DIR_NAME = "MRH"  # before the rename from minimal-research-harness


def env(name: str, default: str | None = None) -> str | None:
    """PMR_<name>, falling back to the pre-rename MRH_<name>."""
    return os.environ.get(f"PMR_{name}") or os.environ.get(f"MRH_{name}") or default


def _support_dir() -> Path:
    """Where applications keep their data on this system."""
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support"
    if sys.platform == "win32":
        return Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming")
    return Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")


def data_dir() -> Path:
    override = env("DATA_DIR")
    if override:
        base = Path(override)
    else:
        support = _support_dir()
        base = support / APP_DIR_NAME
        legacy = support / LEGACY_DIR_NAME
        if not base.exists() and legacy.is_dir():
            legacy.rename(base)  # one-time move of data from the old app name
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
