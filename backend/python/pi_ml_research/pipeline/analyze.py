"""Analyse a research (LangGraph): the NeurIPS 2026 explorer method, scaled to one workspace.

    questions -> name -> maps -> answer -> verify -> opportunities

- questions: cluster problem-statement embeddings (agglomerative, cosine, distance threshold);
  a cluster with >= min_papers papers is a shared research question. With the NeurIPS corpus
  loaded, extracted papers are also matched to its existing questions.
- maps: UMAP (PCA for small sets) per map (topic / problem / method), K-means groups named by
  the namer (corpus researches keep the corpus categories).
- answer + verify: the synthesizer drafts convergence / contested / isolated / gaps; the
  verifier, a different model, checks every claim against the cited records. A planted control
  claim checks that the verifier is paying attention.
- opportunities: the strategist turns gaps, conflicts, coverage holes and shared limitations
  into ranked opportunities.
"""
from __future__ import annotations

import json
import math
import random
from concurrent.futures import ThreadPoolExecutor
from typing import Callable, TypedDict

import numpy as np
from langgraph.graph import END, START, StateGraph
from pydantic import BaseModel, Field

from .. import library
from ..embed import embed
from ..llm.base import LLMBackend
from ..llm.pi import default_backend
from ..research import MAPS, Workspace, now
from ..schema import Answer, AnswerBody, Convergence, Opportunity, OpportunityList, Paper, Qualify, Question, Verification
from ..settings import load_settings
from ..sources import neurips_corpus

Progress = Callable[[str, dict | None], None]


class AnalyzeState(TypedDict, total=False):
    clusters: list[list[str]]
    corpus_matches: dict
    questions: list[dict]
    answers: dict
    notes: list[str]


class NamedQuestion(BaseModel):
    question: str
    label: str
    approaches: list[str] = Field(default_factory=list)


class CategoryName(BaseModel):
    name: str
    description: str


def _ctx(config) -> tuple[Workspace, LLMBackend, Progress]:
    c = config["configurable"]
    return c["workspace"], c.get("backend") or default_backend(), c.get("progress") or (lambda s, d=None: None)


def _extracted(ws: Workspace) -> list[Paper]:
    out = []
    for pid in ws.visible_papers():
        if library.has_paper(pid):
            p = ws.record(pid)
            if p:
                out.append(p)
    return out


def _vec(ws: Workspace, field: str, pid: str) -> np.ndarray | None:
    v = ws.index.get_vector(field, pid)
    return np.asarray(v, dtype=np.float32) if v else None


def _compact(p: Paper) -> dict:
    return {
        "id": p.id, "title": p.title, "year": p.year, "type": p.paper_type, "summary": p.summary,
        "problem": p.problem_statement, "methodology": p.methodology, "results": p.results,
        "contributions": p.contributions, "limitations": [n.text for n in p.limitations],
        "future_work": [n.text for n in p.future_work],
        "methods": [f"{m.key} ({m.role})" for m in p.methods], "datasets": [f"{d.key} ({d.role})" for d in p.datasets],
        "metrics": [f"{r.method_key} on {r.dataset_key}: {r.metric} {r.value}" for r in p.metrics[:12]],
        "evidence": [e.quote for m in p.methods for e in m.evidence][:10],
    }


def _pmap(fn, items, workers: int = 4):
    import contextvars

    ctx = contextvars.copy_context()  # the workers share the job's cancel switch (cancellation.py)
    with ThreadPoolExecutor(max_workers=workers) as ex:
        return list(ex.map(lambda item: ctx.copy().run(fn, item), items))


# ---- nodes ---------------------------------------------------------------------------------------


