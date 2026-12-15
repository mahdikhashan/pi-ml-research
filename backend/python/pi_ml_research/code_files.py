"""Code written into a research branch (the chat's /implement). Each file is a `code_written` step, so it belongs to
its branch and its history; a copy is kept under `<research>/code/<branch>/` to open. The app never runs it."""
from __future__ import annotations

import difflib
import re
from pathlib import PurePosixPath

from .research import Workspace

SUFFIXES = (".py", ".md", ".txt", ".toml")
MAX_SIZE = 100_000


def folder_name(branch: str) -> str:
    return re.sub(r"[^\w.-]+", "_", branch)


def check_path(path: str) -> str:
    p = PurePosixPath(path.strip())
    parts = p.parts
    if not parts or p.is_absolute() or any(x in ("..", ".git", ".pmr") or "\\" in x for x in parts) or p.suffix not in SUFFIXES:
        raise ValueError(f"Bad path {path}: give a relative path ending in {', '.join(SUFFIXES)}, inside the branch's folder.")
    return str(p)


def check_managed(path: str) -> str:
    """A path from a repository's manifest: it must stay inside the clone."""
    p = PurePosixPath(path)
    if p.is_absolute() or any(x in ("..", ".git") for x in p.parts) or not p.parts:
        raise ValueError(f"Bad path in the repository's manifest: {path}")
    return str(p)


def files(ws: Workspace, branch: str) -> dict[str, dict]:
    """path -> the newest version of each file on the branch."""
    t = ws.traj
    if not t.has_branch(branch):
        raise KeyError(f"no branch {branch!r}")
    mine = t.ancestors(t.head(branch))
    out: dict[str, dict] = {}
    for s in t.steps:
        if s["id"] in mine and s["kind"] == "code_written":
            out[s["payload"]["path"]] = s["payload"]
        elif s["id"] in mine and s["kind"] == "code_removed":
            out.pop(s["payload"]["path"], None)
    return out


def diff(ws: Workspace, step_id: str) -> dict:
    """What a code step changed: the file before and after it, and the changed stretches with three lines around them."""
    t = ws.traj
    step = t.by_id.get(step_id)
    if not step or step["kind"] not in ("code_written", "code_removed"):
        raise KeyError(f"no code step {step_id!r}")
    path = step["payload"]["path"]
    earlier = t.ancestors(step_id) - {step_id}
    before = None
    for s in t.steps:
        if s["id"] in earlier and s["kind"] in ("code_written", "code_removed") and s["payload"]["path"] == path:
            before = s["payload"].get("content")  # none after a removal: the file is new again
    after = step["payload"].get("content") if step["kind"] == "code_written" else None
    old, new = (before or "").splitlines(), (after or "").splitlines()
    hunks = [list(map(list, group)) for group in difflib.SequenceMatcher(None, old, new, autojunk=False).get_grouped_opcodes(3)]
    return {"path": path, "new_file": before is None, "removed": after is None, "before": before or "", "after": after or "", "hunks": hunks}


def write(ws: Workspace, path: str, content: str, paper_id: str = "", note: str = "") -> dict:
    t = ws.traj
    branch = t.head_name
    if branch == "main":
        raise ValueError("Code goes on its own branch: create one first (create_branch).")
    path = check_path(path)
    if len(content.encode()) > MAX_SIZE:
        raise ValueError(f"{path} is over {MAX_SIZE // 1000} kB")
    target = ws.dir / "code" / folder_name(branch) / path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8")
    step = t.append({"type": "code_written", "path": path, "content": content, "paper_id": paper_id, "note": note})
    # No disk path in the reply: the agent took it for a URL to fetch. read_code takes the relative path.
    return {"branch": branch, "path": path, "step": step["id"]}


def edit(ws: Workspace, path: str, old: str, new: str) -> dict:
    """Replace one passage of a file on the checked-out branch: a new version of it, as a `code_written` step."""
    path = check_path(path)
    found = files(ws, ws.traj.head_name)
    if path not in found:
        raise ValueError(f"no file {path!r} on branch {ws.traj.head_name!r}; files: {', '.join(found) or 'none'}")
    content = found[path]["content"]
    count = content.count(old) if old else 0
    if count != 1:
        raise ValueError(f"`old` is in {path} {count} times; it must be there exactly once. Copy it from read_code, with more lines around it if needed.")
    at = content[: content.index(old)].count("\n") + 1
    out = write(ws, path, content.replace(old, new), found[path].get("paper_id", ""), found[path].get("note", ""))
    return {**out, "start_line": at, "end_line": at + new.rstrip("\n").count("\n")}


def delete(ws: Workspace, path: str) -> dict:
    """Remove a file from the checked-out branch, as a `code_removed` step: earlier steps still hold its content."""
    t = ws.traj
    branch = t.head_name
    if branch == "main":
        raise ValueError("Code is on its own branch: switch to it first (checkout_branch).")
    path = check_path(path)
    found = files(ws, branch)
    if path not in found:
        raise ValueError(f"no file {path!r} on branch {branch!r}; files: {', '.join(found) or 'none'}")
    (ws.dir / "code" / folder_name(branch) / path).unlink(missing_ok=True)
    step = t.append({"type": "code_removed", "path": path})
    return {"branch": branch, "path": path, "step": step["id"]}
