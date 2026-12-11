"""CVPR and ICCV: openaccess.thecvf.com. The listing has title and authors; the abstract is on each paper's page.
2018 to 2020 are split into one page per day; the others have a `?day=all` page."""
from __future__ import annotations

import re
from urllib.parse import urljoin

from bs4 import BeautifulSoup

from ..http import SourceError, get
from .common import clean, paper

BASE = "https://openaccess.thecvf.com"


def _pages(name: str) -> list[str]:
    r = get(f"{BASE}/{name}?day=all")
    if r.status_code == 200 and 'class="ptitle"' in r.text:
        return [r.text]
    base = get(f"{BASE}/{name}")
    if base.status_code != 200:
        return []
    if 'class="ptitle"' in base.text:
        return [base.text]
    days = sorted({urljoin(BASE + "/", a["href"]) for a in BeautifulSoup(base.text, "html.parser").find_all("a", href=re.compile(r"\?day=\d"))})
    return [get(d).text for d in days]


def load(venue, year: int) -> list[dict]:
    pages = _pages(f"{venue.name}{year}")
    out, seen = [], set()
    for html in pages:
        for dt in BeautifulSoup(html, "html.parser").find_all("dt", class_="ptitle"):
            a = dt.find("a", href=True)
            if not a or a["href"] in seen:
                continue
            seen.add(a["href"])
            dd = dt.find_next_sibling("dd")
            authors = [clean(x.get_text()) for x in dd.find_all("a")] if dd else []
            href = urljoin(BASE + "/", a["href"])
            native = re.sub(r"\.html$", "", href.rsplit("/", 1)[-1])
            out.append(paper(venue, year, native, a.get_text(), [x for x in authors if x],
                             url=href, pdf_url=href.replace("/html/", "/papers/").replace(".html", ".pdf")))
    if not out:
        raise SourceError(f"openaccess.thecvf.com has no papers for {venue.name} {year}.")
    return out


def abstract(p: dict) -> str | None:
    el = BeautifulSoup(get(p["url"]).text, "html.parser").find(id="abstract")
    return clean(el.get_text()) if el else None
