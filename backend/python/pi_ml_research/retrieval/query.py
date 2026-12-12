"""Query understanding: a natural-language request becomes a structured search plan.

The plan separates what the paper must be about (semantic queries, each aimed at one scientific dimension),
exact constraints (year range, venue; applied as hard filters), and optional preferences (lower-weight extra
queries). `analyze` is rule-based and deterministic; it needs no model call. The chat agent can also build a
`SearchPlan` itself (the tools take the same fields), which is the "LLM query analyzer" route.
"""
from __future__ import annotations

import re
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from .terminology import dictionary

FieldName = Literal["abstract", "problem", "method", "experimental", "contribution"]
VENUES = ("neurips", "icml", "iclr", "cvpr", "aaai", "colt", "acl", "emnlp", "naacl", "iccv", "eccv", "ijcai", "kdd", "sigir")
VENUE_ALIASES = {"nips": "neurips"}
FIELD_WEIGHT: dict[str, float] = {"abstract": 1.0, "problem": 1.0, "method": 1.0, "experimental": 0.7, "contribution": 0.7}
CATEGORY_FIELD = {"method": "method", "architecture": "method", "task": "problem", "dataset": "experimental", "metric": "experimental"}


class SemanticQuery(BaseModel):
    field: FieldName
    query: str
    weight: float = 1.0


class YearRange(BaseModel):
    gte: int | None = None
    lte: int | None = None


class Filters(BaseModel):
    year: YearRange | None = None
    venue: list[str] = Field(default_factory=list)
    # exact-match filters on enriched fields (canonical names); only papers with that enrichment can match
    methods: list[str] = Field(default_factory=list)
    datasets: list[str] = Field(default_factory=list)
    architectures: list[str] = Field(default_factory=list)


class SearchPlan(BaseModel):
    intent: str = "research_question_search"
    query: str = ""  # the request as the user wrote it; also what the reranker reads
    semantic_queries: list[SemanticQuery] = Field(default_factory=list)  # must-match dimensions
    preferences: list[SemanticQuery] = Field(default_factory=list)  # nice to have; lower weight
    filters: Filters = Field(default_factory=Filters)
    lexical_query: str = ""  # BM25 text: the query plus alias spellings of the terms it mentions
    matched_terms: list[str] = Field(default_factory=list)  # canonical terms found in the query
    notes: list[str] = Field(default_factory=list)  # what the analyzer did, for the agent and the user to read


_LEAD = re.compile(r"^\s*(?:please\s+)?(?:can you\s+)?(?:find|show|list|search(?: for)?|look(?: for| up)|get|give me|retrieve|any|which)\s+(?:me\s+)?", re.I)
_NOUNS = re.compile(r"^(?:(?:the|some|all|recent|new|latest|relevant|related|important|key|foundational|seminal|existing|prior)\s+)*(?:papers?|methods?|work|works|research|studies|approaches|articles|literature|techniques|models?)\b\s*(?:that|which|about|on|related to|regarding)?\s*", re.I)
_PREF = re.compile(r"\b(?:preferably|ideally|optionally|if possible|bonus if|especially if)\b[:,]?\s*", re.I)
_YEAR = [
    (re.compile(r"\b(?:between|from)\s+(20\d\d|19\d\d)\s+(?:and|to|-)\s+(20\d\d|19\d\d)\b", re.I), lambda m: (int(m[1]), int(m[2]))),
    (re.compile(r"\b(20\d\d|19\d\d)\s*[-–]\s*(20\d\d|19\d\d)\b"), lambda m: (int(m[1]), int(m[2]))),
    (re.compile(r"\b(?:since|from|after|post)\s+(20\d\d|19\d\d)\b", re.I), lambda m: (int(m[1]) + (1 if m[0].lower().startswith("after") else 0), None)),
    (re.compile(r"\b(?:before|until|up to|prior to)\s+(20\d\d|19\d\d)\b", re.I), lambda m: (None, int(m[1]) - (1 if m[0].lower().startswith(("before", "prior")) else 0))),
    (re.compile(r"\b(?:in|from|of)\s+(20\d\d|19\d\d)\b", re.I), lambda m: (int(m[1]), int(m[1]))),
]
_RECENT = re.compile(r"\b(?:recent(?:ly)?|latest|newest|state[- ]of[- ]the[- ]art|emerging)\b", re.I)
_CUE_STOP = r"(?=\s+(?:for|to|in|on|against|addressing|tackling|with|using|via|based on|evaluated|evaluating|benchmarked|tested|trained|that|which|propos\w+|introduc\w+)\b|[,;.]|$)"
_METHOD = re.compile(r"\b(?:using|based on|via|leveraging|employing|applying|that (?:use|apply|employ)s?|which (?:use|apply|employ)s?|with)\s+(.+?)" + _CUE_STOP, re.I)
_PROBLEM = re.compile(r"\b(?:for|addressing|to address|tackling|solving|towards?|on the problem of|to improve|improving|to solve|in the context of)\s+(.+?)(?=\s+(?:evaluated|evaluating|benchmarked|tested|trained|propos\w+|using|with|based on|via)\b|[,;.]|$)", re.I)
_EXPER = re.compile(r"\b(?:evaluat\w+|benchmark\w*|test\w*|trained?|results?)\s+(?:models?\s+)?(?:on|with|using|against)\s+(.+?)(?=[;.]|$)", re.I)
_CONTRIB = re.compile(r"\b(?:propos\w+|introduc\w+|present\w+|novel|new)\s+(?:new\s+|novel\s+)?(?:approaches?|methods?|techniques?|frameworks?|algorithms?|models?|benchmarks?|datasets?)?\s*(?:to|for|that)?\s*(.+?)(?=[;.]|$)", re.I)


