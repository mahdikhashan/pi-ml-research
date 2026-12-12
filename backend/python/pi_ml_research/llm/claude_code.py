"""The Claude Code CLI on this machine: where it is, its version and login, and the environment to run it.

No model calls happen here. Every model call goes through the pi service (llm/pi.py), whose
`claude-code` provider runs the CLI; this module only finds the binary (an app started from Finder has
a minimal PATH) and reports its status for Settings → Providers (`claude --version`, `claude auth status`).
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from functools import lru_cache
from pathlib import Path

from .base import LLMError

MIN_VERSION = (2, 0, 0)
EXTRA_PATHS = [
    str(Path.home() / ".local" / "bin"),
    str(Path.home() / ".claude" / "local"),
    str(Path.home() / ".opencode" / "bin"),  # OpenCode CLI (opencode-pi package)
    "/opt/homebrew/bin",
    "/usr/local/bin",
]


def cli_env() -> dict[str, str]:
    env = dict(os.environ)
    parts = env.get("PATH", "").split(os.pathsep)
    env["PATH"] = os.pathsep.join(parts + [p for p in EXTRA_PATHS if p not in parts])
    return env


@lru_cache(maxsize=1)
def find_claude() -> str:
    found = shutil.which("claude", path=cli_env()["PATH"])
    if not found:
        raise LLMError("Claude Code CLI not found. Install it from https://claude.com/claude-code and sign in.")
    return found


@lru_cache(maxsize=1)
def claude_version() -> tuple[int, ...]:
    out = subprocess.run([find_claude(), "--version"], capture_output=True, text=True, env=cli_env(), timeout=30)
    m = re.search(r"(\d+)\.(\d+)\.(\d+)", out.stdout)
    if not m:
        raise LLMError(f"Could not read the Claude Code version: {out.stdout or out.stderr}")
    v = tuple(int(x) for x in m.groups())
    if v < MIN_VERSION:
        raise LLMError(f"Claude Code {'.'.join(map(str, v))} is too old; need {'.'.join(map(str, MIN_VERSION))}+.")
    return v


def claude_status(refresh: bool = False) -> dict:
    """Installation, version and login of the Claude Code CLI, for Settings → Providers.

    Login comes from `claude auth status` (local, no model call). Only non-secret fields are returned.
    """
    if refresh:
        find_claude.cache_clear()
        claude_version.cache_clear()
    out: dict = {"installed": False, "min_version": ".".join(map(str, MIN_VERSION))}
    try:
        path = find_claude()
    except LLMError as e:
        out["error"] = str(e)
        return out
    out.update(installed=True, path=path)
    try:
        v = subprocess.run([path, "--version"], capture_output=True, text=True, env=cli_env(), timeout=30)
        m = re.search(r"(\d+)\.(\d+)\.(\d+)", v.stdout)
        if m:
            ver = tuple(int(x) for x in m.groups())
            out["version"] = ".".join(map(str, ver))
            out["meets_minimum"] = ver >= MIN_VERSION
    except Exception as e:  # noqa: BLE001
        out["error"] = f"Could not run claude --version: {e}"
        return out
    try:
        a = subprocess.run([path, "auth", "status"], capture_output=True, text=True, env=cli_env(), timeout=15)
        info = json.loads(a.stdout)
        out["auth"] = {
            "logged_in": bool(info.get("loggedIn")),
            "method": info.get("authMethod"),
            "email": info.get("email"),
            "plan": info.get("subscriptionType") or info.get("planTier"),
        }
    except Exception:  # noqa: BLE001 — older CLIs have no `auth status`: installation and version only
        out["auth"] = None
    return out
