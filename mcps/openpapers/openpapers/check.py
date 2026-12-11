"""`openpapers-check [venue ...]`: read the newest available year of each venue and report what came back.

One row per venue: the year, the number of papers, how many lack each required field, and a sample title. Venues that
need a login or local data say so. The exit code is 1 when a venue with an open source failed."""
from __future__ import annotations

import sys

from .engine import Engine
from .http import SourceError
from .venues import VENUES

REQUIRED = ("id", "title", "authors", "abstract", "venue", "year")


def main() -> None:
    keys = sys.argv[1:] or list(VENUES)
    failed = 0
    print(f"{'venue':8} {'year':5} {'papers':>6}  missing(abstract/authors/doi+url)  note")
    for key in keys:
        v = VENUES[key]
        e = Engine(v)
        try:
            year = e.latest()
            ps = e.papers(year)
            sample = ps[:3] if v.lazy else []
            e.fill_abstracts(sample)
            no_abs = sum(1 for p in (sample or ps) if not p["abstract"])
            miss_abs = f"{no_abs}/{len(sample or ps)}" + (" (first 3)" if sample else "")
            no_who = sum(1 for p in ps if not p["authors"])
            no_ref = sum(1 for p in ps if not (p["doi"] or p["url"]))
            bad = [f for f in REQUIRED if any(f not in p for p in ps)]
            print(f"{key:8} {year:<5} {len(ps):>6}  {miss_abs} / {no_who} / {no_ref}  {ps[0]['title'][:48]!r}" + (f"  MISSING KEYS {bad}" if bad else ""))
        except SourceError as err:
            expected = v.login or v.source == "local"
            failed += 0 if expected else 1
            print(f"{key:8} {'-':5} {'-':>6}  {'needs login/local data' if expected else 'FAILED'}: {err}")
    sys.exit(1 if failed else 0)
