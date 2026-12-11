"""Load a venue-year (local data, cache, or live source), search it, and fill abstracts that need a page fetch."""
from __future__ import annotations

import importlib
from concurrent.futures import ThreadPoolExecutor

from . import cache
from .http import SourceError
from .sources import local
from .venues import Venue

TRUNCATE = 600  # characters of abstract in lists and search hits; get_paper has all of it


class Engine:
    def __init__(self, venue: Venue) -> None:
        self.venue = venue
        self._mem: dict[int, list[dict]] = {}
        self._src = importlib.import_module(f"openpapers.sources.{venue.source}")

    # ---- years -------------------------------------------------------------------------------

    def years(self) -> list[int]:
        return sorted(set(self.venue.years) | set(local.years(self.venue)))

    def latest(self) -> int:
        """The newest year that loads (a year OpenPapers lists may not be published at the source yet)."""
        error: Exception | None = None
        for year in reversed(self.years()[-4:]):
            try:
                self.papers(year)
                return year
            except SourceError as e:
                error = e
        raise error or SourceError(f"No years known for {self.venue.name}.")

    # ---- loading -----------------------------------------------------------------------------

    def papers(self, year: int) -> list[dict]:
        if year in self._mem:
            return self._mem[year]
        v = self.venue
        if local.has(v, year):
            data = local.load(v, year)
        else:
            data = cache.load(f"{v.key}-{year}")
            if data is None:
                if v.source == "local":
                    raise SourceError(f"{v.name} has no open source this server can read. {v.note} Point OPENPAPERS_DATA at "
                                      f"OpenPapers output that contains metadata/{v.key}/{v.key}_{year}.json.")
                data = self._src.load(v, year)
                cache.save(f"{v.key}-{year}", data)
        self._mem[year] = data
        return data

    def fill_abstracts(self, papers: list[dict]) -> None:
        """For venues whose listing has no abstracts: read them from the papers' own pages (6 at a time), and keep them."""
        fetch = getattr(self._src, "abstract", None)
        todo = [p for p in papers if fetch and not p["abstract"] and not p.get("_abstract_tried") and p["url"]]
        if not todo:
            return

        def one(p: dict) -> None:
            try:
                p["abstract"] = fetch(p)
            except SourceError:
                pass
            p["_abstract_tried"] = True

        with ThreadPoolExecutor(max_workers=6) as ex:
            list(ex.map(one, todo))
        for year in {p["year"] for p in todo}:
            if year in self._mem and not local.has(self.venue, year):
                cache.save(f"{self.venue.key}-{year}", self._mem[year])

    # ---- queries -----------------------------------------------------------------------------

    def search(self, query: str, years: list[int], author: str | None, limit: int) -> tuple[list[dict], int]:
        tokens = [t for t in query.lower().split() if t]
        who = (author or "").lower().strip()
        hits: list[tuple[int, int, dict]] = []
        n = 0
        for y in years:
            for i, p in enumerate(self.papers(y)):
                if who and not any(who in a.lower() for a in p["authors"]):
                    continue
                title, rest = p["title"].lower(), (" ".join(p["authors"]) + " " + (p["abstract"] or "")).lower()
                if not all(t in title or t in rest for t in tokens):
                    continue
                n += 1
                hits.append((-sum(3 if t in title else 1 for t in tokens), n, p))
        hits.sort(key=lambda h: (h[0], h[1]))
        return [h[2] for h in hits[:limit]], n


def view(p: dict, full: bool = False) -> dict:
    """The record a tool returns: the required fields, plus the PDF link. Abstracts are cut in lists."""
    abstract = p["abstract"]
    out = {k: p[k] for k in ("id", "title", "authors", "abstract", "venue", "year", "doi", "url", "pdf_url")}
    if abstract and not full and len(abstract) > TRUNCATE:
        out["abstract"] = abstract[:TRUNCATE].rsplit(" ", 1)[0] + "…"
        out["abstract_truncated"] = True
    return out
