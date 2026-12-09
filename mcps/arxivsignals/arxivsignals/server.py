"""`arxivsignals` MCP server: today's arXiv papers from https://arxivsignals.io/daily.json.

The feed is downloaded again on every tool call (no cache), so answers always reflect the current feed.
Papers are categorised along these dimensions (list them with `list_categories`):

  contribution_type  new-method, analysis, system, benchmark, theory, new-model, application, dataset,
                     survey, unknown (the feed leaves some empty)
  category           arXiv category, e.g. cs.LG, cs.CV, stat.ML (a paper can have several)
  primary_category   the paper's first arXiv category
  tag                topic tags, e.g. large-language-models, robotics
  lab                lab or institution group, e.g. cmu, tsinghua_pku
  author             author names as in the feed ("Last, First")
  score_band         signal score: 80+, 70-79, 60-69, 50-59, <50, unscored
  releases_code      yes / no
  claims_sota        yes / no

Tool results are compact records with the arXiv and arxivsignals links; `get_paper` returns everything.
"""
from __future__ import annotations

import os
from collections import Counter
from typing import Any, Literal

import httpx
from mcp.server.fastmcp import FastMCP

FEED_URL = os.environ.get("ARXIVSIGNALS_FEED_URL") or "https://arxivsignals.io/daily.json"
TIMEOUT_S = 30

Dimension = Literal["contribution_type", "category", "primary_category", "tag", "lab", "author", "score_band",
                    "releases_code", "claims_sota"]

mcp = FastMCP("arxivsignals", instructions=(
    "Today's arXiv papers from arxivsignals.io, refreshed on every call. Start with feed_info or "
    "list_categories to see what is there, then search_papers / top_papers with filters, and get_paper for "
    "one paper. Always cite papers with their arxiv_url."
))


class FeedError(RuntimeError):
    pass


def fetch_feed() -> dict[str, Any]:
    """Download the feed. Raises FeedError with a readable message on network or format problems."""
    try:
        r = httpx.get(FEED_URL, timeout=TIMEOUT_S, follow_redirects=True, headers={"User-Agent": "arxivsignals-mcp"})
        r.raise_for_status()
        data = r.json()
    except httpx.HTTPError as e:
        raise FeedError(f"Could not download {FEED_URL}: {e}") from None
    except ValueError:
        raise FeedError(f"{FEED_URL} did not return JSON.") from None
    if not isinstance(data, dict) or not isinstance(data.get("papers"), list):
        raise FeedError(f"{FEED_URL} has an unexpected shape (no papers list).")
    return data


def score_band(score: Any) -> str:
    if not isinstance(score, (int, float)):
        return "unscored"
    if score >= 80:
        return "80+"
    if score < 50:
        return "<50"
    lo = int(score) // 10 * 10
    return f"{lo}-{lo + 9}"


def values(p: dict, dim: str) -> list[str]:
    """The paper's values along one dimension (several for multi-valued ones)."""
    if dim == "contribution_type":
        return [p.get("contribution_type") or "unknown"]
    if dim == "category":
        return list(p.get("categories") or [])
    if dim == "primary_category":
        return (p.get("categories") or ["unknown"])[:1]
    if dim == "tag":
        return list(p.get("tags") or [])
    if dim == "lab":
        return [l if isinstance(l, str) else str(l) for l in (p.get("labs") or [])]
    if dim == "author":
        return list(p.get("authors") or [])
    if dim == "score_band":
        return [score_band(p.get("signal_score"))]
    if dim in ("releases_code", "claims_sota"):
        return ["yes" if p.get(dim) else "no"]
    raise ValueError(f"unknown dimension {dim!r}")


def compact(p: dict) -> dict:
    authors = p.get("authors") or []
    return {
        "id": p.get("id"),
        "title": p.get("title"),
        "one_liner": p.get("one_liner"),
        "authors": authors[:5] + ([f"+{len(authors) - 5} more"] if len(authors) > 5 else []),
        "categories": p.get("categories"),
        "tags": p.get("tags"),
        "labs": p.get("labs"),
        "contribution_type": p.get("contribution_type") or "unknown",
        "signal_score": p.get("signal_score"),
        "releases_code": p.get("releases_code"),
        "claims_sota": p.get("claims_sota"),
        "arxiv_url": p.get("arxiv_url"),
        "portal_url": p.get("portal_url"),
    }


