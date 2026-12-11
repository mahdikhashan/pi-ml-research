"""ICLR and COLM: the OpenReview API (v2) with the user's own login. OpenReview answers anonymous scripts with a bot
challenge, so this needs OPENREVIEW_USERNAME and OPENREVIEW_PASSWORD (the same variables OpenPapers uses). It sends them
only to api2.openreview.net, to log in."""
from __future__ import annotations

import os

import httpx

from ..http import SourceError, UA, get
from .common import paper

API = "https://api2.openreview.net"
_token: str | None = None


def _login() -> str:
    global _token
    if _token:
        return _token
    user, password = os.environ.get("OPENREVIEW_USERNAME"), os.environ.get("OPENREVIEW_PASSWORD")
    if not (user and password):
        raise SourceError("OpenReview needs your login: set OPENREVIEW_USERNAME and OPENREVIEW_PASSWORD in this server's "
                          "environment (Settings → MCP servers), or point OPENPAPERS_DATA at OpenPapers output.")
    try:
        r = httpx.post(f"{API}/login", json={"id": user, "password": password}, headers={"User-Agent": UA}, timeout=60)
    except httpx.HTTPError as e:
        raise SourceError(f"Could not reach OpenReview: {e}") from None
    token = r.json().get("token") if r.status_code == 200 else None
    if not token:
        raise SourceError(f"OpenReview did not accept the login (HTTP {r.status_code}).")
    _token = token
    return token


def _value(content: dict, key: str):
    v = content.get(key)
    return v.get("value") if isinstance(v, dict) else v


def load(venue, year: int) -> list[dict]:
    headers = {"Authorization": f"Bearer {_login()}"}
    venueid = venue.extra["venueid"].format(year=year)
    out, offset = [], 0
    while True:
        r = get(f"{API}/notes", params={"content.venueid": venueid, "limit": 1000, "offset": offset}, headers=headers)
        if r.status_code != 200:
            raise SourceError(f"OpenReview answered HTTP {r.status_code} for {venue.name} {year}.")
        notes = r.json().get("notes", [])
        for n in notes:
            c = n.get("content") or {}
            title = _value(c, "title")
            if not title:
                continue
            pdf = _value(c, "pdf")
            out.append(paper(venue, year, n["id"], title, _value(c, "authors") or [], abstract=_value(c, "abstract"),
                             url=f"https://openreview.net/forum?id={n['forum'] or n['id']}",
                             pdf_url=f"https://openreview.net{pdf}" if pdf and pdf.startswith("/") else pdf))
        if len(notes) < 1000:
            break
        offset += 1000
    if not out:
        raise SourceError(f"OpenReview has no accepted papers for {venue.name} {year} (venue id {venueid}).")
    return out
