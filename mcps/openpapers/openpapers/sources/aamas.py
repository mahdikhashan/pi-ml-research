"""AAMAS: the IFAAMAS contents page of the year. It lists title, authors and PDF, and publishes no abstracts."""
from __future__ import annotations

import re

from bs4 import BeautifulSoup

from ..http import SourceError, get
from .common import clean, paper

SKIP = re.compile(r"extended abstract|demo|doctoral|blue sky|jaamas|journal|keynote|invited|tutorial|workshop|panel|competition|"
                  r"award|welcome|committee|sponsor|preface|index", re.I)


def load(venue, year: int) -> list[dict]:
    url = f"https://www.ifaamas.org/Proceedings/aamas{year}/forms/contents.htm"
    r = get(url)
    if r.status_code != 200:
        raise SourceError(f"ifaamas.org has no contents page for AAMAS {year} (HTTP {r.status_code}).")
    out, section = [], ""
    for p in BeautifulSoup(r.text, "html.parser").find_all("p"):
        a = p.find("a", href=re.compile(r"\.pdf$"))
        if not a:
            if p.find("a", attrs={"name": True}) or p.find("strong"):
                section = clean(p.get_text())  # a section heading; sessions and tracks are named like "Research Papers"
            continue
        if SKIP.search(section) or not re.search(r"\(page\s+\d+\)", p.get_text(), re.I):
            continue
        for tag in p.find_all(["i", "em"]):
            tag.decompose()  # affiliations
        box = next((f for f in p.find_all("font") if f.find("br")), None)
        authors = [clean(BeautifulSoup(x, "html.parser").get_text()).rstrip(",")
                   for x in re.split(r"<br\s*/?>", str(box), flags=re.I)] if box else []
        pdf = re.sub(r"^\.\./", f"https://www.ifaamas.org/Proceedings/aamas{year}/", a["href"])
        out.append(paper(venue, year, re.sub(r"\.pdf$", "", a["href"].rsplit("/", 1)[-1]), a.get_text(), [x for x in authors if x],
                         url=pdf, pdf_url=pdf))
    if not out:
        raise SourceError(f"ifaamas.org lists no main-track papers for AAMAS {year}.")
    return out