def questions(state: AnalyzeState, config) -> AnalyzeState:
    ws, _, progress = _ctx(config)
    s = load_settings()
    papers = _extracted(ws)
    progress("questions", {"papers": len(papers)})
    notes: list[str] = []
    pids = [p.id for p in papers if _vec(ws, "problem", p.id) is not None]
    matches: dict[str, list[str]] = {}
    if ws.meta.data_source == neurips_corpus.NAME and neurips_corpus.is_downloaded() and pids:
        qs = list(neurips_corpus.questions().values())
        qv = embed([q.question for q in qs])
        qv /= np.linalg.norm(qv, axis=1, keepdims=True) + 1e-9
        for pid in pids:
            v = _vec(ws, "problem", pid)
            sims = qv @ (v / (np.linalg.norm(v) + 1e-9))
            j = int(np.argmax(sims))
            if sims[j] >= 1 - s.question_distance_threshold:
                matches.setdefault(qs[j].id, []).append(pid)
        notes.append(f"{sum(map(len, matches.values()))} papers matched to NeurIPS 2026 questions")
    clusters: list[list[str]] = []
    if len(pids) >= max(2, s.min_papers_per_question):
        from sklearn.cluster import AgglomerativeClustering

        X = np.stack([_vec(ws, "problem", pid) for pid in pids])
        labels = AgglomerativeClustering(n_clusters=None, metric="cosine", linkage="average",
                                         distance_threshold=s.question_distance_threshold).fit_predict(X)
        groups: dict[int, list[str]] = {}
        for pid, lab in zip(pids, labels):
            groups.setdefault(int(lab), []).append(pid)
        clusters = sorted([g for g in groups.values() if len(g) >= s.min_papers_per_question], key=len, reverse=True)
    notes.append(f"{len(clusters)} shared questions among {len(pids)} papers")
    return {"clusters": clusters, "corpus_matches": matches, "notes": notes}


def name(state: AnalyzeState, config) -> AnalyzeState:
    ws, backend, progress = _ctx(config)
    s = load_settings()
    progress("name", {"clusters": len(state["clusters"])})

    def one(arg):
        i, cluster = arg
        recs = [ws.record(pid) for pid in cluster]
        content = "Papers in this cluster:\n\n" + json.dumps(
            [{"id": p.id, "title": p.title, "problem": p.problem_statement, "summary": p.summary} for p in recs if p], indent=1)
        data, _ = backend.complete_json("namer", content, NamedQuestion, s.models.ref("namer"))
        nq = NamedQuestion.model_validate(data)
        return Question(id=f"aq{i + 1}", question=nq.question, label=nq.label, approaches=nq.approaches,
                        paper_ids=cluster, n_papers=len(cluster), rank=i + 1, origin="analysis")

    qs = _pmap(one, list(enumerate(state["clusters"])))
    return {"questions": [q.model_dump() for q in qs]}


def maps(state: AnalyzeState, config) -> AnalyzeState:
    ws, backend, progress = _ctx(config)
    progress("maps", None)
    corpus = ws.meta.data_source == neurips_corpus.NAME
    vis = [pid for pid in ws.visible_papers()]
    positions: dict[str, dict[str, list[float]]] = {}
    for mname, field in MAPS.items():
        if corpus and mname == "topic":
            continue  # keep the corpus' own topic map; new papers were placed by neighbours
        ids = [pid for pid in vis if ws.index.get_vector(field, pid)]
        if not ids:
            continue
        X = np.stack([np.asarray(ws.index.get_vector(field, pid), np.float32) for pid in ids])
        Y = _layout(X)
        for pid, (x, y) in zip(ids, Y.tolist()):
            positions.setdefault(pid, {})[mname] = [float(x), float(y)]
    categories: dict[str, dict] = {}
    if not corpus:
        ids = [pid for pid in vis if ws.index.get_vector("paper", pid)]
        if len(ids) >= 3:
            from sklearn.cluster import KMeans

            X = np.stack([np.asarray(ws.index.get_vector("paper", pid), np.float32) for pid in ids])
            k = max(2, min(12, round(math.sqrt(len(ids) / 2))))
            labels = KMeans(n_clusters=k, n_init=10, random_state=0).fit_predict(X)
            groups: dict[int, list[str]] = {}
            for pid, lab in zip(ids, labels):
                groups.setdefault(int(lab), []).append(pid)
            s = load_settings()

            def one(item):
                lab, members = item
                recs = [ws.record(p) for p in members[:12]]
                content = ("Name this group of papers as a research category (2-5 words) and describe it in one sentence.\n\n"
                           + "\n".join(f"- {r.title}: {r.summary}" for r in recs if r))
                data, _ = backend.complete_json("namer", content, CategoryName, s.models.ref("namer"))
                return lab, CategoryName.model_validate(data)

            for lab, cn in _pmap(one, list(groups.items())):
                for pid in groups[lab]:
                    categories[pid] = {"category": cn.name, "category_id": lab, "group": cn.description}
    ws.set_maps(positions, categories)
    return {}


