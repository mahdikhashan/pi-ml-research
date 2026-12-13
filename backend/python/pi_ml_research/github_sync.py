"""Publish a research to a private GitHub repository of its own, when the researcher presses Push (issue #101).

Each research branch is a git branch holding its metadata and code; its methods, datasets, evals, questions and the
research's reports are tags. PDFs, chats, attachments and keys are never written. Uses the signed-in `gh`; history
is only added to, never forced, and only the files listed in `.pmr/manifest.json` are ever rewritten."""
from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

from . import citations, code_files
from .research import Workspace

MANIFEST = ".pmr/manifest.json"
ITEMS = ("methods", "datasets", "evals", "questions")


def _exe(name: str) -> str:
    # a packaged app starts without the shell's PATH
    exe = shutil.which(name) or next((p for p in (f"/opt/homebrew/bin/{name}", f"/usr/local/bin/{name}") if Path(p).exists()), None)
    if not exe:
        raise ValueError(f"Syncing needs the `{name}` command. Install it, run `gh auth login`, then try again.")
    return exe


def _run(args: list[str], cwd: Path | None = None, check: bool = True) -> subprocess.CompletedProcess:
    try:
        p = subprocess.run(args, cwd=cwd, capture_output=True, text=True, timeout=180)
    except subprocess.TimeoutExpired:
        raise ValueError(f"{Path(args[0]).name} did not finish in time")
    if check and p.returncode:
        raise ValueError((p.stderr or p.stdout).strip()[-600:])
    return p


def _git(cwd: Path, *args: str, check: bool = True) -> subprocess.CompletedProcess:
    # git signs in through gh, so no token is read or stored here
    helper = ["-c", "credential.helper=", "-c", f"credential.helper=!{_exe('gh')} auth git-credential"]
    return _run([_exe("git"), *helper, *args], cwd, check)


def repo_name(ws: Workspace) -> str:
    return (ws.meta.extensions.get("github") or {}).get("repo") or f"pmr-{ws.slug}"


def _remote(ws: Workspace) -> str:
    """The clone URL of the research's repository, creating it (private) the first time."""
    gh, name = _exe("gh"), repo_name(ws)
    ours = "github" in ws.meta.extensions
    seen = _run([gh, "repo", "view", name, "--json", "url,visibility,isEmpty,nameWithOwner"], check=False)
    if seen.returncode:
        if "Could not resolve" not in seen.stderr:
            raise ValueError(seen.stderr.strip()[-600:])
        _run([gh, "repo", "create", name, "--private", "--description", f"Research: {ws.meta.name}"])
        seen = _run([gh, "repo", "view", name, "--json", "url,visibility,isEmpty,nameWithOwner"])
        ours = True
    info = json.loads(seen.stdout)
    if info["visibility"] != "PRIVATE":
        raise ValueError(f"{info['nameWithOwner']} is not private, so nothing was pushed. Make it private to sync.")
    if not ours and not info["isEmpty"]:
        raise ValueError(f"{info['nameWithOwner']} already exists and was not made for this research, so nothing was pushed.")
    ws.meta.extensions["github"] = {"repo": info["nameWithOwner"], "url": info["url"]}
    (ws.dir / "research.json").write_text(ws.meta.model_dump_json(indent=2))
    return info["url"] + ".git"


def _slug(text: str) -> str:
    return re.sub(r"[^\w-]+", "-", str(text)).strip("-")[:60] or "item"


def _branches(ws: Workspace) -> list[str]:
    t = ws.traj
    return ["main"] + [b for b in t.branches if b != "main" and not t.branches[b].get("archived")]


def _git_name(branch: str) -> str:
    return "/".join(_slug(part) for part in branch.split("/"))


def _reports(ws: Workspace) -> dict[str, str]:
    folder = ws.dir / "reports"
    return {f.name: f.read_text(encoding="utf-8") for f in sorted(folder.glob("*.md"))} if folder.exists() else {}


def _dump(data) -> str:
    return json.dumps(data, indent=1, ensure_ascii=False, default=str) + "\n"


