"""The MCP server of one venue (`build`) and the entry point that runs it."""
from __future__ import annotations

from mcp.server.fastmcp import FastMCP
from mcp.server.fastmcp.exceptions import ToolError

from . import cache
from .engine import Engine, view
from .http import SourceError
from .sources import local
from .venues import VENUES

FIELDS = "id, title, authors, abstract, venue, year, doi (null when the source has none), url (the paper page), pdf_url"
MAX_YEARS = 8  # a search without a year reads at most this many years


def build(key: str) -> FastMCP:
    venue = VENUES[key]
    engine = Engine(venue)
    how = {
        "anthology": "the ACL Anthology",
        "pmlr": "proceedings.mlr.press (PMLR)",
        "openreview": "OpenReview, with your own login (OPENREVIEW_USERNAME, OPENREVIEW_PASSWORD)",
        "local": "your local OpenPapers data (OPENPAPERS_DATA); there is no open source this server can read",
    }.get(venue.source, "the venue's own proceedings pages")
    mcp = FastMCP(f"openpapers-{key}", instructions=(
        f"{venue.name} ({venue.full_name}) papers, read from {how}. Start with venue_info or list_years, then search_papers "
        f"(optionally with a year or author) or list_papers; get_paper returns one paper in full. Papers have: {FIELDS}. "
        "Cite papers with their url (or doi). " + venue.note))

    def run(fn):
        try:
            return fn()
        except SourceError as e:
            raise ToolError(str(e)) from None

    def span(year: int | None, from_year: int | None, to_year: int | None) -> list[int]:
        known = engine.years()
        if year:
            return [year]
        if from_year or to_year:
            lo, hi = from_year or known[0], to_year or known[-1]
            return [y for y in known if lo <= y <= hi][-MAX_YEARS:]
        return [engine.latest()]

    @mcp.tool()
    def venue_info() -> dict:
        """What this server serves: the venue, the years OpenPapers covers, where the data comes from, and any limits."""
        return {"venue": venue.name, "name": venue.full_name, "years": venue.years, "local_years": local.years(venue),
                "source": how, "abstracts": "read from each paper's page for the papers a call returns" if venue.lazy else
                ("none published" if key == "aamas" else "included"), "fields": FIELDS, "note": venue.note or None,
                "cache": str(cache.cache_dir())}

    @mcp.tool()
    def list_years() -> dict:
        """Years that can be read: OpenPapers' coverage for this venue plus any years found in local OpenPapers data."""
        return {"venue": venue.name, "years": engine.years(), "local_years": local.years(venue)}

    @mcp.tool()
    def search_papers(query: str = "", year: int | None = None, from_year: int | None = None, to_year: int | None = None,
                      author: str | None = None, limit: int = 10) -> dict:
        """Search papers by words in the title, authors or abstract (all words must match), best matches first.
        Give `year`, or `from_year`/`to_year` (at most 8 years are read), else the latest year is searched. `author` keeps
        papers with a matching author name. Abstracts in results are cut at 600 characters; use get_paper for all of it."""
        limit = max(1, min(limit, 50))

        def go():
            years = span(year, from_year, to_year)
            hits, total = engine.search(query, years, author, limit)
            engine.fill_abstracts(hits)
            return {"venue": venue.name, "searched_years": years, "total_matches": total, "papers": [view(p) for p in hits]}
        return run(go)

    @mcp.tool()
    def papers_by_author(author: str, year: int | None = None, from_year: int | None = None, to_year: int | None = None,
                         limit: int = 20) -> dict:
        """Papers with an author whose name contains `author` (same years rules as search_papers)."""
        return search_papers(query="", year=year, from_year=from_year, to_year=to_year, author=author, limit=limit)

    @mcp.tool()
    def list_papers(year: int | None = None, offset: int = 0, limit: int = 25) -> dict:
        """The papers of one year in the source's order, `limit` (at most 50) at a time from `offset`."""
        limit = max(1, min(limit, 50))

        def go():
            y = year or engine.latest()
            papers = engine.papers(y)
            page = papers[max(0, offset):max(0, offset) + limit]
            engine.fill_abstracts(page)
            return {"venue": venue.name, "year": y, "total": len(papers), "offset": max(0, offset), "papers": [view(p) for p in page]}
        return run(go)

    @mcp.tool()
    def get_paper(paper_id: str) -> dict:
        """One paper in full (all fields, complete abstract) by its id, as returned by the other tools."""
        def go():
            parts = paper_id.split(":", 2)
            if len(parts) != 3 or parts[0] != key or not parts[1].isdigit():
                raise SourceError(f"'{paper_id}' is not an id of a {venue.name} paper (they look like {key}:2023:<id>).")
            for p in engine.papers(int(parts[1])):
                if p["id"] == paper_id:
                    engine.fill_abstracts([p])
                    return view(p, full=True)
            raise SourceError(f"No paper {paper_id}.")
        return run(go)

    return mcp


def run(key: str) -> None:
    build(key).run()