def _layout(X: np.ndarray) -> np.ndarray:
    n = len(X)
    if n == 1:
        return np.zeros((1, 2))
    if n < 15:
        from sklearn.decomposition import PCA

        Y = PCA(n_components=2, random_state=0).fit_transform(X) if n >= 3 else np.array([[-1.0, 0.0], [1.0, 0.0]])
    else:
        import umap

        Y = umap.UMAP(n_neighbors=min(15, n - 1), min_dist=0.1, metric="cosine", random_state=42).fit_transform(X)
    Y = Y - Y.mean(0)
    scale = np.abs(Y).max() or 1.0
    return Y / scale * 10.0


def answer(state: AnalyzeState, config) -> AnalyzeState:
    ws, backend, progress = _ctx(config)
    s = load_settings()
    qs = [Question.model_validate(q) for q in state["questions"]]
    progress("answer", {"questions": len(qs)})

    def one(q: Question):
        recs = [_compact(ws.record(pid)) for pid in q.paper_ids if ws.record(pid)]
        content = (f"Research question ({q.id}): {q.question}\nApproaches: {', '.join(q.approaches)}\n\n"
                   f"Paper records:\n{json.dumps(recs, indent=1)}")
        data, cm = backend.complete_json("synthesizer", content, AnswerBody, s.models.ref("synthesizer"))
        body = AnswerBody.model_validate(data)
        body.verification = {"drafted_by": cm.model}  # the model that ran (Auto picks one per call)
        for c in body.convergence:
            c.n_supporting = len(c.supports)
        return q.id, body

    drafts = dict(_pmap(one, qs))
    return {"answers": {k: v.model_dump() for k, v in drafts.items()}}


CONTROL = "CONTROL"


def verify(state: AnalyzeState, config) -> AnalyzeState:
    ws, backend, progress = _ctx(config)
    s = load_settings()
    qs = {q["id"]: Question.model_validate(q) for q in state["questions"]}
    progress("verify", {"answers": len(state["answers"])})

    def one(item):
        qid, raw = item
        body = AnswerBody.model_validate(raw)
        drafted_by = body.verification.get("drafted_by") or s.models.ref("synthesizer").label
        q = qs[qid]
        rng = random.Random(qid)
        target = rng.choice(q.paper_ids)
        canary = Convergence(claim=f"{CONTROL}: the method was evaluated on a proprietary 10-billion-image dataset.",
                             supports=[{"paper": target, "evidence": "evaluated on a proprietary 10-billion-image dataset"}])
        draft = body.model_copy(deep=True)
        draft.convergence.insert(rng.randint(0, len(draft.convergence)), canary)
        draft_json = json.loads(draft.model_dump_json(exclude={"verification"}))
        for c in draft_json["convergence"]:
            c["claim"] = c["claim"].replace(f"{CONTROL}: ", "")
        recs = [_compact(ws.record(pid)) for pid in q.paper_ids if ws.record(pid)]
        content = (f"Question: {q.question}\n\nDraft answer (locations: conv.<i>.s.<j> = convergence i, support j; "
                   f"gap.<k>; contested.<i>; isolated.<i>):\n{json.dumps(draft_json, indent=1)}\n\n"
                   f"Paper records:\n{json.dumps(recs, indent=1)}")
        try:
            data, cm = backend.complete_json("verifier", content, Verification, s.models.ref("verifier"))
            v = Verification.model_validate(data)
        except Exception as e:
            body.verification = {"error": str(e)[:300]}
            return qid, Answer(question_id=qid, status="unverified", answer=body)
        ci = next(i for i, c in enumerate(draft.convergence) if c.claim.startswith(CONTROL))
        caught = any(it.loc.startswith(f"conv.{ci}") and it.verdict in ("rejected", "disputed") for it in v.items)
        counts: dict[str, int] = {}
        log = []
        for it in v.items:
            if it.loc.startswith(f"conv.{ci}."):
                continue
            if it.verdict != "supported":
                counts[it.verdict] = counts.get(it.verdict, 0) + 1
                log.append(it.model_dump())
            # demote unsupported supports to qualifies
            parts = it.loc.split(".")
            if parts[0] == "conv" and len(parts) >= 4 and it.verdict in ("disputed", "rejected", "partial"):
                i, j = int(parts[1]), int(parts[3])
                i_orig = i - (1 if i > ci else 0)
                if 0 <= i_orig < len(body.convergence) and 0 <= j < len(body.convergence[i_orig].supports):
                    sup = body.convergence[i_orig].supports[j]
                    flag = "partial" if it.verdict == "partial" else "disputed"
                    body.convergence[i_orig].qualifies.append(Qualify(paper=sup.paper, note=it.reason, flag=flag))
        for c in body.convergence:
            demoted = {qq.paper for qq in c.qualifies}
            c.supports = [sp for sp in c.supports if sp.paper not in demoted]
            c.n_supporting = len(c.supports)
        body.convergence = [c for c in body.convergence if c.supports or c.qualifies]
        status = v.status if caught else "partially_verified" if v.status == "verified" else v.status
        body.verification = {"counts": counts, "log": log, "bottom_line_ok": v.bottom_line_ok,
                             "judges": {"a": {"model": cm.model, "canaries": {"planted": 1, "caught": int(caught)}}},
                             "drafted_by": drafted_by, "checked_at": now()}
        return qid, Answer(question_id=qid, status=status, answer=body)

    results = dict(_pmap(one, list(state["answers"].items())))
    questions_out = []
    for qid, q in qs.items():
        a = results.get(qid)
        if a:
            q.answered, q.status, q.bottom_line = True, a.status, a.answer.bottom_line
        questions_out.append(q)
    # corpus matches: attach extracted papers to the corpus questions they match
    for cqid, pids in (state.get("corpus_matches") or {}).items():
        cq = neurips_corpus.questions().get(cqid)
        if cq:
            for pid in pids:
                ws.overlay.setdefault(pid, {}).setdefault("question_ids", []).append(cqid)
            cq.paper_ids = sorted(set(cq.paper_ids) | set(pids))
    ws.set_questions(questions_out, results, {"at": now(), "notes": state.get("notes", [])})
    return {"answers": {k: v.model_dump() for k, v in results.items()}}


