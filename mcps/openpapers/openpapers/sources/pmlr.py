"""PMLR (ICML, COLT, UAI, AISTATS, CoRL): proceedings.mlr.press. The volume is found on the index page; each volume
has one `bibliography.bib` with title, authors, abstract, url and pdf for every paper."""
from __future__ import annotations

import re

from ..http import SourceError, get
from .common import clean, paper

INDEX = "https://proceedings.mlr.press/"
SKIP = re.compile(r"workshop|satellite|tutorial|\bat (?:icml|colt|uai|aistats|corl)\b|symposium", re.I)


def _pattern(key: str, year: int) -> re.Pattern:
    return {
        "icml": re.compile(rf"\bICML\s+{year}\b|International\s+Conference\s+on\s+Machine\s+Learning\W*{year}\s*$", re.I),
        "aistats": re.compile(rf"\b(?:Proceedings\s+of\s+AISTATS\s+{year}|AISTATS\s+{year}\s+Proceedings)\b", re.I),
        "colt": re.compile(rf"\bCOLT\b.*?\b{year}\b|\b{year}\b.*?\bCOLT\b", re.I),
        "uai": re.compile(rf"\b(?:Proceedings\s+of.*?UAI\s+{year}|UAI\s+{year}.*?Proceedings)\b", re.I),
        "corl": re.compile(rf"\bCoRL\s+{year}\b", re.I),
    }[key]


def volume(venue, year: int) -> str:
    html = get(INDEX).text
    pat = _pattern(venue.key, year)
    found = []
    for m in re.finditer(r'<li>\s*<a href="(v\d+)/?"[^>]*>.*?</a>\s*(.*?)</li>', html, re.S):
        text = re.sub(r"<[^>]+>", "", m.group(2)).strip()
        if pat.search(text):
            found.append((m.group(1), text))
    main = [f for f in found if not SKIP.search(f[1])]
    if not (main or found):
        raise SourceError(f"PMLR has no volume for {venue.name} {year}.")
    return (main or found)[0][0]


def _bib_names(s: str) -> list[str]:
    """BibTeX 'Last, First and Last, First' -> ['First Last', ...]."""
    out = []
    for a in re.split(r"\s+and\s+", s):
        last, _, first = a.partition(",")
        out.append(clean(f"{first} {last}" if first else last))
    return [a.strip("{}") for a in out if a]


def _braced(entry: str, field: str) -> str | None:
    m = re.search(rf"^\s*{field}\s*=\s*\{{", entry, re.M)
    if not m:
        return None
    i, depth = m.end(), 1
    while i < len(entry) and depth:
        depth += {"{": 1, "}": -1}.get(entry[i], 0)
        i += 1
    return entry[m.end():i - 1].strip()


def load(venue, year: int) -> list[dict]:
    vol = volume(venue, year)
    r = get(f"{INDEX}{vol}/assets/bib/bibliography.bib")
    if r.status_code != 200:
        raise SourceError(f"PMLR volume {vol} ({venue.name} {year}) has no bibliography file (HTTP {r.status_code}).")
    out = []
    for entry in re.split(r"\n(?=@)", r.text):
        if not entry.lstrip().startswith("@InProceedings"):
            continue
        key = re.match(r"\s*@InProceedings\{([^,]+),", entry).group(1)
        title = _braced(entry, "title")
        if not title or re.search(r"\bpreface\b", title, re.I):
            continue  # front matter: the volume's preface is listed like a paper
        title = re.sub(r"[{}]", "", title)
        authors = _bib_names(_braced(entry, "author") or "")
        out.append(paper(venue, year, key.removeprefix("pmlr-"), title, authors, abstract=_braced(entry, "abstract"),
                         url=_braced(entry, "url"), pdf_url=_braced(entry, "pdf"), doi=_braced(entry, "doi")))
    if not out:
        raise SourceError(f"PMLR volume {vol} ({venue.name} {year}) has no papers.")
    return out
