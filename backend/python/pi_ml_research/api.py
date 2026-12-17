"""HTTP + WebSocket API for the UI and the MCP server. Bound to 127.0.0.1 only."""
from __future__ import annotations

import asyncio
import json
import os
import re
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, File, Response, Header, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from . import api_keys, citations, code_files, github_sync, highlights, library, prompting, review, tables, trajectory, user_env, pdf_ai
from .chat import list_chats, load_chat, new_chat_id, runner, save_attachment
from .jobs import jobs
from .retrieval import server as qdrant_server
from .live import bus
from .paths import data_dir, library_dir
from .research import LINEAGE_KINDS, get_workspace, list_researches
from .schema import AnnotationTarget, Opportunity
from .settings import Settings, load_settings, save_settings
from .sources import arxiv, neurips_corpus


@asynccontextmanager
async def lifespan(app: FastAPI):
    bus.attach(asyncio.get_running_loop())
    yield
    qdrant_server.stop()  # atexit does not run when the process ends on the signal that stopped uvicorn


async def request_author(x_pmr_author: str | None = Header(default=None)) -> None:
    """Author of the trajectory steps and annotations a request makes: the X-PMR-Author header (the chat
    agent sends "chat"), else the user's name from settings. Background jobs are "pipeline"."""
    trajectory.author_var.set((x_pmr_author or "").strip()[:64] or load_settings().user_name)


app = FastAPI(title="pi-ml-research", lifespan=lifespan, dependencies=[Depends(request_author)])
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


def ws_or_404(slug: str):
    try:
        return get_workspace(slug)
    except KeyError:
        raise HTTPException(404, f"research {slug!r} not found")


# ---- system ----------------------------------------------------------------------------------------


@app.get("/api/health")
def health() -> dict:
    from .llm.claude_code import claude_version, find_claude

    info: dict[str, Any] = {"ok": True, "data_dir": str(data_dir())}
    try:
        info["claude"] = {"path": find_claude(), "version": ".".join(map(str, claude_version()))}
    except Exception as e:
        info["claude"] = {"error": str(e)}
    info["neurips_corpus"] = neurips_corpus.is_downloaded()
    return info


@app.get("/api/settings")
def get_settings() -> dict:
    return load_settings().model_dump()


@app.put("/api/settings")
def put_settings(s: Settings) -> dict:
    save_settings(s)
    from .pi_service import service

    service.apply_settings(s)  # packages / concurrency are read when the pi service starts
    return s.model_dump()


@app.put("/api/secrets")
def put_secrets(body: dict[str, Any], x_pmr_secrets_token: str | None = Header(default=None)) -> dict:
    """Credentials from the app's main process (kept in the Keychain there): `{api_keys, sign_ins}`, or the
    older flat `{provider: key}`. Memory only: replaces the whole set, never written to disk."""
    if not api_keys.token_ok(x_pmr_secrets_token):
        raise HTTPException(403, "forbidden")
    if isinstance(body.get("api_keys"), dict):
        api_keys.replace_all(body["api_keys"], body.get("sign_ins") if isinstance(body.get("sign_ins"), dict) else None)
    else:
        api_keys.replace_all(body)
    if isinstance(body.get("env"), dict) and user_env.apply(body["env"]):
        from .pi_service import service

        service.stop()  # it starts again, with the new environment, on its next call
    return {"providers": api_keys.providers()}


@app.get("/api/secrets/sign-ins")
def get_sign_ins(x_pmr_secrets_token: str | None = Header(default=None)) -> dict:
    """Subscription sign-ins as the pi service holds them (new sign-ins, refreshed tokens), for the main
    process to keep in the Keychain. Only with the main process's token; nothing else can read them."""
    if not api_keys.token_ok(x_pmr_secrets_token) or not os.environ.get("PMR_SECRETS_TOKEN"):
        raise HTTPException(403, "forbidden")
    from .pi_service import service

    r = _sidecar_call(service.sign_ins)
    api_keys.adopt_sign_ins(r["sign_ins"])  # what the service holds is current; no need to push it back
    return r


_logins: dict[str, dict] = {}  # login id -> {"events": [...], "done": bool}


@app.post("/api/agent/login/{provider}")
def agent_login(provider: str) -> dict:
    """Start a subscription sign-in (pi's own flow, e.g. Kimi Code's device code). Poll its events."""
    import threading

    from .pi_grpc import pi_pb2
    from .pi_service import service

    stream = _sidecar_call(lambda: service.stream("BeginLogin", pi_pb2.LoginRequest(provider=provider)))
    first = next(iter(stream), None)
    if first is None or first.kind != "started":
        raise HTTPException(400, first.message if first is not None else "sign-in did not start")
    state: dict = {"events": [], "done": False, "stream": stream}
    _logins[first.login_id] = state

    def pump() -> None:
        try:
            for e in stream:
                state["events"].append({k: getattr(e, k) for k in ("kind", "message", "url", "user_code", "prompt_id", "secret") if getattr(e, k)})
        except Exception as e:  # noqa: BLE001
            state["events"].append({"kind": "error", "message": str(getattr(e, "details", lambda: e)())})
        state["done"] = True

    threading.Thread(target=pump, daemon=True).start()
    return {"login_id": first.login_id}


@app.get("/api/agent/login/{login_id}")
def agent_login_status(login_id: str) -> dict:
    st = _logins.get(login_id)
    if not st:
        raise HTTPException(404, "no such sign-in")
    return {"events": st["events"], "done": st["done"]}


