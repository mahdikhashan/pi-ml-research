"""`potentialpaper` MCP server: the public reads of potentialpaper.com (no token needed).

Every page has an identifier: `arxiv:1706.03762`, `openreview:<forum id>`, `venue:iclr`, `venue:iclr/2027`,
`org:google`, `category:<name>`. The tools also accept a bare arXiv id, an arXiv or OpenReview link, and
`iclr/2027` where a venue is meant. Reviews are OpenReview's, CC BY 4.0: each keeps its licence and source link.
"""
from __future__ import annotations

import os
import re
import statistics
from typing import Any, Literal
from urllib.parse import parse_qs, quote, urlparse

import httpx
from mcp.server.fastmcp import FastMCP

API = (os.environ.get("POTENTIALPAPER_API_URL") or "https://potentialpaper.com/api/v1").rstrip("/")
TIMEOUT_S = 40

mcp = FastMCP("potentialpaper", instructions=(
    "Papers, venues, peer reviews and review scores from potentialpaper.com. Find a venue's submissions with "
    "search_venue_papers, read one paper with get_paper and its reviews with get_reviews, and compare scores "
    "with venue_scores and score_distribution. Quote reviews with their source link (CC BY 4.0)."
))


class ApiError(RuntimeError):
    pass


def identifier(text: str, venue: bool = False) -> str:
    """The page identifier for what was typed: an identifier, a link, a bare arXiv id or a venue path."""
    s = text.strip()
    if s.startswith(("http://", "https://")):
        u = urlparse(s)
        parts = [p for p in u.path.split("/") if p]
        if u.netloc.endswith("arxiv.org") and len(parts) > 1:
            return "arxiv:" + re.sub(r"(v\d+)?(\.pdf)?$", "", "/".join(parts[1:]))
        if u.netloc.endswith("openreview.net") and (forum := parse_qs(u.query).get("id")):
            return "openreview:" + forum[0]
        if u.netloc.endswith("potentialpaper.com") and len(parts) > 1 and parts[0] in ("v", "o"):
            return ("venue:" if parts[0] == "v" else "org:") + "/".join(parts[1:])
        raise ApiError(f"{s} is not a link to a paper, venue or organisation")
    if re.fullmatch(r"\d{4}\.\d{4,5}(v\d+)?", s):
        return "arxiv:" + s.split("v")[0]
    if venue and not s.startswith("venue:"):
        return "venue:" + s.lower().replace(" ", "/")
    return s


def fetch(path: str, **params: Any) -> dict:
    """One read. Raises ApiError with the service's own message."""
    query = {k: v for k, v in params.items() if v is not None}
    try:
        r = httpx.get(API + path, params=query, timeout=TIMEOUT_S, follow_redirects=True,
                      headers={"User-Agent": "potentialpaper-mcp"})
        data = r.json()
    except httpx.HTTPError as e:
        raise ApiError(f"Could not reach {API}: {e}") from None
    except ValueError:
        raise ApiError(f"{API} did not return JSON (status {r.status_code}).") from None
    if r.is_error:
        raise ApiError((data.get("error") or {}).get("message") or f"status {r.status_code}")
    return data


def page_path(ident: str, tail: str = "") -> str:
    return f"/pages/{quote(ident, safe='')}{tail}"


def guarded(fn):
    """Tools answer with {"error": …} rather than failing the call."""
    try:
        return fn()
    except ApiError as e:
        return {"error": str(e)}


def cut(value: Any, limit: int) -> Any:
    if isinstance(value, str) and len(value) > limit:
        return value[:limit].rstrip() + "…"
    return value


def bound(n: int, top: int) -> int:
    return max(1, min(n, top))


@mcp.tool()
def get_paper(paper: str) -> dict:
    """A paper's title, authors, abstract, links and the venues and organisations it belongs to.
    `paper` is an arXiv id or link, an OpenReview link, or an identifier such as openreview:iqGrRkvjJU."""
    def run():
        ident = identifier(paper)
        page = fetch(page_path(ident))
        files = fetch(page_path(ident, "/files"))
        info = dict(files.get("kindFile") or {})
        if "abstract" in info:
            info["abstract"] = cut(info["abstract"], 2500)
        return {"identifier": page["identifier"], "name": page["name"], "url": page["url"], "kind": page["kind"], **info,
                "in": [{"identifier": s["identifier"], "name": s["name"]} for s in page.get("scopes") or []],
                "has": page.get("facts"), "links": (files.get("links") or [])[:20],
                "sections": [{"title": s.get("title"), "markdown": cut(s.get("markdown"), 1500)}
                             for s in (files.get("sections") or [])[:8]]}
    return guarded(run)


@mcp.tool()
def get_reviews(paper: str, max_chars_per_field: int = 1200, include_comments: bool = False) -> dict:
    """A paper's submissions: status, decision, TL;DR, every review with its scores, the meta-review and the
    decision. `include_comments` adds author rebuttals and discussion."""
    def run():
        limit = bound(max_chars_per_field, 8000)
        out = []
        for s in fetch(page_path(identifier(paper), "/submissions")).get("submissions") or []:
            notes = [
                {"kind": n.get("kind"), "by": n.get("signature"), "content": {k: cut(v, limit) for k, v in (n.get("content") or {}).items()},
                 "license": n.get("license"), "url": n.get("url")}
                for n in s.get("notes") or [] if include_comments or n.get("kind") != "comment"
            ]
            out.append({"venue": (s.get("venue") or {}).get("name"), "status": s.get("status"), "decision": s.get("decision"),
                        "tldr": s.get("tldr"), "keywords": s.get("keywords"), "primary_area": s.get("primaryArea"),
                        "url": s.get("url"), "notes": notes})
        return {"submissions": out}
    return guarded(run)


