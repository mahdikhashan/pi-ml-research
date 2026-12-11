"""IJCAI: ijcai.org/proceedings/<year>/. The listing has title, authors and DOI; the abstract is on the paper's page.
Only the main track is kept when the proceedings name one (OpenPapers decides the tracks with an LLM; this is a rule)."""
from __future__ import annotations

import re
from urllib.parse import urljoin

from bs4 import BeautifulSoup

from ..http import SourceError, get
from .common import clean, paper

BASE = "https://www.ijcai.org"


def load(venue, year: int) -> list[dict]:
    r = get(f"{BASE}/proceedings/{year}/")
    if r.status_code != 200:
        raise SourceError(f"ijcai.org has no proceedings for IJCAI {year} (HTTP {r.status_code}).")
    soup = BeautifulSoup(r.text, "html.parser")
    sections = soup.find_all("div", class_="section")
    main = [s for s in sections if re.search(r"main track", (s.find(class_="section_title") or s).get_text(), re.I)]
    out = []
    for sec in main or sections:
        for row in sec.find_all("div", class_="paper_wrapper"):
            a = row.find("a", class_="title")
            if not a:
                continue
            url = urljoin(BASE, a["href"])
            native = url.rstrip("/").rsplit("/", 1)[-1]
            who = row.find("div", class_="authors")
            doi = row.find("a", href=re.compile(r"doi\.org/"))
            out.append(paper(venue, year, native, a.get_text(), [clean(x) for x in (who.get_text(",").split(",") if who else [])],
                             url=url, doi=re.sub(r"^https?://(?:dx\.)?doi\.org/", "", doi["href"]) if doi else None,
                             pdf_url=f"{BASE}/proceedings/{year}/{int(native):04d}.pdf" if native.isdigit() else None))
    if not out:
        raise SourceError(f"ijcai.org lists no papers for IJCAI {year}.")
    return out


def abstract(p: dict) -> str | None:
    box = BeautifulSoup(get(p["url"]).text, "html.parser").find(class_="article__abstract")
    if not box:
        return None
    paras = [clean(x.get_text()) for x in box.find_all("p") if "eyebrow" not in (x.get("class") or [])]
    return " ".join(x for x in paras if x) or None
