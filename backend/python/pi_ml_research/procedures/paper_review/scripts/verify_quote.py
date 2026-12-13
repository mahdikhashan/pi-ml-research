#!/usr/bin/env python3
"""Mark whether a finding's quote is in the paper's text.

stdin:  {"state": {"check": str, "verdict": str, "quote": str, "note": str, "paper_file": str}}
stdout: {"finding": {"check", "verdict", "quote", "note", "quote_verified": bool}}
"""
import json
import re
import sys
import unicodedata


def plain(text: str) -> str:
    """Letters and digits only, so line breaks, hyphenation, ligatures and quote marks do not matter."""
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", text)).casefold()


state = json.load(sys.stdin)["state"]
finding = {k: state[k] for k in ("check", "verdict", "quote", "note")}
if isinstance(finding["verdict"], dict):  # an answer carries its value
    finding["verdict"] = finding["verdict"].get("value")
with open(state["paper_file"], encoding="utf-8") as f:
    paper = plain(f.read())
quote = plain(str(finding["quote"] or ""))
finding["quote_verified"] = len(quote) >= 20 and quote in paper
json.dump({"finding": finding}, sys.stdout)
