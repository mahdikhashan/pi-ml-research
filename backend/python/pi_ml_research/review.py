"""Paper reviews as AIP procedures (https://github.com/zach-blumenfeld/aip), used by the chat in Review mode.

The `aip` command is a separate tool (it needs Python 3.14): `uv tool install agent-instruction-protocol`. It runs
procedures/paper_review step by step, pauses at each step the agent has to do, and records every run (`aip runs`)."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

from . import highlights
from .research import Workspace

PROCEDURE = Path(__file__).parent / "procedures" / "paper_review"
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


def start(ws: Workspace, paper_id: str) -> dict:
    paper = ws.record(paper_id)
    if paper is None:
        raise KeyError(f"{paper_id} is not in this research; add it first")
    count = len(highlights.pages(paper_id))
    text = "\n".join(highlights.page_text(paper_id, n)["text"] for n in range(1, count + 1))
    folder = ws.dir / "reviews"
    folder.mkdir(exist_ok=True)
    file = folder / (re.sub(r"[^\w.-]+", "_", paper_id) + ".txt")
    file.write_text(text, encoding="utf-8")
    inputs = {"paper_id": paper_id, "title": paper.title, "paper_file": str(file)}
    return _aip(["run", str(PROCEDURE), "-i", "-"], json.dumps(inputs), folder)


def answer(ws: Workspace, run_id: str, answers: dict) -> dict:
    """The agent's answer to a paused step. The plan is not its to accept: `checks` only comes from `approve`."""
    if "checks" in answers:
        raise ValueError("Only the researcher accepts the plan, with the buttons under your reply. End your turn.")
    return _resume(ws, run_id, answers)


def approve(ws: Workspace, run_id: str, checks: list[str]) -> dict:
    """The researcher's accepted plan (the chat's plan card)."""
    checks = [c.strip() for c in checks if c.strip()]
    if not checks:
        raise ValueError("The plan needs at least one check.")
    return _resume(ws, run_id, {"checks": checks})


def _resume(ws: Workspace, run_id: str, answers: dict) -> dict:
    if not re.fullmatch(r"[0-9a-f]{8,64}", run_id):
        raise ValueError("not a run id")
    folder = ws.dir / "reviews"
    folder.mkdir(exist_ok=True)
    return _aip(["resume", run_id, "--answers", "-"], json.dumps(answers), folder)
