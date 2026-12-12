"""The texts that become each paper's named vectors. A field with nothing to say is left out (the paper simply
has no vector under that name), never filled with filler."""
from __future__ import annotations

import hashlib
from typing import Any

from .config import DENSE_FIELDS


def _join(*parts: Any) -> str:
    out = []
    for p in parts:
        if not p:
            continue
        out.append("; ".join(p) if isinstance(p, (list, tuple)) else str(p))
    return ". ".join(x for x in out if x).strip()


def representations(paper: dict, facts: dict | None) -> dict[str, str]:
    """paper: title/abstract; facts: an enrichment record (or None). Returns field -> text, non-empty only."""
    f = facts or {}
    reps = {
        "abstract": _join(paper["title"], paper["abstract"]),
        "problem": _join(f.get("research_problem"), f.get("tasks"), f.get("domains")),
        "method": _join(f.get("methods"), f.get("architectures")),
        "experimental": _join(f.get("datasets"), f.get("metrics"), f.get("experimental_setup")),
        "contribution": _join(f.get("contributions")),
    }
    assert set(reps) == set(DENSE_FIELDS)
    return {k: v for k, v in reps.items() if v}


def representation_hash(reps: dict[str, str], embed_model: str) -> str:
    h = hashlib.sha1(embed_model.encode())
    for k in sorted(reps):
        h.update(k.encode() + b"\0" + reps[k].encode() + b"\0")
    return h.hexdigest()[:16]