@mcp.tool()
def search_venue_papers(venue: str, query: str | None = None,
                        status: Literal["accepted", "under_review", "rejected", "desk_rejected", "withdrawn", "unknown"] | None = None,
                        decision: str | None = None, limit: int = 20, offset: int = 0) -> dict:
    """Submissions to a venue ("iclr/2027", or "neurips" for all its years), optionally matching a title query,
    a status or a decision. Pass next_offset back as offset for more."""
    def run():
        ident = identifier(venue, venue=True)
        data = fetch(page_path(ident, "/venue-papers"), q=query, status=status, decision=decision,
                     limit=bound(limit, 100), offset=max(0, offset))
        return {"venue": ident, "total": data.get("total"), "next_offset": data.get("nextOffset"), "papers": [
            {"identifier": p["identifier"], "title": p.get("title"), "status": p.get("status"), "decision": p.get("decision"),
             "venue": (p.get("venue") or {}).get("name"), "openreview_url": p.get("url")} for p in data.get("papers") or []]}
    return guarded(run)


@mcp.tool()
def list_scope_papers(scope: str, limit: int = 20, offset: int = 0) -> dict:
    """The papers of a venue, organisation or category page, e.g. org:google or venue:neurips/2026."""
    def run():
        data = fetch(page_path(identifier(scope), "/members"), limit=bound(limit, 200), offset=max(0, offset))
        return {"total": data.get("total"), "next_offset": data.get("nextOffset"), "papers": [
            {"identifier": p["identifier"], "title": p.get("name"), "year": p.get("year"), "url": p.get("url")}
            for p in data.get("papers") or []]}
    return guarded(run)


@mcp.tool()
def organisation(org: str) -> dict:
    """An organisation's overview: parent, departments and labs, members, and the venues its papers are at."""
    def run():
        ident = org if org.startswith(("org:", "http")) else f"org:{org.strip().lower().replace(' ', '-')}"
        return fetch(page_path(identifier(ident), "/org"))
    return guarded(run)


@mcp.tool()
def venue_scores(scope: str) -> dict:
    """Which review score fields a venue (or organisation or category) has, with counts per outcome. Use
    a row's venue_id and field with score_distribution."""
    def run():
        ident = identifier(scope, venue=not scope.startswith(("org:", "category:", "venue:", "http")))
        data = fetch(page_path(ident, "/scores"))
        return {"scope": ident, "scores": [
            {"venue": s["venue"]["name"], "venue_page": (s["venue"].get("page") or {}).get("identifier"), "venue_id": s["venue"]["id"],
             "field": s.get("field"), "label": s.get("label"), "count": s.get("count"), "range": [s.get("min"), s.get("max")],
             "by_status": s.get("byStatus"), "hidden": s.get("hidden")} for s in data.get("scores") or []]}
    return guarded(run)


def summary(values: list[float]) -> dict:
    if not values:
        return {"n": 0}
    q = statistics.quantiles(values, n=10, method="inclusive") if len(values) > 1 else [values[0]] * 9
    return {"n": len(values), "mean": round(statistics.fmean(values), 3), "median": round(statistics.median(values), 3),
            "p10": round(q[0], 3), "p90": round(q[-1], 3), "min": min(values), "max": max(values)}


@mcp.tool()
def score_distribution(venue: str, venue_id: str, field: str = "rating", score: float | None = None) -> dict:
    """The spread of one score (each submission's mean over its reviews) at one venue, overall and by outcome.
    Give `score` to also get the share of submissions below it. venue_id and field come from venue_scores."""
    def run():
        data = fetch(page_path(identifier(venue, venue=True), f"/scores/{quote(venue_id, safe='')}/{quote(field, safe='')}"))
        values = data.get("values") or []
        out = {"venue": (data.get("venue") or {}).get("name"), "field": data.get("field"), "label": data.get("label"),
               "range": [data.get("min"), data.get("max")], "decisions_out": data.get("decisionsOut"), "hidden": data.get("hidden"),
               "all": summary(values), "histogram": data.get("bins"),
               "by_outcome": {k: summary(v.get("values") or []) for k, v in (data.get("split") or {}).items()}}
        if score is not None and values:
            out["percent_below_score"] = round(100 * sum(v < score for v in values) / len(values), 1)
        return out
    return guarded(run)


@mcp.tool()
def recent_changes(kind: Literal["paper", "venue", "category", "org", "user"] | None = None, limit: int = 20) -> dict:
    """The newest edits across potentialpaper pages."""
    def run():
        data = fetch("/changes", kind=kind, limit=bound(limit, 100))
        return {"changes": [{"page": (c.get("page") or {}).get("identifier"), "name": (c.get("page") or {}).get("name"),
                             "summary": c.get("summary"), "at": c.get("at")} for c in data.get("changes") or []]}
    return guarded(run)


def main() -> None:
    mcp.run()


if __name__ == "__main__":
    main()
