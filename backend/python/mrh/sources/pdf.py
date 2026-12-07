"""PDF to text with page markers, a rough section outline, and the bibliography split off."""
from __future__ import annotations

import re

import pymupdf

MAX_BODY_CHARS = 180_000  # ~45k tokens: the full body of almost every ML paper
MAX_REFS_CHARS = 40_000
_REFS_HEAD = re.compile(r"^\s*(references|bibliography|literature cited)\s*$", re.I | re.M)
_APPENDIX_HEAD = re.compile(r"^\s*(appendix|appendices|supplementary material)\b", re.I | re.M)


def pdf_text(data: bytes) -> dict:
    doc = pymupdf.open(stream=data, filetype="pdf")
    pages = []
    for i, page in enumerate(doc):
        pages.append(f"\n\n[page {i + 1}]\n" + page.get_text("text"))
    meta = doc.metadata or {}
    full = "".join(pages)
    doc.close()

    refs = ""
    body = full
    heads = list(_REFS_HEAD.finditer(full))
    if heads:
        h = heads[-1] if len(heads) > 1 and heads[-1].start() > len(full) * 0.5 else heads[0]
        body, rest = full[: h.start()], full[h.end():]
        appendix = _APPENDIX_HEAD.search(rest)
        refs = rest[: appendix.start()] if appendix else rest
        if appendix:  # keep the appendix with the body: results often live there
            body = body + "\n\n" + rest[appendix.start():]
    return {
        "title": (meta.get("title") or "").strip(),
        "author": (meta.get("author") or "").strip(),
        "body": body[:MAX_BODY_CHARS],
        "references_text": refs[:MAX_REFS_CHARS],
        "truncated": len(body) > MAX_BODY_CHARS,
        "n_pages": len(pages),
    }


def guess_title(text: str) -> str:
    for line in text.splitlines():
        s = line.strip()
        if 12 <= len(s) <= 200 and not s.lower().startswith(("[page", "arxiv", "preprint", "published")):
            return s
    return "Untitled paper"
