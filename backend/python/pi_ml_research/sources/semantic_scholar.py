"""Semantic Scholar Graph API (no key needed): reference lists and title matching.

Unauthenticated access is rate limited, so calls are serialised with a small delay and
retried with backoff on 429.
"""
from __future__ import annotations

import threading
import time

import httpx

from ..schema import Reference
from .arxiv import UA

BASE = "https://api.semanticscholar.org/graph/v1"
_lock = threading.Lock()
_last = [0.0]


def _get(path: str, params: dict | None = None) -> dict | None:
    for attempt in range(5):
        with _lock:
            wait = 1.1 - (time.time() - _last[0])
            if wait > 0:
                time.sleep(wait)
            _last[0] = time.time()
        try:
            r = httpx.get(f"{BASE}{path}", params=params, headers=UA, timeout=30)
        except httpx.HTTPError:
            time.sleep(2**attempt)
            continue
        if r.status_code == 429:
            time.sleep(2 ** (attempt + 1))
            continue
        if r.status_code == 404:
            return None
        if r.status_code >= 400:
            return None
        return r.json()
    return None


def references(arxiv_id: str | None = None, s2_id: str | None = None) -> list[Reference]:
    key = f"arXiv:{arxiv_id}" if arxiv_id else s2_id
    if not key:
        return []
    data = _get(f"/paper/{key}/references", {"fields": "title,year,authors,externalIds", "limit": 1000})
    out: list[Reference] = []
    for i, item in enumerate((data or {}).get("data") or []):
        p = item.get("citedPaper") or {}
        if not p.get("title"):
            continue
        ext = p.get("externalIds") or {}
        out.append(
            Reference(
                ref=f"R{len(out) + 1}",
                title=p["title"],
                year=p.get("year"),
                authors=[a.get("name", "") for a in (p.get("authors") or [])][:6],
                arxiv=ext.get("ArXiv"),
                s2=p.get("paperId"),
            )
        )
    return out


def match_title(title: str) -> dict | None:
    """Best match for a title: {paperId, title, year, externalIds, authors}."""
    data = _get("/paper/search/match", {"query": title[:300], "fields": "title,year,externalIds,authors,abstract,venue"})
    items = (data or {}).get("data") or []
    return items[0] if items else None


def paper(arxiv_id: str) -> dict | None:
    return _get(f"/paper/arXiv:{arxiv_id}", {"fields": "title,year,venue,externalIds,authors,abstract"})


def paper_by_id(s2_id: str) -> dict | None:
    return _get(f"/paper/{s2_id}", {"fields": "title,year,venue,externalIds,authors,abstract"})
