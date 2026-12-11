"""ACL Anthology (ACL, EMNLP, NAACL, EACL, COLING, TACL): the Anthology's XML files on GitHub, one per venue and year.

Files are `data/xml/<year>.<venue>.xml` (2020 on, and most earlier years re-ingested), or `<letter><yy>.xml` for older
ones (P19 = ACL 2019). Workshop, tutorial, demo and student-research volumes are left out: OpenPapers keeps the main
program only. Findings volumes live in their own file and are not included.
"""
from __future__ import annotations

import re
import xml.etree.ElementTree as ET

from ..http import SourceError, get
from .common import clean, paper

RAW = "https://raw.githubusercontent.com/acl-org/acl-anthology/master/data/xml/{name}.xml"
LETTER = {"acl": "P", "emnlp": "D", "naacl": "N", "eacl": "E", "coling": "C", "tacl": "Q"}
SKIP = re.compile(r"workshop|tutorial|demonstration|demo\b|student research|doctoral|shared task|findings", re.I)


def _text(el: ET.Element | None) -> str:
    return clean("".join(el.itertext())) if el is not None else ""


def _names(year: int, venue_key: str) -> list[str]:
    new = f"{year}.{venue_key}"
    old = f"{LETTER[venue_key]}{year % 100:02d}"
    return [new, old] if year >= 2020 else [old, new]


def _anthology_id(collection: str, volume: str, paper: str) -> str:
    """2023.acl + long + 911 -> 2023.acl-long.911; P19 + 1 + 82 -> P19-1082."""
    if re.fullmatch(r"[A-Z]\d\d", collection or "") and paper.isdigit():
        return f"{collection}-{volume}{int(paper):03d}"
    return f"{collection}-{volume}.{paper}"


def load(venue, year: int) -> list[dict]:
    root = None
    for name in _names(year, venue.key):
        r = get(RAW.format(name=name))
        if r.status_code == 200:
            root = ET.fromstring(r.content)
            break
    if root is None:
        raise SourceError(f"The ACL Anthology has no data file for {venue.name} {year}.")
    out = []
    for vol in root.iter("volume"):
        booktitle = _text(vol.find("meta/booktitle"))
        if SKIP.search(booktitle):
            continue
        for p in vol.findall("paper"):
            title = _text(p.find("title"))
            url_el = p.find("url")
            native = clean(url_el.text) if url_el is not None and url_el.text else _anthology_id(root.get("id"), vol.get("id"), p.get("id"))
            if not title or not native or p.get("id") == "0":
                continue
            authors = [clean(f"{_text(a.find('first'))} {_text(a.find('last'))}") for a in p.findall("author")]
            doi = clean(p.findtext("doi")) or None
            out.append(paper(venue, year, native, title, authors, abstract=_text(p.find("abstract")), doi=doi,
                             url=f"https://aclanthology.org/{native}/", pdf_url=f"https://aclanthology.org/{native}.pdf"))
    if not out:
        raise SourceError(f"The ACL Anthology file for {venue.name} {year} has no main-program papers.")
    return out