class LoginAnswerBody(BaseModel):
    prompt_id: str
    value: str


@app.post("/api/agent/login/{login_id}/answer")
def agent_login_answer(login_id: str, body: LoginAnswerBody) -> dict:
    from .pi_grpc import pi_pb2
    from .pi_service import service

    _sidecar_call(lambda: service.call("AnswerLogin", pi_pb2.LoginAnswer(login_id=login_id, prompt_id=body.prompt_id, value=body.value), timeout=15))
    return {"ok": True}


@app.delete("/api/agent/login/{login_id}")
def agent_login_cancel(login_id: str) -> dict:
    st = _logins.pop(login_id, None)
    if st:
        st["stream"].cancel()
    return {"ok": True}


@app.post("/api/agent/logout/{provider}")
def agent_logout(provider: str) -> dict:
    from .pi_grpc import pi_pb2
    from .pi_service import service

    _sidecar_call(lambda: service.call("Logout", pi_pb2.ProviderRef(provider=provider), timeout=15))
    return {"ok": True}


@app.get("/api/agent/claude-code")
def claude_code_status(refresh: bool = False) -> dict:
    from .llm.claude_code import claude_status

    return claude_status(refresh)


@app.get("/api/agent/opencode")
def opencode_cli_status() -> dict:
    """The OpenCode CLI (opencode-pi's `opencode-cli` provider): installed, path, version. No model call."""
    from .llm.opencode import opencode_status

    return opencode_status()


def _sidecar_call(fn):
    try:
        return fn()
    except Exception as e:  # noqa: BLE001 — Node missing, service not built, timeout
        details = getattr(e, "details", None)
        raise HTTPException(503, f"pi service unavailable: {details() if callable(details) else e}")


@app.get("/api/agent/providers")
def agent_providers() -> dict:
    """Chat providers from pi-ai (and claude-code): models, configured, key_set (a key from the app)."""
    providers = _sidecar_call(runner.providers)
    keys = set(api_keys.providers())
    for p in providers:
        p["key_set"] = p["id"] in keys
    return {"providers": providers}


@app.post("/api/agent/refresh-models")
def agent_refresh_models() -> dict:
    return _sidecar_call(runner.refresh_models)


@app.get("/api/agent/mcp-status")
def agent_mcp_status() -> dict:
    return {"status": runner.mcp_status, "tools": {k: len(v) for k, v in runner.mcp_tool_names.items()},
            "tool_names": runner.mcp_tool_names, "checked_at": runner.mcp_checked_at}


@app.post("/api/agent/mcp-check")
def agent_mcp_check() -> dict:
    return _sidecar_call(runner.check_mcp)


@app.get("/api/prompts")
def prompts() -> list[dict]:
    return [{"path": s.path, "agent": s.agent, "source": s.source, "override": s.override, "enabled": s.enabled}
            for s in prompting.list_segments()]


class PromptOverride(BaseModel):
    text: str | None = None
    enabled: bool


@app.put("/api/prompts/{path:path}")
def put_prompt(path: str, body: PromptOverride) -> dict:
    if body.text is not None:
        prompting.write_override(path, body.text)
    s = load_settings()
    s.prompts[path] = body.enabled
    save_settings(s)
    return {"ok": True}


@app.delete("/api/prompts/{path:path}")
def delete_prompt(path: str) -> dict:
    """Delete an override file and turn its switch off (the default applies again)."""
    prompting.delete_override(path)
    s = load_settings()
    s.prompts.pop(path, None)
    save_settings(s)
    return {"ok": True}


@app.get("/api/prompts-composed/{agent}")
def composed(agent: str) -> dict:
    return {"agent": agent, "text": prompting.compose(agent)}


@app.get("/api/jobs")
def list_jobs(research: str | None = None) -> list[dict]:
    return jobs.list(research)


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str) -> dict:
    try:
        return jobs.cancel(job_id)
    except KeyError:
        raise HTTPException(404, f"unknown job {job_id}")


@app.get("/api/r/{slug}/jobs")
def research_jobs(slug: str, active: bool = False) -> dict:
    """This research's jobs, newest first (the chat's list_jobs); `active` keeps queued and running ones."""
    js = jobs.list(slug)
    if active:
        js = [j for j in js if j["status"] in ("queued", "running")]
    keys = ("id", "kind", "label", "status", "step", "error", "started", "finished")
    return {"jobs": [{k: j.get(k) for k in keys} for j in js]}


@app.post("/api/r/{slug}/jobs/{job_id}/cancel")
def cancel_research_job(slug: str, job_id: str) -> dict:
    """Stop one of this research's jobs (the chat's cancel_job): a queued job is dropped at once, a running one
    stops its model call in flight and ends as cancelled."""
    job = jobs.jobs.get(job_id)
    if not job or job.get("research") != slug:
        raise HTTPException(404, f"unknown job {job_id} in this research")
    out = jobs.cancel(job_id)
    return {"id": out["id"], "kind": out["kind"], "label": out["label"], "status": out["status"], "cancelling": bool((out.get("detail") or {}).get("cancelling"))}


@app.post("/api/jobs/{job_id}/retry")
def retry_job(job_id: str) -> dict:
    try:
        return jobs.retry(job_id)
    except KeyError:
        raise HTTPException(404, f"unknown job {job_id}")
    except ValueError as e:
        raise HTTPException(400, str(e))