def _strip_lead(text: str) -> str:
    t = _LEAD.sub("", text, count=1)
    t = _NOUNS.sub("", t, count=1) if t != text else t
    return t.strip(" ,.;:") or text.strip()


def _years(text: str, now: int) -> tuple[YearRange | None, str, list[str]]:
    notes, yr = [], None
    for rx, fn in _YEAR:
        m = rx.search(text)
        if m:
            lo, hi = fn(m)
            yr = YearRange(gte=lo, lte=hi)
            text = text.replace(m.group(0), " ")
            notes.append(f"year filter from '{m.group(0).strip()}'")
            break
    if yr is None and _RECENT.search(text):
        yr = YearRange(gte=now - 3)
        notes.append(f"'recent' read as year >= {now - 3}")
    return yr, re.sub(r"\s+", " ", text).strip(), notes


def _venues(text: str) -> tuple[list[str], str]:
    found: list[str] = []

    def take(m: re.Match) -> str:
        v = VENUE_ALIASES.get(m.group(1).lower(), m.group(1).lower())
        if v not in found:
            found.append(v)
        return " "

    text = re.sub(r"\b(?:(?:at|in|from|published at|accepted at)\s+)?(" + "|".join(VENUES + tuple(VENUE_ALIASES)) + r")\b", take, text, flags=re.I)
    return found, re.sub(r"\s+", " ", text).strip()


def _clean(s: str) -> str:
    return re.sub(r"\s+", " ", s).strip(" ,.;:")


def analyze(query: str, *, now_year: int | None = None, expand_related: bool = False) -> SearchPlan:
    now = now_year or datetime.now().year
    plan = SearchPlan(query=query.strip())
    text = query.strip()
    if not text:
        return plan
    d = dictionary()
    main, pref = text, ""
    m = _PREF.search(text)
    if m:
        main, pref = text[: m.start()], text[m.end():]
    yr, main, notes = _years(main, now)
    venues, main = _venues(main)
    plan.filters = Filters(year=yr, venue=venues)
    plan.notes += notes + ([f"venue filter {venues}"] if venues else [])
    body = _strip_lead(main)

    fields: dict[str, str] = {}
    for fld, rx in (("method", _METHOD), ("problem", _PROBLEM), ("experimental", _EXPER), ("contribution", _CONTRIB)):
        mm = rx.search(body)
        if mm and len(_clean(mm.group(1))) > 2:
            fields[fld] = _clean(mm.group(1))
    # dictionary terms the clause rules missed still route to their dimension
    for mt in d.find(body):
        f = CATEGORY_FIELD.get(mt.term.category)
        if f and mt.term.canonical_term.lower() not in fields.get(f, "").lower() and mt.surface.lower() not in fields.get(f, "").lower():
            fields[f] = (fields.get(f, "") + " " + mt.term.canonical_term).strip() if f in fields else mt.term.canonical_term
    plan.matched_terms = [t.canonical_term for t in d.expand(query).matched]
    # general query first: the whole request against the abstract vector keeps recall when the routing is wrong
    general = re.sub(r"^(?:using|for|addressing|evaluating|proposing|about|on)\s+", "", body or query.strip(), flags=re.I)
    plan.semantic_queries.append(SemanticQuery(field="abstract", query=general, weight=1.0))
    for fld, q in fields.items():
        # a typed alias ("DDPM") also gets its canonical name so the dense vector sees the standard wording
        ex = d.expand(q)
        extra = [t.canonical_term for t in ex.matched if t.canonical_term.lower() not in q.lower()]
        plan.semantic_queries.append(SemanticQuery(field=fld, query=(q + (" (" + ", ".join(extra) + ")" if extra else "")), weight=FIELD_WEIGHT[fld]))
    if pref.strip():
        pp = analyze(pref, now_year=now)
        for sq in pp.semantic_queries:
            plan.preferences.append(SemanticQuery(field=sq.field, query=sq.query, weight=0.4 * sq.weight))
        plan.notes.append("text after 'preferably' is a preference, not a requirement")
    if expand_related:
        for t in d.expand(query).matched:
            rel = [r for r in t.related_terms][:4]
            if rel:
                plan.preferences.append(SemanticQuery(field=CATEGORY_FIELD.get(t.category, "abstract"), query=", ".join(rel), weight=0.15))
        plan.notes.append("related terms added as weak queries (they are different concepts, not synonyms)")
    ex = d.expand(query)
    plan.lexical_query = " ".join([body or query.strip(), *ex.aliases[:8]])
    has = set(fields)
    plan.intent = ("method_research_search" if {"method", "problem"} <= has else "method_search" if "method" in has else
                   "problem_search" if "problem" in has else "dataset_search" if "experimental" in has else
                   "contribution_search" if "contribution" in has else "research_question_search")
    return plan


def plan_for(field: FieldName, query: str, **kw) -> SearchPlan:
    """A plan that targets one dimension (the method/problem/dataset/… tools): the analyzer's constraints
    (years, venues, aliases) still apply, but the whole remaining text goes to `field`."""
    base = analyze(query, **kw)
    text = base.semantic_queries[0].query if base.semantic_queries else query
    sq = [SemanticQuery(field=field, query=text, weight=FIELD_WEIGHT[field])]
    if field != "abstract":
        sq.append(SemanticQuery(field="abstract", query=text, weight=0.5))  # backstop for papers without enrichment
    base.semantic_queries = sq
    base.intent = {"method": "method_search", "problem": "problem_search", "experimental": "dataset_search",
                   "contribution": "contribution_search", "abstract": "research_question_search"}[field]
    return base
