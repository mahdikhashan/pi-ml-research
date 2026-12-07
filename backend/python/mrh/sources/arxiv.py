"""arXiv: id parsing, metadata (export API) and PDF download."""
from __future__ import annotations

import re
import xml.etree.ElementTree as ET

import httpx

from ..paths import library_dir, sha256_bytes

UA = {"User-Agent": "minimal-research-harness/0.1 (+https://github.com/mahdikhashan/minimal-research-harness)"}
_ID = re.compile(r"(?:arxiv[:/ ]|abs/|pdf/|html/)?(\d{4}\.\d{4,5}|[a-z\-]+(?:\.[A-Z]{2})?/\d{7})(?:v\d+)?", re.I)
ATOM = "{http://www.w3.org/2005/Atom}"


def parse_arxiv_id(text: str) -> str | None:
    text = text.strip()
    if not re.search(r"arxiv|^\d{4}\.\d{4,5}|^[a-z\-]+/\d{7}", text, re.I):
        return None
    m = _ID.search(text)
    return m.group(1) if m else None


def fetch_metadata(arxiv_id: str) -> dict:
    r = httpx.get(
        "https://export.arxiv.org/api/query", params={"id_list": arxiv_id}, headers=UA, timeout=30, follow_redirects=True
    )
    r.raise_for_status()
    root = ET.fromstring(r.text)
    entry = root.find(f"{ATOM}entry")
    if entry is None or entry.find(f"{ATOM}title") is None:
        raise ValueError(f"arXiv {arxiv_id} not found")

    def text(tag: str) -> str:
        el = entry.find(f"{ATOM}{tag}")
        return " ".join((el.text or "").split()) if el is not None else ""

    published = text("published")
    return {
        "title": text("title"),
        "abstract": text("summary"),
        "authors": [" ".join((a.findtext(f"{ATOM}name") or "").split()) for a in entry.findall(f"{ATOM}author")],
        "year": int(published[:4]) if published[:4].isdigit() else None,
        "urls": {"arxiv": f"https://arxiv.org/abs/{arxiv_id}", "pdf": f"https://arxiv.org/pdf/{arxiv_id}"},
    }


def download_pdf(arxiv_id: str) -> tuple[bytes, str]:
    r = httpx.get(f"https://arxiv.org/pdf/{arxiv_id}", headers=UA, timeout=120, follow_redirects=True)
    r.raise_for_status()
    if not r.content.startswith(b"%PDF"):
        raise ValueError(f"arXiv {arxiv_id}: response is not a PDF")
    sha = sha256_bytes(r.content)
    (library_dir() / "pdf" / f"{sha}.pdf").write_bytes(r.content)
    return r.content, sha
