"""Background jobs (ingest, analysis, imports) with progress published on the bus."""
from __future__ import annotations

import sys
import threading
import time
import traceback
import uuid
from concurrent.futures import ThreadPoolExecutor
from typing import Callable

import numpy as np

from . import cancellation, telemetry
from . import job_store, library
from .live import bus
from .paths import data_dir
from .research import Workspace, drop_workspace, get_workspace
from .settings import load_settings
from .sources import neurips_corpus


class JobCancelled(BaseException):
    """Raised when the user cancels a running job: at a pipeline progress checkpoint, or inside a model call
    in flight. A BaseException on purpose: the pipelines' tolerant `except Exception` blocks (an audit or a
    verification that fails must not lose the paper) must not swallow a cancellation."""


class Jobs:
    def __init__(self) -> None:
        self.ingest_pool = ThreadPoolExecutor(max_workers=load_settings().ingest_concurrency, thread_name_prefix="ingest")
        self.serial_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="analysis")
        self.jobs: dict[str, dict] = {}
        self.api_url: str | None = None
        self._pending: dict[str, int] = {}
        self._analysis_timers: dict[str, threading.Timer] = {}
        self._cancel_events: dict[str, threading.Event] = {}
        self._futures: dict[str, object] = {}
        self._lock = threading.Lock()
        for job in job_store.load():  # the jobs of earlier runs (job_store.py)
            self.jobs[job["id"]] = job
            self._cancel_events[job["id"]] = threading.Event()

    # ---- bookkeeping ------------------------------------------------------------------------

    def _new(self, kind: str, research: str | None, label: str) -> dict:
        job = {"id": uuid.uuid4().hex[:10], "kind": kind, "research": research, "label": label, "status": "queued",
               "step": None, "detail": None, "error": None, "started": time.time(), "finished": None,
               "calls": []}  # model calls (pi subagent runs): role, model, duration_ms, cost_usd, attempts
        self.jobs[job["id"]] = job
        self._cancel_events[job["id"]] = threading.Event()
        job_store.save(job)
        self._emit(job)
        return job

    def _emit(self, job: dict) -> None:
        bus.publish({"type": "job", "job": dict(job)})

    def _update(self, job: dict, **kw) -> None:
        job.update(kw)
        job_store.save(job)
        self._emit(job)

    def check_cancel(self, job: dict) -> None:
        ev = self._cancel_events.get(job["id"])
        if ev and ev.is_set():
            raise JobCancelled("Cancelled by user")

    def cancel(self, job_id: str) -> dict:
        job = self.jobs.get(job_id)
        if not job:
            raise KeyError(job_id)
        if job["status"] in ("done", "error", "cancelled"):
            return job
        self._cancel_events[job_id].set()
        fut = self._futures.get(job_id)
        if fut is not None and fut.cancel():
            # Never started: no worker will run the wrapper.
            self._update(job, status="cancelled", step=None, finished=time.time())
        else:
            # Running: aborts at the next progress checkpoint.
            self._update(job, detail={**(job.get("detail") or {}), "cancelling": True})
        return job

    def retry(self, job_id: str) -> dict:
        job = self.jobs.get(job_id)
        if not job:
            raise KeyError(job_id)
        if job["status"] not in ("error", "cancelled"):
            raise ValueError("Only failed or cancelled jobs can be retried")
        slug = job["research"]
        if not slug:
            raise ValueError("Job has no research")
        if job["kind"] == "ingest":
            raw = job.get("input")
            if not raw:
                raise ValueError("Original paper input is not recorded for this job")
            return self.ingest(slug, [raw])[0]
        if job["kind"] == "analyze":
            return self.analyze(slug)
        if job["kind"] == "import":
            return self.import_neurips(get_workspace(slug))
        raise ValueError(f"Retry is not supported for job kind {job['kind']!r}")

    def list(self, research: str | None = None) -> list[dict]:
        js = [j for j in self.jobs.values() if research is None or j["research"] == research]
        return sorted(js, key=lambda j: j["started"], reverse=True)[:100]

    def recorder(self, job: dict):
        """A backend that records each model call of this job on job["calls"]."""
        from .llm.pi import RecordingBackend, default_backend

        return RecordingBackend(default_backend(), lambda calls: self._update(job, calls=calls))

    def _run(self, pool: ThreadPoolExecutor, job: dict, fn: Callable[[Callable], None], after: Callable | None = None) -> dict:
        def progress(step: str, detail: dict | None = None) -> None:
            self.check_cancel(job)
            self._update(job, status="running", step=step, detail=detail)

        def wrapper():
            if self._cancel_events[job["id"]].is_set():
                self._update(job, status="cancelled", step=None, finished=time.time())
                return
            self._update(job, status="running")
            t0 = time.monotonic()
            cancellation.current.set(self._cancel_events[job["id"]])  # lets a model call in flight be interrupted
            try:
                fn(progress)
                self._update(job, status="done", step=None, finished=time.time())
                telemetry.task(f"job.{job['kind']}", True, time.monotonic() - t0, calls=len(job.get("calls") or []))
            except JobCancelled:
                self._update(job, status="cancelled", step=None, finished=time.time())
            except Exception as e:  # report, never crash the worker
                traceback.print_exc(file=sys.stderr)
                self._update(job, status="error", error=str(e)[:500], finished=time.time())
                telemetry.task(f"job.{job['kind']}", False, time.monotonic() - t0, e, step=job.get("step"))
            finally:
                if after:
                    after(job)

        self._futures[job["id"]] = pool.submit(wrapper)
        return job

    # ---- ingest -----------------------------------------------------------------------------

    def ingest(self, slug: str, inputs: list[str]) -> list[dict]:
        from .pipeline.ingest import ingest

        ws = get_workspace(slug)
        out = []
        with self._lock:
            self._pending[slug] = self._pending.get(slug, 0) + len(inputs)
        for raw in inputs:
            job = self._new("ingest", slug, raw)
            job["input"] = raw

            def run(progress, raw=raw):
                pid = ingest(ws, raw, progress=progress, api_url=self.api_url, backend=self.recorder(job))
                p = library.get_paper(pid)
                job["label"] = p.title if p else raw
                job["paper_id"] = pid

            out.append(self._run(self.ingest_pool, job, run, after=lambda j: self._ingest_done(slug, cancelled=j["status"] == "cancelled")))
        return out

    def _ingest_done(self, slug: str, cancelled: bool = False) -> None:
        with self._lock:
            self._pending[slug] = max(0, self._pending.get(slug, 1) - 1)
            idle = self._pending[slug] == 0
        if idle and not cancelled and load_settings().extensions.get("auto_analyze", True):
            self.schedule_analysis(slug)

    def schedule_analysis(self, slug: str, delay: float = 8.0) -> None:
        t = self._analysis_timers.get(slug)
        if t:
            t.cancel()
        ws = get_workspace(slug)
        if sum(1 for pid in ws.visible_papers() if library.has_paper(pid)) < 2:
            return
        t = threading.Timer(delay, lambda: self.analyze(slug))
        t.daemon = True
        self._analysis_timers[slug] = t
        t.start()

    def analyze(self, slug: str) -> dict:
        from .pipeline.analyze import analyze

        ws = get_workspace(slug)
        job = self._new("analyze", slug, f"Analyse {ws.meta.name}")
        return self._run(self.serial_pool, job, lambda progress: analyze(ws, progress=progress, backend=self.recorder(job)))

    # ---- researches -------------------------------------------------------------------------

    def create_research(self, name: str, origin: str, data: dict | None = None) -> Workspace:
        data = data or {}
        source = data.get("kind") if origin == "data" else None
        ws = Workspace.create(name, origin, data_source=source)
        bus.publish({"type": "research", "action": "created", "slug": ws.slug})
        if origin == "whole_graph":
            # Every library paper goes through audit + merge (no new extraction), so entities
            # that different papers name differently are linked in this research too.
            ids = library.all_library_ids()
            if ids:
                self.ingest(ws.slug, ids)
        elif origin == "data" and source == neurips_corpus.NAME:
            self.import_neurips(ws)
        elif origin == "data":
            inputs = [x for x in data.get("inputs", []) if x.strip()]
            if inputs:
                self.ingest(ws.slug, inputs)
        return ws

    def import_neurips(self, ws: Workspace) -> dict:
        job = self._new("import", ws.slug, "Import NeurIPS 2026 corpus")

        def run(progress):
            self.check_cancel(job)
            neurips_corpus.download(lambda m: progress("download", {"message": m}))
            progress("index", {"message": "loading 9,094 papers"})
            cps = neurips_corpus.papers()
            with ws.lock:
                ws.papers = list(cps.keys())
                ws._ledger({"type": "corpus_loaded", "corpus": neurips_corpus.NAME, "papers": len(cps)})
                ws.rebuild_index()
                ws.save_state()
            bus.publish({"type": "records", "research": ws.slug, "reload": True})
            if not (neurips_corpus.corpus_dir() / "embeddings.npz").exists():
                embed_corpus(lambda m: progress("embed", {"message": m}), lambda: self.check_cancel(job))
                with ws.lock:
                    ws.rebuild_index()
                    ws.save_state()
                bus.publish({"type": "records", "research": ws.slug, "reload": True})
            ws.schedule_views(0.5)

        return self._run(self.serial_pool, job, run)

    def delete_research(self, slug: str) -> None:
        import shutil

        ws = get_workspace(slug)
        drop_workspace(slug)
        job_store.delete_research(slug)
        self.jobs = {i: j for i, j in self.jobs.items() if j.get("research") != slug}
        trash = data_dir() / "trash"
        trash.mkdir(exist_ok=True)
        shutil.move(str(ws.dir), str(trash / f"{slug}-{int(time.time())}"))
        bus.publish({"type": "research", "action": "deleted", "slug": slug})


def embed_corpus(progress: Callable[[str], None], check: Callable[[], None] | None = None) -> None:
    """Embed NeurIPS 2026 records once (summary, problem, methodology) for similarity and maps."""
    from .embed import embed

    cps = list(neurips_corpus.papers().values())
    ids = [p.id for p in cps]
    out = {"ids": np.array(ids)}
    fields = {"paper": lambda p: f"{p.title}. {p.summary or ''}", "problem": lambda p: p.problem_statement or p.summary or p.title,
              "method_text": lambda p: p.methodology or p.summary or p.title}
    for field, fn in fields.items():
        texts = [fn(p) for p in cps]
        chunks = []
        for i in range(0, len(texts), 512):
            if check:
                check()
            progress(f"{field}: {i}/{len(texts)}")
            chunks.append(embed(texts[i:i + 512]))
        out[field] = np.concatenate(chunks)
    np.savez(neurips_corpus.corpus_dir() / "embeddings.npz", **out)


jobs = Jobs()
