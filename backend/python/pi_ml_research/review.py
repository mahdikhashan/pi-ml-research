"""Reviews and research tasks as AIP procedures (https://github.com/zach-blumenfeld/aip), used by the chat.

The `aip` command is a separate tool (it needs Python 3.14): `uv tool install agent-instruction-protocol`. It runs
each procedure under procedures/ step by step, pauses at each step the agent has to do, and records every run (`aip runs`)."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import unicodedata
from pathlib import Path

from . import citations, code_files, highlights
from .research import Workspace

PROCEDURES = Path(__file__).parent / "procedures"
ON_TOPIC = ("literature_review", "gap_to_opportunity", "disagreement_check", "method_comparison")
ON_PAPER = ("novelty_check", "baseline_audit", "citation_accuracy", "reproduce")
# what only the researcher may answer: each procedure's `approve` step produces one of these
APPROVALS = {"checks", "papers", "cells", "points", "selection", "claims", "experiments", "statements", "targets"}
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


def _paper(ws: Workspace, paper_id: str) -> tuple[str, Path]:
    """The research's paper, with its text written where a procedure's script can read it."""
    paper = ws.record(paper_id)
    if paper is None:
        raise KeyError(f"{paper_id} is not in this research; add it first")
    file = _folder(ws) / _file_name(paper_id)
    file.write_text(_text(ws, paper_id), encoding="utf-8")
    return paper.title, file


def _text(ws: Workspace, paper_id: str) -> str:
    """The paper's PDF text, else its abstract."""
    try:
        return _pdf_text(paper_id)
    except Exception:  # noqa: BLE001 - no PDF, or unreadable: a quote can still come from the abstract
        paper = ws.record(paper_id)
        return (paper.abstract if paper else None) or ""


def start(ws: Workspace, paper_id: str) -> dict:
    title, file = _paper(ws, paper_id)
    return _run(ws, "paper_review", {"paper_id": paper_id, "title": title, "paper_file": str(file)})


def start_procedure(ws: Workspace, procedure: str, topic: str = "", paper_id: str = "") -> dict:
    """Any procedure but the paper review: about one paper (review mode) or a topic (research mode)."""
    if procedure in ON_PAPER:
        if not paper_id:
            raise ValueError(f"{procedure} is about one paper: give its paper_id.")
        inputs = {"paper_id": paper_id, "title": _paper(ws, paper_id)[0]}
    elif procedure in ON_TOPIC:
        if not topic.strip():
            raise ValueError(f"{procedure} needs a topic.")
        inputs = {"topic": topic.strip()}
        if procedure == "literature_review":
            inputs["papers_dir"] = str(_folder(ws))
    else:
        raise ValueError(f"No procedure {procedure!r}: {', '.join((*ON_TOPIC, *ON_PAPER))}.")
    out = _run(ws, procedure, inputs)
    if paper_id and out.get("run_id"):
        (_folder(ws) / f"{out['run_id']}.paper").write_text(paper_id, encoding="utf-8")  # whose quotes to check
    return out


def _keep_texts(ws: Workspace, paper_ids: list) -> None:
    """The text of each paper the agent says is ready, for checking its quote."""
    for pid in map(str, paper_ids):
        if ws.record(pid) is None:
            raise ValueError(f"{pid} is not in this research; add it, or list it under `failed`.")
        _paper(ws, pid)


def _has(ws: Workspace, paper_id: str, quote) -> bool:
    """The quote is in the paper: line breaks, hyphenation and quote marks aside."""
    quote = _plain(str(quote or ""))
    return len(quote) >= 20 and quote in _plain(_text(ws, paper_id))


def _plain(text: str) -> str:
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", text)).casefold()


def _known(ws: Workspace, paper_id) -> str:
    """A paper named as evidence has to exist: in the research, the library or the literature corpus."""
    pid = str(paper_id or "")
    if not pid or (ws.record(pid) is None and citations.lookup(pid) is None):
        raise ValueError(f"No paper {pid!r}: name papers by the ids your search returned.")
    return pid


def _in_research(ws: Workspace, paper_id) -> str:
    pid = str(paper_id or "")
    if ws.record(pid) is None:
        raise ValueError(f"{pid or '(no id)'} is not in this research; add it first.")
    return pid