# ---- researches --------------------------------------------------------------------------------------


@app.get("/api/researches")
def researches() -> list[dict]:
    return list_researches()


class NewResearch(BaseModel):
    name: str
    origin: str  # whole_graph | data | empty
    data: dict | None = None  # {"kind": "neurips-2026"} or {"kind": "list", "inputs": [...]}


@app.post("/api/researches")
def create_research(body: NewResearch) -> dict:
    if body.origin not in ("whole_graph", "data", "empty"):
        raise HTTPException(400, "origin must be whole_graph, data or empty")
    ws = jobs.create_research(body.name, body.origin, body.data)
    return ws.meta.model_dump()


@app.delete("/api/researches/{slug}")
def delete_research(slug: str) -> dict:
    ws_or_404(slug)
    jobs.delete_research(slug)
    return {"ok": True}


@app.get("/api/r/{slug}")
def research(slug: str) -> dict:
    ws = ws_or_404(slug)
    return {**ws.meta.model_dump(), "stats": json.loads(ws.index.stats()), "analysis": ws.analysis_meta}


@app.get("/api/r/{slug}/papers")
def papers(slug: str, ids: str | None = None, q: str | None = None, offset: int = 0, limit: int | None = None,
           sort: str | None = None) -> dict:
    """The papers named by `ids`, else one page of the visible ones (at most PAGE), optionally matching `q`."""
    ws = ws_or_404(slug)
    if ids:
        return {"rev": ws.index.rev, "papers": ws.paper_rows(ids.split(","))}
    page, total = ws.page(q, max(0, offset), min(max(1, limit or PAGE), PAGE), sort)
    found = {r["id"]: r for r in ws.paper_rows(ids=page)}
    return {"rev": ws.index.rev, "papers": [found[i] for i in page if i in found], "total": total, "offset": offset}


@app.get("/api/r/{slug}/papers/{pid:path}")
def paper(slug: str, pid: str) -> dict:
    ws = ws_or_404(slug)
    p = ws.record(pid)
    if p is None:
        raise HTTPException(404, f"paper {pid!r} not found")
    ts = ws._timestamp_map().get(pid, {})
    return {**p.model_dump(by_alias=True), "removed": pid in ws.removed,
            "added_at": ts.get("added_at"), "added_by": ts.get("added_by"), "added_step": ts.get("added_step"),
            "updated_at": ts.get("updated_at")}


class AddPapers(BaseModel):
    inputs: list[str]


@app.post("/api/r/{slug}/papers")
def add_papers(slug: str, body: AddPapers) -> dict:
    ws_or_404(slug)
    inputs: list[str] = []
    for line in (x.strip() for entry in body.inputs for x in entry.splitlines()):
        parts = [p.strip() for p in line.split(",") if p.strip()]
        # commas separate ids and links; a title keeps its commas
        ids = all(arxiv.parse_arxiv_id(p) or re.match(r"(?i)(arxiv|s2|local):|https?://", p) for p in parts)
        inputs.extend(parts if ids else [line])
    return {"jobs": jobs.ingest(slug, inputs)}


@app.post("/api/r/{slug}/upload")
async def upload_pdfs(slug: str, files: list[UploadFile] = File(...)) -> dict:
    ws_or_404(slug)
    paths = []
    for f in files:
        data = await f.read()
        target = library_dir() / "pdf" / "uploads"
        target.mkdir(parents=True, exist_ok=True)
        p = target / (f.filename or "paper.pdf")
        p.write_bytes(data)
        paths.append(str(p))
    return {"jobs": jobs.ingest(slug, paths)}


@app.delete("/api/r/{slug}/nodes/{node_id:path}")
def remove_node(slug: str, node_id: str) -> dict:
    return ws_or_404(slug).remove_node(node_id)


@app.post("/api/r/{slug}/nodes/{node_id:path}/restore")
def restore_node(slug: str, node_id: str) -> dict:
    return ws_or_404(slug).restore_node(node_id)


@app.delete("/api/library/{pid:path}")
def delete_from_library(pid: str) -> dict:
    library.delete_paper(pid)
    return {"ok": True}


# The most one response carries. A graph larger than this is never sent whole: screens ask for neighbourhoods
# (/subgraph) or clusters (/overview).
GRAPH_NODES = 5000
PAGE = 5000


@app.get("/api/r/{slug}/graph")
def graph(slug: str) -> dict:
    """The whole graph when it is small; else only its most connected methods, datasets and tasks."""
    ws = ws_or_404(slug)
    nodes, edges = ws.index.size()
    if nodes <= GRAPH_NODES:
        return json.loads(ws.index.snapshot())
    return {"rev": ws.index.rev, "nodes": json.loads(ws.index.entities(1500)), "edges": [], "truncated": True,
            "total_nodes": nodes, "total_edges": edges}


@app.get("/api/r/{slug}/overview")
def overview(slug: str, limit: int = 60) -> dict:
    return ws_or_404(slug).overview(max(5, min(limit, 200)))


@app.get("/api/r/{slug}/node/{node_id:path}")
def node(slug: str, node_id: str) -> dict:
    ws = ws_or_404(slug)
    n = ws.index.get_node(node_id)
    if not n:
        raise HTTPException(404, node_id)
    sub = json.loads(ws.index.subgraph([node_id], 1, "both", None))
    return {"node": json.loads(n), "neighbors": sub, "history": ws.node_history(node_id)}


