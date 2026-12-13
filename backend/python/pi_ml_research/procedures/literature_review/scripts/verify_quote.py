#!/usr/bin/env python3
"""Mark whether a finding's quote is in that paper's text.

stdin:  {"state": {"paper_id": str, "approach": str, "result": str, "limitation": str, "quote": str, "papers_dir": str}}
stdout: {"finding": {"paper_id", "approach", "result", "limitation", "quote", "quote_verified": bool}}
"""
import json
import re
import sys
import unicodedata
from pathlib import Path


def plain(text: str) -> str:
    """Letters and digits only, so line breaks, hyphenation, ligatures and quote marks do not matter."""
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", text)).casefold()


state = json.load(sys.stdin)["state"]
finding = {k: state[k] for k in ("paper_id", "approach", "result", "limitation", "quote")}
# the same file name as review.py's `_file_name`
file = Path(state["papers_dir"]) / (re.sub(r"[^\w.-]+", "_", str(finding["paper_id"])) + ".txt")
paper = plain(file.read_text(encoding="utf-8")) if file.exists() else ""
quote = plain(str(finding["quote"] or ""))
finding["quote_verified"] = len(quote) >= 20 and quote in paper
json.dump({"finding": finding}, sys.stdout)