def _check_finding(ws: Workspace, run_id: str, finding: dict) -> dict:
    """What can be checked of one finding, by its shape: ids must exist (else the answer is refused), and each quote
    is marked found or not. The flags are written here, whatever the agent sent."""
    f = dict(finding)
    reviewed = _folder(ws) / f"{run_id}.paper"
    paper = reviewed.read_text(encoding="utf-8") if reviewed.exists() else ""
    if "searched" in f:  # gap to opportunity
        if not f.get("searched") or not f.get("evidence"):
            raise ValueError("A cell needs the searches you ran (`searched`) and the closest papers (`evidence`).")
        f["evidence"] = [_known(ws, p) for p in f["evidence"]]
    elif "paper_a" in f:  # disagreement check
        for side in ("a", "b"):
            f[f"quote_{side}_verified"] = _has(ws, _in_research(ws, f.get(f"paper_{side}")), f.get(f"quote_{side}"))
    elif "results" in f:  # method comparison
        pid = _in_research(ws, f.get("paper_id"))
        f["results"] = [{**r, "verified": _result_holds(pid, r)} for r in f["results"]]
    elif "prior" in f:  # novelty check
        for row in f["prior"]:
            _known(ws, row.get("paper_id"))
        f["quote_verified"] = _has(ws, paper, f.get("quote"))
    elif "missing" in f:  # baseline audit
        for row in f["missing"]:
            _known(ws, row.get("used_by"))
        f["quote_verified"] = _has(ws, paper, f.get("quote"))
    elif "files" in f:  # reproduce
        _written(ws, f.get("branch"), f["files"])
        f["quote_verified"] = _has(ws, paper, f.get("quote"))
    elif "cited_paper_id" in f:  # citation accuracy
        f["quote_verified"] = _has(ws, paper, f.get("quote"))
        cited = f.get("cited_paper_id")
        f["cited_quote_verified"] = bool(cited) and _has(ws, _in_research(ws, cited), f.get("cited_quote"))
    else:
        raise ValueError("`finding` does not have the keys this step asks for.")
    return f


def _written(ws: Workspace, branch, paths) -> None:
    """The files a reproduction says it wrote are on that branch."""
    if not isinstance(paths, list) or not paths:
        raise ValueError("`files` lists the paths you wrote with write_code.")
    there = code_files.files(ws, str(branch or ""))
    missing = [str(p) for p in paths if str(p) not in there]
    if missing:
        raise ValueError(f"Not on branch {branch}: {', '.join(missing)}. Write them with write_code first.")


def _result_holds(paper_id: str, result: dict) -> bool:
    """The quote is on that page and contains the number."""
    try:
        page = _plain(highlights.page_text(paper_id, int(result["page"]))["text"])
    except Exception:  # noqa: BLE001 - no PDF or no such page: the number stays unverified
        return False
    quote, value = str(result.get("quote") or ""), str(result.get("value") or "").strip()
    return len(_plain(quote)) >= 8 and _plain(quote) in page and bool(value) and value in quote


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
    if APPROVALS & answers.keys():
        raise ValueError("Only the researcher accepts the plan, with the buttons under your reply. End your turn.")
    if isinstance(answers.get("ready"), list):
        _keep_texts(ws, answers["ready"])
    if "finding" in answers:
        if not isinstance(answers["finding"], dict):
            raise ValueError("`finding` is an object.")
        answers = {**answers, "finding": _check_finding(ws, run_id, answers["finding"])}
    if "baseline" in answers:
        base = answers["baseline"]
        if not isinstance(base, dict) or not str(base.get("run") or "").strip():
            raise ValueError("`baseline` is an object with `branch`, `run` (the command) and `files`.")
        _written(ws, base.get("branch"), base.get("files"))
    if "section" in answers:
        _check_keys(ws, str(answers["section"]))
    out = _resume(ws, run_id, answers)
    for key in ("report", "section", "review"):  # the finished write-up is part of the research (and its GitHub copy)
        if isinstance(answers.get(key), str) and not out.get("error"):
            (ws.dir / "reports").mkdir(exist_ok=True)
            (ws.dir / "reports" / f"{run_id}.md").write_text(answers[key], encoding="utf-8")
    return out


def approve(ws: Workspace, run_id: str, key: str, items: list[str]) -> dict:
    """What the researcher accepted on the chat's plan card: a review's checks, the papers of a literature review, ..."""
    if key not in APPROVALS:
        raise ValueError(f"Nothing to accept called {key!r}.")
    items = [c.strip() for c in items if c.strip()]
    if not items:
        raise ValueError("The plan is empty.")
    return _resume(ws, run_id, {key: items})


def _resume(ws: Workspace, run_id: str, answers: dict) -> dict:
    if not re.fullmatch(r"[0-9a-f]{8,64}", run_id):
        raise ValueError("not a run id")
    return _aip(["resume", run_id, "--answers", "-"], json.dumps(answers), _folder(ws))