@app.get("/api/r/{slug}/changes")
def changes(slug: str, limit: int = 30, kind: str | None = None) -> dict:
    """Recent trajectory changes on the checked-out branch, newest first, with resolved node labels."""
    return {"changes": ws_or_404(slug).recent_changes(limit, kind)}


@app.get("/api/r/{slug}/subgraph")
def subgraph(slug: str, seeds: str, depth: int = 2, direction: str = "both", kinds: str | None = None, limit: int = 1500) -> dict:
    ws = ws_or_404(slug)
    ks = kinds.split(",") if kinds else LINEAGE_KINDS
    return json.loads(ws.index.subgraph([s for s in seeds.split(",") if s], depth, direction, ks, max(1, min(limit, GRAPH_NODES))))


@app.get("/api/r/{slug}/path")
def path(slug: str, a: str, b: str) -> dict:
    return {"path": ws_or_404(slug).index.path(a, b)}


@app.get("/api/r/{slug}/coverage")
def coverage(slug: str, row: str = "method", col: str = "dataset", papers: str | None = None) -> dict:
    ws = ws_or_404(slug)
    return json.loads(ws.index.coverage(row, col, papers.split(",") if papers else None))


@app.get("/api/r/{slug}/search")
def search(slug: str, q: str, k: int = 20, kind: str | None = "paper") -> dict:
    ws = ws_or_404(slug)
    hits = ws.index.search(q, k, True, kind)
    out = []
    for i, score in hits:
        n = json.loads(ws.index.get_node(i) or "{}")
        out.append({"id": i, "score": round(score, 3), "kind": n.get("kind"), "label": n.get("label")})
    return {"hits": out}


@app.get("/api/r/{slug}/similar")
def similar(slug: str, id: str, k: int = 10, field: str = "paper") -> dict:
    ws = ws_or_404(slug)
    kind = "paper" if field != "entity" else None
    out = []
    for i, s in ws.index.knn_id(field, id, k, True, kind):
        n = json.loads(ws.index.get_node(i) or "{}")
        out.append({"id": i, "score": round(s, 3), "label": n.get("label"), "kind": n.get("kind")})
    return {"similar": out}


@app.get("/api/r/{slug}/questions")
def questions(slug: str) -> dict:
    return {"questions": ws_or_404(slug).question_rows()}


@app.get("/api/r/{slug}/questions/{qid}")
def question(slug: str, qid: str) -> dict:
    ws = ws_or_404(slug)
    q = ws.all_questions().get(qid)
    if not q:
        raise HTTPException(404, qid)
    a = ws.answer(qid)
    vis = set(ws.visible_papers())
    titles = {pid: (ws.record(pid).title if ws.record(pid) else pid) for pid in q.paper_ids if pid in vis}
    return {"question": q.model_dump(), "answer": a.model_dump() if a else None, "papers": titles}


@app.post("/api/r/{slug}/analyze")
def run_analysis(slug: str) -> dict:
    ws_or_404(slug)
    return jobs.analyze(slug)


@app.get("/api/r/{slug}/opportunities")
def opportunities(slug: str) -> dict:
    return {"opportunities": [o.model_dump(by_alias=True) for o in ws_or_404(slug).opportunities]}


@app.post("/api/r/{slug}/opportunities")
def save_opportunity(slug: str, body: dict) -> dict:
    o = Opportunity.model_validate(body)
    o.from_ = {**o.from_, "saved_by": o.from_.get("saved_by", "chat")}
    return ws_or_404(slug).add_opportunity(o).model_dump(by_alias=True)


@app.get("/api/r/{slug}/stats")
def stats(slug: str) -> dict:
    return json.loads(ws_or_404(slug).index.stats())


# ---- trajectory (branches, steps, merges, forks, annotations) ----------------------------------------


def _traj(fn):
    try:
        return fn()
    except KeyError as e:
        raise HTTPException(404, f"not found: {e.args[0] if e.args else ''}")
    except FileExistsError as e:
        raise HTTPException(409, f"branch {e.args[0]!r} already exists")
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.get("/api/r/{slug}/trajectory")
def get_trajectory(slug: str) -> dict:
    return ws_or_404(slug).traj.overview()


@app.get("/api/r/{slug}/steps/{sid}")
def get_step(slug: str, sid: str) -> dict:
    ws = ws_or_404(slug)
    return _traj(lambda: ws.traj.detail(sid))


@app.get("/api/r/{slug}/snapshot")
def get_snapshot(slug: str, step: str | None = None) -> dict:
    ws = ws_or_404(slug)
    return _traj(lambda: trajectory.snapshot(ws, step or ws.traj.tip))


class NewBranch(BaseModel):
    name: str
    from_: str | None = Field(None, alias="from")
    kind: str = "branch"
    title: str = ""
    checkout: bool = True

    model_config = {"populate_by_name": True}


@app.post("/api/r/{slug}/branches")
def new_branch(slug: str, body: NewBranch) -> dict:
    ws = ws_or_404(slug)
    if body.kind not in ("branch", "question", "method"):
        raise HTTPException(400, "kind must be branch, question or method")
    return _traj(lambda: trajectory.create_branch(ws, body.name, body.from_, body.kind, body.title, body.checkout))


class BranchChange(BaseModel):
    title: str | None = None
    archived: bool | None = None