def export(ws: Workspace, branch: str) -> tuple[dict[str, str], dict[str, str]]:
    """(files, tags) of a branch: path -> content, and tag name -> its message."""
    t = ws.traj
    head = t.head(branch)
    state = t.state_at(head)
    removed = set(state["removed"])
    papers = []
    for pid in state["papers"]:
        p = None if pid in removed else ws.record(pid)
        if p:
            papers.append({"id": pid, "title": p.title, "authors": p.authors, "year": p.year, "venue": p.venue, "urls": p.urls})
    mine = t.ancestors(head)
    steps = [{k: s.get(k) for k in ("id", "parents", "branch", "kind", "title", "author", "at")} for s in t.steps if s["id"] in mine]
    wanted = set(state["opportunities"])
    opportunities = [o.model_dump(by_alias=True) for o in ws.opportunities if o.id in wanted]
    cites = citations.load(ws)
    files = {
        "README.md": f"# {ws.meta.name}\n\nBranch `{branch}`: {t.branch_title(branch)}\n\n{len(papers)} papers. "
                     "Written by pi-ml-research; papers are listed, their PDFs are not included.\n",
        "papers.json": _dump(papers),
        "trajectory.json": _dump(steps),
        "opportunities.json": _dump(opportunities),
        **{f"{kind}.json": _dump(state[kind]) for kind in ITEMS},
    }
    if cites:
        files["references.bib"] = "\n\n".join(citations._bibtex(e) for e in cites) + "\n"
    for path, payload in code_files.files(ws, branch).items():
        files[f"code/{path}"] = payload["content"]
    for name, text in _reports(ws).items():
        files[f"reports/{name}"] = text
    tags = {}
    for kind in ITEMS:
        for key, item in state[kind].items():
            tags[f"{kind[:-1]}/{_slug(key)}"] = str(item.get("name") or item.get("question") or key)
    for name in _reports(ws):
        tags[f"report/{_slug(name[:-3])}"] = "Report"
    return files, tags


def preview(ws: Workspace) -> dict:
    """What a push would publish; nothing leaves the machine."""
    branches, tags, paths = [], {}, set()
    for b in _branches(ws):
        files, found = export(ws, b)
        branches.append(_git_name(b))
        tags = {**found, **tags}
        paths |= set(files)
    info = ws.meta.extensions.get("github") or {}
    return {"repo": repo_name(ws), "url": info.get("url"), "private": True, "branches": branches,
            "tags": sorted(tags), "files": sorted(paths)}


def _checkout(clone: Path, branch: str) -> None:
    if not _git(clone, "rev-parse", "--verify", "-q", f"origin/{branch}", check=False).returncode:
        _git(clone, "checkout", "-q", "-B", branch, f"origin/{branch}")
    elif branch == "main" or _git(clone, "rev-parse", "--verify", "-q", "main", check=False).returncode:
        _git(clone, "checkout", "-q", "--orphan", branch) if branch == "main" else _git(clone, "checkout", "-q", "-B", branch)
    else:
        _git(clone, "checkout", "-q", "-B", branch, "main")


def _write(clone: Path, files: dict[str, str]) -> None:
    """Replace the files of the last sync (and only those) with these."""
    manifest = clone / MANIFEST
    for path in json.loads(manifest.read_text()) if manifest.exists() else []:
        (clone / code_files.check_managed(path)).unlink(missing_ok=True)
    for path, text in files.items():
        target = clone / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
    manifest.parent.mkdir(exist_ok=True)
    manifest.write_text(_dump(sorted(files)))


def sync(ws: Workspace) -> dict:
    """Commit each research branch and push it with the tags. Returns where it went and what changed."""
    with ws.lock:
        url = _remote(ws)
        clone = ws.dir / "github"
        shutil.rmtree(clone, ignore_errors=True)  # a fresh clone: GitHub holds the history
        _git(ws.dir, "clone", "-q", url, str(clone))
        if _git(clone, "config", "user.email", check=False).returncode:
            _git(clone, "config", "user.name", "pi-ml-research")
            _git(clone, "config", "user.email", "pi-ml-research@localhost")
        have = set(_git(clone, "tag").stdout.split())
        changed, tagged = [], []
        for branch in _branches(ws):
            name = _git_name(branch)
            files, tags = export(ws, branch)
            _checkout(clone, name)
            _write(clone, files)
            _git(clone, "add", "-A")
            if _git(clone, "diff", "--cached", "--quiet", check=False).returncode:
                _git(clone, "commit", "-qm", f"Sync {branch} from pi-ml-research")
                changed.append(name)
            if not _git(clone, "rev-parse", "--verify", "-q", "HEAD", check=False).returncode:
                _git(clone, "push", "-q", "origin", f"HEAD:refs/heads/{name}")
                for tag, message in tags.items():
                    if tag not in have:  # a tag stays where it was first made
                        _git(clone, "tag", "-a", tag, "-m", message)
                        have.add(tag)
                        tagged.append(tag)
        if tagged:
            _git(clone, "push", "-q", "origin", *[f"refs/tags/{t}" for t in tagged])
        return {**ws.meta.extensions["github"], "changed": changed, "tags": tagged}