def opportunities(state: AnalyzeState, config) -> AnalyzeState:
    ws, backend, progress = _ctx(config)
    s = load_settings()
    progress("opportunities", None)
    cov = json.loads(ws.index.coverage("method", "dataset", None))
    rows = {r["id"]: r for r in cov["rows"]}
    cols = {c["id"]: c for c in cov["cols"]}
    filled = {(c["row"], c["col"]) for c in cov["cells"]}
    holes = [{"method": r, "dataset": c, "method_uses": rows[r]["total"], "dataset_uses": cols[c]["total"]}
             for r in list(rows)[:25] for c in list(cols)[:25]
             if (r, c) not in filled and rows[r]["total"] >= 2 and cols[c]["total"] >= 2]
    holes.sort(key=lambda h: -(h["method_uses"] * h["dataset_uses"]))
    papers = _extracted(ws)
    shared = [{"paper": p.id, "limitations": [n.text for n in p.limitations], "future_work": [n.text for n in p.future_work]}
              for p in papers]
    answers = {qid: {"question": ws.all_questions()[qid].question if qid in ws.all_questions() else "",
                     "gaps": a["answer"]["gaps"], "contested": a["answer"]["contested"]}
               for qid, a in (state.get("answers") or {}).items()}
    if not papers:
        return {}
    content = json.dumps({"research": ws.meta.name, "n_papers": len(papers), "answers": answers,
                          "coverage_holes": holes[:20], "limitations_and_future_work": shared[:60],
                          "papers": [{"id": p.id, "title": p.title} for p in papers]}, indent=1)
    data, _ = backend.complete_json("strategist", content, OpportunityList, s.models.ref("strategist"))
    ops = []
    for o in OpportunityList.model_validate(data).opportunities:
        o.from_ = {**o.from_, "saved_by": "analysis"}
        ops.append(o)
    ws.replace_opportunities(ops)
    return {}


def build_graph():
    g = StateGraph(AnalyzeState)
    for n, fn in (("questions", questions), ("name", name), ("maps", maps), ("answer", answer),
                  ("verify", verify), ("opportunities", opportunities)):
        g.add_node(n, fn)
    g.add_edge(START, "questions")
    g.add_edge("questions", "name")
    g.add_edge("name", "maps")
    g.add_edge("maps", "answer")
    g.add_edge("answer", "verify")
    g.add_edge("verify", "opportunities")
    g.add_edge("opportunities", END)
    return g.compile()


def analyze(ws: Workspace, progress: Progress | None = None, backend: LLMBackend | None = None) -> None:
    build_graph().invoke({}, config={"configurable": {"workspace": ws, "progress": progress, "backend": backend}})