def _matches(p: dict, query: str | None, contribution_type: str | None, category: str | None, tag: str | None,
             lab: str | None, author: str | None, min_score: int | None, releases_code: bool | None,
             claims_sota: bool | None) -> bool:
    low = lambda xs: [str(x).lower() for x in xs]  # noqa: E731
    if contribution_type and contribution_type.lower() not in low(values(p, "contribution_type")):
        return False
    if category and category.lower() not in low(values(p, "category")):
        return False
    if tag and tag.lower() not in low(values(p, "tag")):
        return False
    if lab and lab.lower() not in low(values(p, "lab")):
        return False
    if author and not any(author.lower() in a for a in low(values(p, "author"))):
        return False
    if min_score is not None and not (isinstance(p.get("signal_score"), (int, float)) and p["signal_score"] >= min_score):
        return False
    if releases_code is not None and bool(p.get("releases_code")) != releases_code:
        return False
    if claims_sota is not None and bool(p.get("claims_sota")) != claims_sota:
        return False
    if query:
        text = " ".join(str(p.get(k) or "") for k in ("title", "one_liner", "abstract_snippet")).lower()
        text += " " + " ".join(low(p.get("tags") or []))
        if not all(w in text for w in query.lower().split()):
            return False
    return True


def _by_score(ps: list[dict]) -> list[dict]:
    return sorted(ps, key=lambda p: (p.get("signal_score") is not None, p.get("signal_score") or 0), reverse=True)


def _feed_or_error() -> dict | dict[str, str]:
    try:
        return fetch_feed()
    except FeedError as e:
        return {"error": str(e)}


@mcp.tool()
def feed_info() -> dict:
    """The feed's date, number of papers and catalog update time, plus a count per contribution type."""
    d = _feed_or_error()
    if "error" in d:
        return d
    papers = d["papers"]
    return {
        "date": d.get("date"), "catalog_updated_at": d.get("catalog_updated_at"), "paper_count": len(papers),
        "source": d.get("source"), "contribution_types": dict(Counter(v for p in papers for v in values(p, "contribution_type")).most_common()),
    }


@mcp.tool()
def list_categories(dimension: Dimension, limit: int = 50) -> dict:
    """The values of one dimension with how many of today's papers have each, most common first.
    Dimensions: contribution_type, category, primary_category, tag, lab, author, score_band, releases_code, claims_sota."""
    d = _feed_or_error()
    if "error" in d:
        return d
    counts = Counter(v for p in d["papers"] for v in values(p, dimension))
    return {"dimension": dimension, "date": d.get("date"), "distinct": len(counts),
            "values": [{"value": v, "papers": n} for v, n in counts.most_common(max(1, min(limit, 500)))]}


@mcp.tool()
def search_papers(query: str | None = None, contribution_type: str | None = None, category: str | None = None,
                  tag: str | None = None, lab: str | None = None, author: str | None = None, min_score: int | None = None,
                  releases_code: bool | None = None, claims_sota: bool | None = None, limit: int = 20) -> dict:
    """Today's papers matching all given filters, highest signal score first. `query` matches every word in
    the title, one-liner, abstract snippet or tags; `author` matches part of a name; the other filters match
    a dimension value exactly (case-insensitive), e.g. contribution_type="benchmark", category="cs.CL"."""
    d = _feed_or_error()
    if "error" in d:
        return d
    hits = _by_score([p for p in d["papers"] if _matches(p, query, contribution_type, category, tag, lab, author,
                                                         min_score, releases_code, claims_sota)])
    n = max(1, min(limit, 100))
    return {"date": d.get("date"), "matches": len(hits), "papers": [compact(p) for p in hits[:n]]}


@mcp.tool()
def top_papers(n: int = 10, contribution_type: str | None = None, category: str | None = None, tag: str | None = None,
               releases_code: bool | None = None) -> dict:
    """Today's highest-signal papers, optionally within one contribution type, arXiv category or tag."""
    return search_papers(contribution_type=contribution_type, category=category, tag=tag, releases_code=releases_code,
                         limit=n)


@mcp.tool()
def papers_by_author(name: str, limit: int = 20) -> dict:
    """Today's papers with an author whose name contains `name` (e.g. "Hinton" or "Zhang, Wei")."""
    return search_papers(author=name, limit=limit)


@mcp.tool()
def get_paper(paper_id: str) -> dict:
    """One of today's papers in full (all feed fields), by arXiv id such as 2612.08768."""
    d = _feed_or_error()
    if "error" in d:
        return d
    pid = paper_id.strip().removeprefix("arxiv:").removeprefix("https://arxiv.org/abs/")
    for p in d["papers"]:
        if p.get("id") == pid:
            return {**p, "score_band": score_band(p.get("signal_score"))}
    return {"error": f"{paper_id} is not in today's feed ({d.get('date')})."}


def main() -> None:
    mcp.run()


if __name__ == "__main__":
    main()