@app.patch("/api/r/{slug}/branches/{name:path}")
def change_branch(slug: str, name: str, body: BranchChange) -> dict:
    ws = ws_or_404(slug)
    return _traj(lambda: ws.traj.update_branch(name, body.title, body.archived))


class ItemChange(BaseModel):
    name: str | None = None
    description: str | None = None


@app.patch("/api/r/{slug}/items/{node_id:path}")
def change_item(slug: str, node_id: str, body: ItemChange) -> dict:
    ws = ws_or_404(slug)
    return _traj(lambda: trajectory.update_item(ws, node_id, body.name, body.description))


class Checkout(BaseModel):
    branch: str


@app.post("/api/r/{slug}/checkout")
def checkout(slug: str, body: Checkout) -> dict:
    ws = ws_or_404(slug)
    return _traj(lambda: trajectory.checkout(ws, body.branch))


class AskQuestion(BaseModel):
    question: str
    label: str | None = None
    from_: str | None = Field(None, alias="from")
    paper_ids: list[str] = []

    model_config = {"populate_by_name": True}


@app.post("/api/r/{slug}/questions")
def ask_question(slug: str, body: AskQuestion) -> dict:
    ws = ws_or_404(slug)
    if not body.question.strip():
        raise HTTPException(400, "question is empty")
    return _traj(lambda: trajectory.ask_question(ws, body.question.strip(), body.label, body.from_, body.paper_ids))


class AddMethod(BaseModel):
    name: str
    description: str = ""
    formalization: str | None = None
    builds_on: list[str] = []
    basis: str = "method"
    from_: str | None = Field(None, alias="from")

    model_config = {"populate_by_name": True}


@app.post("/api/r/{slug}/methods")
def add_method(slug: str, body: AddMethod) -> dict:
    ws = ws_or_404(slug)
    if body.basis not in ("method", "citation"):
        raise HTTPException(400, "basis must be method or citation")
    if not body.name.strip():
        raise HTTPException(400, "name is empty")
    return _traj(lambda: trajectory.add_method(ws, body.name.strip(), body.description, body.builds_on,
                                               body.formalization, body.basis, body.from_))


class AddDataset(BaseModel):
    name: str
    description: str = ""
    used_by: list[str] = []
    from_: str | None = Field(None, alias="from")

    model_config = {"populate_by_name": True}


@app.post("/api/r/{slug}/datasets")
def add_dataset(slug: str, body: AddDataset) -> dict:
    ws = ws_or_404(slug)
    if not body.name.strip():
        raise HTTPException(400, "name is empty")
    return _traj(lambda: trajectory.add_dataset(ws, body.name.strip(), body.description, body.used_by, body.from_))


class AddEval(BaseModel):
    name: str
    description: str = ""
    metric: str | None = None
    datasets: list[str] = []
    evaluates: list[str] = []
    from_: str | None = Field(None, alias="from")

    model_config = {"populate_by_name": True}


@app.post("/api/r/{slug}/evals")
def add_eval(slug: str, body: AddEval) -> dict:
    ws = ws_or_404(slug)
    if not body.name.strip():
        raise HTTPException(400, "name is empty")
    return _traj(lambda: trajectory.add_eval(ws, body.name.strip(), body.description, body.metric, body.datasets,
                                             body.evaluates, body.from_))


class Merge(BaseModel):
    source: str
    target: str = "main"


@app.post("/api/r/{slug}/merge")
def merge(slug: str, body: Merge) -> dict:
    ws = ws_or_404(slug)
    return _traj(lambda: trajectory.merge(ws, body.source, body.target))


class Fork(BaseModel):
    name: str
    step: str | None = None


@app.post("/api/r/{slug}/fork")
def fork(slug: str, body: Fork) -> dict:
    ws = ws_or_404(slug)
    if not body.name.strip():
        raise HTTPException(400, "name is empty")
    return {"research": _traj(lambda: trajectory.fork_research(ws, body.name.strip(), body.step))}


@app.get("/api/r/{slug}/annotations")
def annotations(slug: str, target_type: str | None = None, target_id: str | None = None) -> list[dict]:
    return ws_or_404(slug).traj.list_annotations(target_type, target_id)


class NewAnnotation(BaseModel):
    target: AnnotationTarget
    kind: str
    text: str | None = None


@app.post("/api/r/{slug}/annotations")
def annotate(slug: str, body: NewAnnotation) -> dict:
    ws = ws_or_404(slug)
    if body.kind not in ("comment", "like"):
        raise HTTPException(400, "kind must be comment or like")
    if body.kind == "comment" and not (body.text or "").strip():
        raise HTTPException(400, "a comment needs text")
    return ws.traj.annotate(body.target.model_dump(), body.kind, (body.text or "").strip() or None)


@app.delete("/api/r/{slug}/annotations/{aid}")
def delete_annotation(slug: str, aid: str) -> dict:
    ws = ws_or_404(slug)
    _traj(lambda: ws.traj.delete_annotation(aid))
    return {"ok": True}


@app.get("/api/r/{slug}/similar-links")
def similar_links(slug: str, k: int = 5, threshold: float = 0.8, papers: str | None = None) -> list[dict]:
    ws = ws_or_404(slug)
    return trajectory.similar_links(ws, k, threshold, [p for p in papers.split(",") if p] if papers else None)


# ---- UI commands (from the chat agent via MCP) ------------------------------------------------------


@app.post("/api/r/{slug}/ui")
def ui_command(slug: str, command: dict) -> dict:
    ws_or_404(slug)
    bus.publish({"type": "ui", "research": slug, "command": command})
    return {"ok": True, "sent": command}


