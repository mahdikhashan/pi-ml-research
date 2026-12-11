from __future__ import annotations

import re


def paper(venue, year: int, native: str, title: str, authors: list[str], *, abstract: str | None = None, doi: str | None = None,
          url: str | None = None, pdf_url: str | None = None, **extra) -> dict:
    """The record every source returns. `id` is `<venue>:<year>:<native id>`, so a paper can be found by id alone."""
    return {"id": f"{venue.key}:{year}:{native}", "title": clean(title), "authors": [clean(a) for a in authors if clean(a)],
            "abstract": clean(abstract) or None, "venue": venue.name, "year": year, "doi": doi or None, "url": url,
            "pdf_url": pdf_url or None, **extra}


def clean(s: str | None) -> str:
    return re.sub(r"\s+", " ", (s or "").replace("\xa0", " ")).strip()


def split_names(s: str) -> list[str]:
    """'A B, C D and E F' -> ['A B', 'C D', 'E F']."""
    return [clean(x) for x in re.split(r",\s*|\s+and\s+|\s*;\s*", s) if clean(x)]
