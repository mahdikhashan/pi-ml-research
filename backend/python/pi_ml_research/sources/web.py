"""A paper given as a link that is not on arXiv: download the PDF, or find it from the paper's web page."""
from __future__ import annotations

import ipaddress
import re
import socket
from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse

import httpx

from .arxiv import UA

MAX_BYTES = 100 * 1024 * 1024
MAX_REDIRECTS = 8


def _check_public(url: str) -> None:
    """Links come from people, pages and the chat agent: only public web addresses are fetched, so none can be
    used to reach something on this machine or its network."""
    u = urlparse(url)
    if u.scheme not in ("http", "https") or not u.hostname:
        raise ValueError(f"{url} is not a web link")
    try:
        found = socket.getaddrinfo(u.hostname, u.port or 443, proto=socket.IPPROTO_TCP)
    except (socket.gaierror, ValueError):
        raise ValueError(f"Could not find the server {u.hostname}") from None
    if any(not ipaddress.ip_address(a[4][0].split("%")[0]).is_global for a in found):
        raise ValueError(f"{u.hostname} is not a public address")


def _get(url: str) -> tuple[bytes, str]:
    """(content, final address), checking every redirect and the size."""
    with httpx.Client(headers=UA, timeout=120) as client:
        for _ in range(MAX_REDIRECTS):
            _check_public(url)
            with client.stream("GET", url) as r:
                if r.is_redirect:
                    url = urljoin(url, r.headers.get("location", ""))
                    continue
                if r.is_error:
                    raise ValueError(f"{url} answered with status {r.status_code}")
                data = bytearray()
                for chunk in r.iter_bytes():
                    data += chunk
                    if len(data) > MAX_BYTES:
                        raise ValueError(f"{url} is larger than {MAX_BYTES // (1024 * 1024)} MB")
                return bytes(data), url
    raise ValueError(f"{url}: too many redirects")


class _PdfMeta(HTMLParser):
    """The `citation_pdf_url` tag publishers put on a paper's page (PMLR, ACL Anthology, OpenReview, …)."""

    pdf: str | None = None

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "meta" and (a.get("name") or "").lower() == "citation_pdf_url" and not self.pdf:
            self.pdf = a.get("content")


def fetch_pdf(url: str) -> tuple[bytes, str]:
    """(PDF bytes, the address they came from) for a link to a PDF or to a paper's page."""
    data, final = _get(url)
    if not data.startswith(b"%PDF"):
        page = _PdfMeta()
        if re.search(rb"<(!doctype|html|head)", data[:2000], re.I):
            page.feed(data.decode("utf-8", "replace"))
        if not page.pdf:
            raise ValueError(f"{url} is not a PDF and does not say where one is. Link to the PDF itself.")
        data, final = _get(urljoin(final, page.pdf))
        if not data.startswith(b"%PDF"):
            raise ValueError(f"the PDF link on {url} did not give a PDF")
    return data, final