# ---- chat ------------------------------------------------------------------------------------------------


@app.get("/api/r/{slug}/chats")
def chats(slug: str) -> dict:
    ws_or_404(slug)
    return {"chats": list_chats(slug)}


@app.get("/api/r/{slug}/chats/{chat_id}")
def chat(slug: str, chat_id: str) -> dict:
    ws_or_404(slug)
    return load_chat(slug, chat_id)


class ChatMessage(BaseModel):
    chat_id: str | None = None
    text: str
    images: list[str] = []
    context: dict | None = None


@app.post("/api/r/{slug}/chat")
def chat_send(slug: str, body: ChatMessage) -> dict:
    ws_or_404(slug)
    cid = body.chat_id or new_chat_id()
    runner.send(slug, cid, body.text, body.images, body.context)
    return {"chat_id": cid}


class SteerIn(BaseModel):
    text: str


@app.post("/api/r/{slug}/chats/{chat_id}/steer")
def chat_steer(slug: str, chat_id: str, body: SteerIn) -> dict:
    """A message typed while the reply is being written; `accepted: false` means send it as a normal message."""
    ws_or_404(slug)
    return {"accepted": bool(body.text.strip()) and runner.steer(chat_id, body.text.strip())}


@app.post("/api/r/{slug}/chats/{chat_id}/stop")
def chat_stop(slug: str, chat_id: str, force: bool = False) -> dict:
    """Stop the running turn; `force=true` ends it at once even if the agent is stuck."""
    runner.stop(chat_id, force)
    return {"ok": True}


@app.get("/api/r/{slug}/attachments/{name}")
def attachment(slug: str, name: str):
    from fastapi.responses import FileResponse

    f = ws_or_404(slug).dir / "attachments" / Path(name).name
    if not f.exists():
        raise HTTPException(404, name)
    return FileResponse(f)


@app.post("/api/r/{slug}/attachments")
async def attach(slug: str, file: UploadFile = File(...)) -> dict:
    ws_or_404(slug)
    data = await file.read()
    if len(data) > 20 * 1024 * 1024:
        raise HTTPException(413, "image larger than 20 MB")
    return {"path": save_attachment(slug, data, file.filename or "image.png")}


# ---- citations -----------------------------------------------------------------------------------------


class CitationIn(BaseModel):
    paper_id: str | None = None
    title: str | None = None
    authors: list[str] | str | None = None
    year: int | None = None
    venue: str | None = None
    arxiv: str | None = None
    doi: str | None = None
    url: str | None = None
    note: str | None = None


def _citations_changed(slug: str) -> None:
    bus.publish({"type": "citations", "research": slug})


@app.get("/api/r/{slug}/citations")
def list_citations(slug: str) -> dict:
    return {"citations": citations.load(ws_or_404(slug))}


@app.post("/api/r/{slug}/citations")
def add_citation(slug: str, body: CitationIn) -> dict:
    try:
        entry, added = citations.add(ws_or_404(slug), body.model_dump(exclude_none=True), trajectory.author_var.get() or "you")
    except ValueError as e:
        raise HTTPException(400, str(e))
    if added:
        _citations_changed(slug)
    return {"citation": entry, "added": added}


@app.delete("/api/r/{slug}/citations/{ref:path}")
def remove_citation(slug: str, ref: str) -> dict:
    try:
        entry = citations.remove(ws_or_404(slug), ref)
    except KeyError as e:
        raise HTTPException(404, str(e).strip("'\""))
    _citations_changed(slug)
    return {"removed": entry}


@app.get("/api/r/{slug}/citations/export")
def export_citations(slug: str, format: str = "bibtex", keys: str | None = None) -> dict:
    try:
        text = citations.build(ws_or_404(slug), format, [k for k in (keys or "").split(",") if k] or None)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except KeyError as e:
        raise HTTPException(404, str(e).strip("'\""))
    return {"format": format, "text": text}


# ---- PDFs and highlights -----------------------------------------------------------------------------------


class HighlightIn(BaseModel):
    paper_id: str
    quote: str
    note: str | None = None
    page: int | None = None


def _pdf_error(e: Exception) -> HTTPException:
    return HTTPException(404 if isinstance(e, KeyError) else 400, str(e).strip("'\""))


@app.get("/api/r/{slug}/pdf")
def pdf_info(slug: str, paper: str) -> dict:
    ws = ws_or_404(slug)
    try:
        return {"pages": highlights.pages(paper), "highlights": highlights.load(ws, paper)}
    except (KeyError, ValueError) as e:
        raise _pdf_error(e)


@app.get("/api/r/{slug}/pdf/page")
def pdf_page(slug: str, paper: str, n: int, scale: float = 2.0) -> Response:
    ws_or_404(slug)
    try:
        return Response(highlights.page_png(paper, n, scale), media_type="image/png", headers={"Cache-Control": "max-age=3600"})
    except (KeyError, ValueError) as e:
        raise _pdf_error(e)


@app.get("/api/r/{slug}/pdf/text")
def pdf_text(slug: str, paper: str, page: int = 1) -> dict:
    ws_or_404(slug)
    try:
        return highlights.page_text(paper, page)
    except (KeyError, ValueError) as e:
        raise _pdf_error(e)


class ReviewStart(BaseModel):
    paper_id: str


