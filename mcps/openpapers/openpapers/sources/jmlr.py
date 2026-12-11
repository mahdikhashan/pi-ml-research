"""JMLR: jmlr.org, volume = year - 1999. The listing has title, authors and links; the abstract is on the paper's page."""
from __future__ import annotations

import re
from urllib.parse import urljoin

from bs4 import BeautifulSoup

from ..http import SourceError, get
from .common import clean, paper, split_names

BASE = "https://jmlr.org"


def load(venue, year: int) -> list[dict]:
    vol = year - 1999
    r = get(f"{BASE}/papers/v{vol}/")
    if r.status_code != 200:
        raise SourceError(f"jmlr.org has no volume {vol} ({year}) (HTTP {r.status_code}).")
    page = f"{BASE}/papers/v{vol}/"
    out = []
    for dt in BeautifulSoup(r.text, "html.parser").find_all("dt"):
        dd = dt.find_next_sibling("dd")
        abs_link = dd.find("a", string=re.compile(r"abs", re.I)) if dd else None
        if not abs_link:
            continue
        url = urljoin(page, abs_link["href"])
        pdf = dd.find("a", string=re.compile(r"pdf", re.I))
        who = dd.find("i")
        out.append(paper(venue, year, re.sub(r"\.html$", "", url.rsplit("/", 1)[-1]), dt.get_text(), split_names(who.get_text()) if who else [],
                         url=url, pdf_url=urljoin(page, pdf["href"]) if pdf else None))
    if not out:
        raise SourceError(f"jmlr.org lists no papers for volume {vol} ({year}).")
    return out


def abstract(p: dict) -> str | None:
    soup = BeautifulSoup(get(p["url"]).text, "html.parser")
    el = soup.find("p", class_="abstract")
    if el:
        return clean(el.get_text())
    head = soup.find("h3", string=re.compile("abstract", re.I))
    if head:
        parts = []
        for sib in head.next_siblings:
            if getattr(sib, "name", None) in ("h3", "h2", "hr"):
                break
            parts.append(sib.get_text() if hasattr(sib, "get_text") else str(sib))
        return clean(" ".join(parts)) or None
    return None
