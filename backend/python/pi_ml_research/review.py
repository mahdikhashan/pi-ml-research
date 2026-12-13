"""Paper and literature reviews as AIP procedures (https://github.com/zach-blumenfeld/aip), used by the chat.

The `aip` command is a separate tool (it needs Python 3.14): `uv tool install agent-instruction-protocol`. It runs
each procedure under procedures/ step by step, pauses at each step the agent has to do, and records every run (`aip runs`)."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

from . import citations, highlights
from .research import Workspace

PROCEDURES = Path(__file__).parent / "procedures"
INSTALL = "The review needs the `aip` command: run `uv tool install agent-instruction-protocol`, then try again."


def _aip(args: list[str], stdin: str, cwd: Path) -> dict:
    exe = os.environ.get("PMR_AIP") or shutil.which("aip") or str(Path.home() / ".local" / "bin" / "aip")
    if not Path(exe).exists():
        raise ValueError(INSTALL)
    # runs are recorded on this machine; one check per pause, so each is answered and checked on its own
    env = {"AIP_SERVER": "local", **os.environ, "AIP_AGENT": "pi-ml-research", "AIP_BATCH": "1"}
    try:
        p = subprocess.run([exe, *args], input=stdin, capture_output=True, text=True, cwd=cwd, env=env, timeout=600)
    except subprocess.TimeoutExpired:
        raise ValueError("aip did not finish in time")
    try:
        return json.loads(p.stdout)  # a pause, a result, or a failed step with its message
    except json.JSONDecodeError:
        raise ValueError((p.stderr or p.stdout or "aip printed nothing").strip()[-600:])


def _folder(ws: Workspace) -> Path:
    folder = ws.dir / "reviews"
    folder.mkdir(exist_ok=True)
    return folder


def _file_name(paper_id: str) -> str:
    return re.sub(r"[^\w.-]+", "_", paper_id) + ".txt"


def _pdf_text(paper_id: str) -> str:
    count = len(highlights.pages(paper_id))
    return "\n".join(highlights.page_text(paper_id, n)["text"] for n in range(1, count + 1))


def _run(ws: Workspace, procedure: str, inputs: dict) -> dict:
    return _aip(["run", str(PROCEDURES / procedure), "-i", "-"], json.dumps(inputs), _folder(ws))


def start(ws: Workspace, paper_id: str) -> dict:
    paper = ws.record(paper_id)
    if paper is None:
        raise KeyError(f"{paper_id} is not in this research; add it first")
    file = _folder(ws) / _file_name(paper_id)
    file.write_text(_pdf_text(paper_id), encoding="utf-8")
    return _run(ws, "paper_review", {"paper_id": paper_id, "title": paper.title, "paper_file": str(file)})


def start_literature(ws: Workspace, topic: str) -> dict:
    topic = topic.strip()
    if not topic:
        raise ValueError("Give the topic of the literature review.")
    return _run(ws, "literature_review", {"topic": topic, "papers_dir": str(_folder(ws))})


def _keep_texts(ws: Workspace, paper_ids: list) -> None:
    """The text of each paper the agent says is ready, for checking its quote: the PDF, else the abstract."""
    for pid in map(str, paper_ids):
        paper = ws.record(pid)
        if paper is None:
            raise ValueError(f"{pid} is not in this research; add it, or list it under `failed`.")
        try:
            text = _pdf_text(pid)
        except Exception:  # noqa: BLE001 - no PDF, or unreadable: a quote can still come from the abstract
            text = paper.abstract or ""
        (_folder(ws) / _file_name(pid)).write_text(text, encoding="utf-8")


def _check_keys(ws: Workspace, section: str) -> None:
    """Every [@key] of the section is in the citation list."""
    cited = set(re.findall(r"@([\w:-]+)", " ".join(re.findall(r"\[[^\]]*@[^\]]*\]", section))))
    unknown = cited - {r["key"] for r in citations.load(ws)}
    if unknown:
        raise ValueError(f"Not in the citation list: {', '.join(sorted(unknown))}. Add them with add_citation, or fix the keys.")
    if not cited:
        raise ValueError("The section cites nothing: cite papers as [@key].")


def answer(ws: Workspace, run_id: str, answers: dict) -> dict:
    """The agent's answer to a paused step. The plan is not its to accept: that only comes from `approve`."""
    if "checks" in answers or "papers" in answers:
        raise ValueError("Only the researcher accepts the plan, with the buttons under your reply. End your turn.")
    if isinstance(answers.get("ready"), list):
        _keep_texts(ws, answers["ready"])
    if "section" in answers:
        _check_keys(ws, str(answers["section"]))
    return _resume(ws, run_id, answers)


def approve(ws: Workspace, run_id: str, key: str, items: list[str]) -> dict:
    """What the researcher accepted on the chat's plan card: a review's checks, or a literature review's papers."""
    items = [c.strip() for c in items if c.strip()]
    if not items:
        raise ValueError("The plan is empty.")
    return _resume(ws, run_id, {key: items})


def _resume(ws: Workspace, run_id: str, answers: dict) -> dict:
    if not re.fullmatch(r"[0-9a-f]{8,64}", run_id):
        raise ValueError("not a run id")
    return _aip(["resume", run_id, "--answers", "-"], json.dumps(answers), _folder(ws))