class ProcedureStart(BaseModel):
    procedure: str
    topic: str = ""
    paper_id: str = ""


@app.post("/api/r/{slug}/procedure")
def procedure_start(slug: str, body: ProcedureStart) -> dict:
    ws = ws_or_404(slug)
    try:
        return review.start_procedure(ws, body.procedure, body.topic, body.paper_id)
    except (KeyError, ValueError) as e:
        raise _pdf_error(e)


class ReviewAnswer(BaseModel):
    answers: dict[str, Any]


@app.post("/api/r/{slug}/review")
def review_start(slug: str, body: ReviewStart) -> dict:
    ws = ws_or_404(slug)
    try:
        return review.start(ws, body.paper_id)
    except (KeyError, ValueError) as e:
        raise _pdf_error(e)


@app.post("/api/r/{slug}/review/{run_id}")
def review_answer(slug: str, run_id: str, body: ReviewAnswer) -> dict:
    ws = ws_or_404(slug)
    try:
        return review.answer(ws, run_id, body.answers)
    except ValueError as e:
        raise _pdf_error(e)


@app.post("/api/r/{slug}/review/{run_id}/plan")
def review_plan(slug: str, run_id: str, body: dict[str, list[str]]) -> dict:
    """The researcher's accept: {"checks": [...]}, {"papers": [...]}, and so on."""
    ws = ws_or_404(slug)
    if len(body) != 1:
        raise HTTPException(400, "send the one list that was accepted")
    key, items = next(iter(body.items()))
    try:
        return review.approve(ws, run_id, key, items)
    except ValueError as e:
        raise _pdf_error(e)


class CodeIn(BaseModel):
    path: str
    content: str
    paper_id: str = ""
    note: str = ""


@app.post("/api/r/{slug}/code")
def write_code(slug: str, body: CodeIn) -> dict:
    ws = ws_or_404(slug)
    try:
        return code_files.write(ws, **body.model_dump())
    except ValueError as e:
        raise _pdf_error(e)


class CodeEdit(BaseModel):
    path: str
    old: str
    new: str


@app.post("/api/r/{slug}/code/edit")
def edit_code(slug: str, body: CodeEdit) -> dict:
    ws = ws_or_404(slug)
    try:
        return code_files.edit(ws, **body.model_dump())
    except ValueError as e:
        raise _pdf_error(e)


@app.get("/api/r/{slug}/code/diff")
def code_diff(slug: str, step: str) -> dict:
    ws = ws_or_404(slug)
    try:
        return code_files.diff(ws, step)
    except KeyError as e:
        raise _pdf_error(e)


@app.delete("/api/r/{slug}/code")
def delete_code(slug: str, path: str) -> dict:
    ws = ws_or_404(slug)
    try:
        return code_files.delete(ws, path)
    except ValueError as e:
        raise _pdf_error(e)


@app.get("/api/r/{slug}/code")
def list_code(slug: str, branch: str | None = None, path: str | None = None) -> dict:
    ws = ws_or_404(slug)
    name = branch or ws.traj.head_name
    try:
        found = code_files.files(ws, name)
        if path:
            if path not in found:
                raise KeyError(f"no file {path!r} on branch {name!r}; files: {', '.join(found) or 'none'}")
            return {"branch": name, **found[path]}
        return {"branch": name, "files": list(found.values())}
    except KeyError as e:
        raise _pdf_error(e)


class TableIn(BaseModel):
    title: str = ""
    columns: list[str]
    rows: list[list[str]]


@app.get("/api/r/{slug}/tables")
def list_tables(slug: str) -> dict:
    return {"tables": tables.load(ws_or_404(slug))}


@app.post("/api/r/{slug}/tables")
def save_table(slug: str, body: TableIn) -> dict:
    ws = ws_or_404(slug)
    try:
        return tables.add(ws, body.title, body.columns, body.rows, trajectory.author_var.get() or "you")
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.patch("/api/r/{slug}/tables/{table_id}")
def rename_table(slug: str, table_id: str, body: dict) -> dict:
    try:
        return tables.rename(ws_or_404(slug), table_id, str(body.get("title", "")))
    except KeyError as e:
        raise HTTPException(404, str(e).strip("'\""))


@app.delete("/api/r/{slug}/tables/{table_id}")
def delete_table(slug: str, table_id: str) -> dict:
    try:
        return tables.remove(ws_or_404(slug), table_id)
    except KeyError as e:
        raise HTTPException(404, str(e).strip("'\""))


@app.get("/api/r/{slug}/github")
def github_preview(slug: str) -> dict:
    try:
        return github_sync.preview(ws_or_404(slug))
    except ValueError as e:
        raise _pdf_error(e)


@app.post("/api/r/{slug}/github/sync")
def github_push(slug: str) -> dict:
    """Only the app's Push button calls this; the chat has no tool for it."""
    try:
        return github_sync.sync(ws_or_404(slug))
    except ValueError as e:
        raise _pdf_error(e)


@app.get("/api/r/{slug}/highlights")
def list_highlights(slug: str, paper: str | None = None) -> dict:
    return {"highlights": highlights.load(ws_or_404(slug), paper)}


@app.post("/api/r/{slug}/highlights")
def add_highlight(slug: str, body: HighlightIn) -> dict:
    ws = ws_or_404(slug)
    try:
        row = highlights.add(ws, body.paper_id, body.quote, body.note, body.page, trajectory.author_var.get() or "you")
    except (KeyError, ValueError) as e:
        raise _pdf_error(e)
    bus.publish({"type": "highlights", "research": slug})
    return {"highlight": row}


