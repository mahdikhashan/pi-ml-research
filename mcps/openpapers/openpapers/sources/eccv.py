"""ECCV: ecva.net/papers.php lists every year on one page (an accordion per year). The abstract is on each paper's page."""
from __future__ import annotations

import re
from urllib.parse import urljoin

from bs4 import BeautifulSoup

from ..http import SourceError, get
from .common import clean, paper, split_names

PAGE = "https://www.ecva.net/papers.php"


def load(venue, year: int) -> list[dict]:
    soup = BeautifulSoup(get(PAGE).text, "html.parser")
    button = next((b for b in soup.find_all("button", class_="accordion") if re.search(rf"\bECCV\s+{year}\b", b.get_text())), None)
    panel = button.find_next_sibling("div") if button else None
    if panel is None:
        raise SourceError(f"ecva.net lists no ECCV {year} proceedings yet.")
    out = []
    for dt in panel.find_all("dt", class_="ptitle"):
        a = dt.find("a", href=True)
        if not a:
            continue
        url = urljoin(PAGE, a["href"])
        dds = []
        for sib in dt.find_next_siblings():
            if sib.name == "dt":
                break
            if sib.name == "dd":
                dds.append(sib)
        authors = split_names(dds[0].get_text().replace("*", "")) if dds else []
        links = [x for d in dds for x in d.find_all("a", href=True)]
        pdf = next((urljoin(PAGE, x["href"]) for x in links if x.get_text().strip().lower() == "pdf"), None)
        doi = next((m.group(1) for x in links if (m := re.search(r"/chapter/(10\.\d{4,}/[^?#\s]+)", x["href"]))), None)
        out.append(paper(venue, year, re.sub(r"_ECCV_\d{4}_paper\.php$|\.php$", "", url.rsplit("/", 1)[-1]), a.get_text(), authors,
                         url=url, pdf_url=pdf, doi=doi))
    if not out:
        raise SourceError(f"ecva.net lists no papers for ECCV {year}.")
    return out


def abstract(p: dict) -> str | None:
    el = BeautifulSoup(get(p["url"]).text, "html.parser").find(id="abstract")
    return clean(el.get_text()).strip('"') if el else None
