"""Scientific terminology layer: canonical terms, aliases, related terms and query expansion.

Aliases are the same concept under another name; they are safe to add to a query. Related terms are
*different* concepts that often go with it (InfoNCE is the loss of contrastive learning, "Self-Supervised
Learning" is the family it belongs to); they are only ever used as a low-weight extra query, never merged
into the canonical term, so a search for one method does not silently become a search for its neighbours.

The bundled dictionary is `terminology.json`; add or override terms in `<data>/retrieval/terminology.json`
(same shape: {"terms": [{"canonical_term", "aliases", "related_terms", "category"}]}).
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

from pydantic import BaseModel, Field

from .config import retrieval_dir

CATEGORIES = ("method", "architecture", "task", "dataset", "metric")


class Term(BaseModel):
    canonical_term: str
    aliases: list[str] = Field(default_factory=list)
    related_terms: list[str] = Field(default_factory=list)
    category: str = "method"


@dataclass
class Match:
    term: Term
    surface: str  # the text that matched (the canonical term or one of its aliases)


@dataclass
class Expansion:
    matched: list[Term] = field(default_factory=list)
    aliases: list[str] = field(default_factory=list)  # alias strings to add to the query (same concept)
    related: list[str] = field(default_factory=list)  # related, different concepts (weak extra query only)


def _load_file(p: Path) -> list[Term]:
    return [Term(**t) for t in json.loads(p.read_text(encoding="utf-8")).get("terms", [])]


class Dictionary:
    def __init__(self, terms: list[Term]):
        self.terms = {t.canonical_term.lower(): t for t in terms}  # later entries (user file) override
        forms: dict[str, tuple[str, Term]] = {}
        for t in self.terms.values():
            for s in [t.canonical_term, *t.aliases]:
                forms.setdefault(s.lower(), (s, t))
        self._forms = forms
        # longest first so "offline reinforcement learning" wins over "reinforcement learning"
        ordered = sorted(forms, key=len, reverse=True)
        # Short forms (GAN, RL, mAP, MoE) match case-sensitively: "map" or "rl" are ordinary text. Dataset
        # names are exempt because people type them in lower case ("coco", "cifar").
        self._exact = {k for k, (s, t) in forms.items() if len(s) <= 4 and t.category != "dataset"}
        parts = [(r"(?-i:%s)" % re.escape(forms[k][0]) if k in self._exact else re.escape(k)) for k in ordered]
        self._rx = re.compile(r"(?<!\w)(" + "|".join(parts) + r")(?!\w)", re.IGNORECASE) if parts else None

    def find(self, text: str) -> list[Match]:
        """Terms mentioned in `text`; overlapping matches resolve to the longest (as `_rx` is longest-first)."""
        out, seen = [], set()
        if not self._rx:
            return out
        for m in self._rx.finditer(text or ""):
            key = m.group(1).lower()
            surface, term = self._forms[key]
            if term.canonical_term in seen:
                continue
            seen.add(term.canonical_term)
            out.append(Match(term, m.group(1)))
        return out

    def expand(self, text: str, max_aliases: int = 6) -> Expansion:
        ex = Expansion()
        for m in self.find(text):
            ex.matched.append(m.term)
            lowered = (text or "").lower()
            for a in [m.term.canonical_term, *m.term.aliases][:max_aliases + 1]:
                if a.lower() not in lowered and a not in ex.aliases:
                    ex.aliases.append(a)
            ex.related += [r for r in m.term.related_terms if r not in ex.related]
        ex.related = [r for r in ex.related if r.lower() not in (text or "").lower()]
        return ex


@lru_cache(maxsize=1)
def _default() -> Dictionary:
    terms = _load_file(Path(__file__).with_name("terminology.json"))
    user = retrieval_dir() / "terminology.json"
    if user.exists():
        terms += _load_file(user)
    return Dictionary(terms)


def dictionary() -> Dictionary:
    return _default()


def reload() -> None:
    _default.cache_clear()