@app.delete("/api/r/{slug}/highlights/{highlight_id}")
def remove_highlight(slug: str, highlight_id: str) -> dict:
    try:
        row = highlights.remove(ws_or_404(slug), highlight_id)
    except KeyError as e:
        raise _pdf_error(e)
    bus.publish({"type": "highlights", "research": slug})
    return {"removed": row}


@app.get("/api/papers/lookup")
def lookup_papers(ids: str) -> dict:
    """Titles of the papers a chat reply mentions by id (research papers and literature-corpus ids)."""
    return {"papers": citations.lookup_many([i for i in ids.split(",") if i][:100])}


# ---- the interactive PDF (pdf_ai.py) -----------------------------------------------------------------------


def _pdf_call(fn):
    try:
        return fn()
    except (KeyError, ValueError) as e:
        raise _pdf_error(e)
    except RuntimeError as e:
        raise HTTPException(502, str(e)[:300])


@app.get("/api/r/{slug}/pdf/ai/info")
def pdf_ai_info(slug: str, paper: str) -> dict:
    ws_or_404(slug)
    return _pdf_call(lambda: pdf_ai.info(paper))


@app.post("/api/r/{slug}/pdf/ai/model")
def pdf_ai_model(slug: str) -> dict:
    """Fetch the layout model (once, 124 MB); returns when it is ready."""
    ws_or_404(slug)
    try:
        pdf_ai.ensure_model()
    except Exception as e:  # noqa: BLE001 - no network, disk full, bad checksum
        raise HTTPException(502, f"could not get the layout model: {str(e)[:200]}")
    return {"model_ready": True}


@app.get("/api/r/{slug}/pdf/ai/page")
def pdf_ai_page(slug: str, paper: str, page: int) -> dict:
    ws_or_404(slug)
    return _pdf_call(lambda: pdf_ai.analyse_page(paper, page))


@app.get("/api/r/{slug}/pdf/ai")
def pdf_ai_cached(slug: str, paper: str) -> dict:
    """What has already been read of a paper (no analysis), and its parts by name."""
    ws_or_404(slug)

    def read() -> dict:
        pages = pdf_ai.cached_pages(paper)
        return {"info": pdf_ai.info(paper) if pages else None, "pages": pages, "items": pdf_ai.items(paper)}

    return _pdf_call(read)


class Region(BaseModel):
    paper: str
    page: int
    rect: list[float] = Field(min_length=4, max_length=4)


@app.post("/api/r/{slug}/pdf/attach")
def pdf_attach(slug: str, body: Region) -> dict:
    """Crop a region of a page and save it as a chat attachment."""
    ws_or_404(slug)
    png = _pdf_call(lambda: pdf_ai.crop(body.paper, body.page, body.rect))
    return {"path": save_attachment(slug, png, f"{body.page}-region.png")}


@app.get("/api/r/{slug}/pdf/context")
def pdf_context(slug: str, paper: str) -> dict:
    ws_or_404(slug)
    return _pdf_call(lambda: pdf_ai.context(paper))


@app.get("/api/r/{slug}/pdf/words")
def pdf_words(slug: str, paper: str, page: int) -> dict:
    ws_or_404(slug)
    return {"words": _pdf_call(lambda: pdf_ai.words(paper, page))}


@app.get("/api/r/{slug}/pdf/locate")
def pdf_locate(slug: str, paper: str, kind: str, ref: str) -> dict:
    ws_or_404(slug)
    return _pdf_call(lambda: pdf_ai.locate(paper, kind, ref))


@app.get("/api/r/{slug}/author")
def author_papers(slug: str, name: str) -> dict:
    return pdf_ai.author(ws_or_404(slug), name)


# ---- literature retrieval (retrieval/, docs/retrieval.md) --------------------------------------------------


@app.get("/api/retrieval/status")
def retrieval_status() -> dict:
    from .retrieval.store import quick_status

    return quick_status()


@app.post("/api/retrieval/release")
def retrieval_release() -> dict:
    """Close the embedded Qdrant store so `pi-ml-research corpus index` can run while the app is open."""
    from .retrieval.store import release

    release()
    return {"released": True}


@app.post("/api/retrieval/{tool}")
def retrieval_tool(tool: str, args: dict[str, Any] | None = None) -> dict:
    """One endpoint for every retrieval tool (corpus_search_papers, corpus_search_by_method, ...): the body is the tool's arguments."""
    from .retrieval import tools
    from .retrieval.search import NotIndexed

    try:
        return tools.run(tool, args or {})
    except NotIndexed as e:
        raise HTTPException(409, str(e))
    except KeyError as e:
        raise HTTPException(404, str(e).strip("'\""))
    except (ValueError, TypeError) as e:
        raise HTTPException(400, str(e))
    except RuntimeError as e:  # Qdrant local mode: another process (the indexer) holds the store
        raise HTTPException(423, str(e)[:300])


# ---- live --------------------------------------------------------------------------------------------------


@app.websocket("/ws")
async def websocket(ws: WebSocket) -> None:
    await ws.accept()
    q = bus.subscribe()
    try:
        await ws.send_json({"type": "hello", "researches": list_researches(), "jobs": jobs.list()})
        while True:
            event = await q.get()
            await ws.send_json(event)
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        bus.unsubscribe(q)
