"""The NeurIPS 2026 dataset (jalammar.github.io/neurips_2026) as packaged in
mahdikhashan/neurips-2026-mcp-server. Downloaded on request into the data directory; never
committed to this repo (the dataset has no licence yet). All its text was written by language
models from titles and abstracts."""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

import httpx

from ..paths import corpora_dir
from ..schema import Answer, Paper, Question
from .arxiv import UA

NAME = "neurips-2026"
RAW = "https://raw.githubusercontent.com/mahdikhashan/neurips-2026-mcp-server/main/data/"
FILES = ["papers.jsonl", "questions.jsonl", "answers.jsonl", "hierarchy.json"]


def corpus_dir() -> Path:
    d = corpora_dir() / NAME
    d.mkdir(parents=True, exist_ok=True)
    return d


def is_downloaded() -> bool:
    return all((corpus_dir() / f).exists() for f in FILES)


def download(progress=lambda msg: None) -> None:
    for f in FILES:
        target = corpus_dir() / f
        if target.exists():
            continue
        progress(f"downloading {f}")
        with httpx.stream("GET", RAW + f, headers=UA, timeout=300, follow_redirects=True) as r:
            r.raise_for_status()
            tmp = target.with_suffix(".part")
            with tmp.open("wb") as out:
                for chunk in r.iter_bytes():
                    out.write(chunk)
            tmp.rename(target)


def _jsonl(path: Path) -> list[dict]:
    with path.open(encoding="utf-8") as fh:
        return [json.loads(line) for line in fh if line.strip()]


@lru_cache(maxsize=1)
def papers() -> dict[str, Paper]:
    out: dict[str, Paper] = {}
    for r in _jsonl(corpus_dir() / "papers.jsonl"):
        urls = {k: r[k] for k in ("neurips_url", "alphaxiv_url") if r.get(k)}
        if r.get("openreview_id"):
            urls["openreview"] = f"https://openreview.net/forum?id={r['openreview_id']}"
        p = Paper(
            id=r["id"],
            title=r.get("title") or r["id"],
            authors=r.get("authors") or [],
            year=2026,
            venue="NeurIPS 2026",
            urls=urls,
            origin="corpus",
            corpus=NAME,
            paper_type=r.get("paper_type") or "new_method",
            keywords=r.get("keywords") or [],
            **{
                k: r.get(k)
                for k in (
                    "summary", "explain_to_a_5_year_old", "explain_to_a_technical_audience", "problem_statement",
                    "methodology", "results", "contributions", "limitations_assumptions", "practical_relevance",
                    "category", "category_id", "group", "group_id", "map_x", "map_y",
                )
            },
            question_ids=[f"nq{q}" for q in r.get("question_ids") or []],
        )
        if p.map_x is not None:
            p.maps["topic"] = [p.map_x, p.map_y]
        out[p.id] = p
    return out


@lru_cache(maxsize=1)
def questions() -> dict[str, Question]:
    out = {}
    for r in _jsonl(corpus_dir() / "questions.jsonl"):
        q = Question.model_validate({**r, "id": f"nq{r['id']}", "origin": "corpus",
                                     "paper_ids": r.get("paper_ids") or [], "approaches": r.get("approaches") or []})
        out[q.id] = q
    return out


@lru_cache(maxsize=1)
def answers() -> dict[str, Answer]:
    out = {}
    for r in _jsonl(corpus_dir() / "answers.jsonl"):
        a = r.get("answer") or {}
        try:
            ans = Answer.model_validate({"question_id": f"nq{r['question_id']}", "status": r.get("status") or "", "answer": a})
        except Exception:
            ans = Answer(question_id=f"nq{r['question_id']}", status=r.get("status") or "",
                         answer={"bottom_line": a.get("bottom_line", ""), "gaps": a.get("gaps") or []})
        out[ans.question_id] = ans
    return out


def corpus_question_id(raw_id: str) -> str:
    return f"nq{raw_id}"
