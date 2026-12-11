"""NeurIPS: papers.nips.cc. The listing has title, authors and track; the abstract is on each paper's page."""
from __future__ import annotations

import re

from bs4 import BeautifulSoup

from ..http import SourceError, get
from .common import clean, paper, split_names

BASE = "https://papers.nips.cc"


def load(venue, year: int) -> list[dict]:
    r = get(f"{BASE}/paper_files/paper/{year}")
    if r.status_code != 200:
        raise SourceError(f"papers.nips.cc has no proceedings for NeurIPS {year} (HTTP {r.status_code}).")
    soup = BeautifulSoup(r.text, "html.parser")
    out = []
    for li in soup.find_all("li"):
        a = li.find("a", href=re.compile(r"/hash/[0-9a-f]+-Abstract"))
        if not a:
            continue
        href = a["href"]
        native = re.search(r"/hash/([0-9a-f]+)-Abstract", href).group(1)
        authors = li.find("span", class_="paper-authors") or li.find("i")
        out.append(paper(venue, year, native, a.get_text(), split_names(authors.get_text()) if authors else [],
                         url=BASE + href, pdf_url=BASE + href.replace("/hash/", "/file/").replace("-Abstract", "-Paper").replace(".html", ".pdf")))
    if not out:
        raise SourceError(f"papers.nips.cc lists no papers for NeurIPS {year}.")
    return out


def abstract(p: dict) -> str | None:
    soup = BeautifulSoup(get(p["url"]).text, "html.parser")
    meta = soup.find("meta", attrs={"name": "citation_abstract"})
    if meta and meta.get("content"):
        return clean(meta["content"])
    head = next((h for h in soup.find_all(["h2", "h3", "h4"]) if clean(h.get_text()).lower() == "abstract"), None)
    if head:
        for el in head.find_all_next("p", limit=3):
            if clean(el.get_text()):
                return clean(el.get_text())
    return None
