"""HTTP with a clear user agent, a few retries, and an honest answer to bot challenges (they are not bypassed)."""
from __future__ import annotations

import time

import httpx

UA = "openpapers-mcp/0.1 (+https://github.com/mahdikhashan/pi-ml-research)"
TIMEOUT = 60.0
_CHALLENGE = ("not a bot", "challengerequired", "challenge verification", "cf-chl", "just a moment", "access denied",
              "enable javascript and cookies")


class SourceError(RuntimeError):
    """A readable problem with a source (not found, unreachable, no data)."""


class Blocked(SourceError):
    """The source answered with a bot challenge. This package does not try to get around it."""


def get(url: str, *, params: dict | None = None, headers: dict | None = None, client: httpx.Client | None = None) -> httpx.Response:
    last: Exception | None = None
    for attempt in range(3):
        try:
            r = (client or httpx).get(url, params=params, headers={"User-Agent": UA, **(headers or {})}, timeout=TIMEOUT,
                                      follow_redirects=True)
        except httpx.HTTPError as e:
            last = e
            time.sleep(1.5 * (attempt + 1))
            continue
        head = r.text[:600].lower() if r.status_code in (202, 403, 429, 503) or r.headers.get("content-type", "").startswith("text/html") else ""
        if r.status_code in (202, 403, 429, 503) and any(s in head for s in _CHALLENGE):
            raise Blocked(f"{httpx.URL(url).host} answered with a bot challenge, which this server does not bypass. "
                          "Use local OpenPapers data (OPENPAPERS_DATA) for this venue.")
        if r.status_code in (429, 500, 502, 503, 504) and attempt < 2:
            time.sleep(2.0 * (attempt + 1))
            continue
        return r
    raise SourceError(f"Could not reach {httpx.URL(url).host}: {last}")
