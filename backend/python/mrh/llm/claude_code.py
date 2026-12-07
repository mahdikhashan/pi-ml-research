"""Claude Code CLI backend: `claude -p` with structured output, and the launcher shared by chat.

The launcher finds the binary (an app started from Finder has a minimal PATH), checks the
minimum version, and builds the environment. Structured calls run with no built-in tools,
no user MCP servers and no session persistence.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from functools import lru_cache
from pathlib import Path

from pydantic import BaseModel

from ..paths import data_dir
from ..prompting import compose
from ..schema import inline_schema
from .base import CallMeta, LLMError, ToolAccess

MIN_VERSION = (2, 0, 0)
EXTRA_PATHS = [
    str(Path.home() / ".local" / "bin"),
    str(Path.home() / ".claude" / "local"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
]


def cli_env() -> dict[str, str]:
    env = dict(os.environ)
    parts = env.get("PATH", "").split(":")
    env["PATH"] = ":".join(parts + [p for p in EXTRA_PATHS if p not in parts])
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


def run_dir() -> Path:
    d = data_dir() / "run"
    d.mkdir(exist_ok=True)
    return d


class ClaudeCodeBackend:
    name = "claude-code-cli"

    def __init__(self, timeout_s: int = 900):
        self.timeout_s = timeout_s

    def complete_json(
        self,
        agent: str,
        content: str,
        schema: type[BaseModel],
        model: str,
        tools: ToolAccess | None = None,
    ) -> tuple[dict, CallMeta]:
        claude_version()
        args = [
            find_claude(),
            "-p",
            "--output-format", "json",
            "--json-schema", json.dumps(inline_schema(schema)),
            "--model", model,
            "--system-prompt", compose(agent),
            "--no-session-persistence",
            "--strict-mcp-config",
        ]
        if tools and tools.mcp_config:
            args += ["--mcp-config", tools.mcp_config, "--tools", "", "--allowedTools", ",".join(tools.allowed)]
        else:
            args += ["--tools", ""]
        try:
            proc = subprocess.run(
                args, input=content, capture_output=True, text=True, env=cli_env(), cwd=run_dir(), timeout=self.timeout_s
            )
        except subprocess.TimeoutExpired as e:
            raise LLMError(f"{agent}: Claude Code timed out after {self.timeout_s}s") from e
        try:
            out = json.loads(proc.stdout)
        except json.JSONDecodeError as e:
            raise LLMError(f"{agent}: unreadable CLI output: {(proc.stderr or proc.stdout)[:500]}") from e
        if out.get("is_error") or out.get("subtype") != "success":
            raise LLMError(f"{agent}: {out.get('subtype')}: {str(out.get('result'))[:500]}")
        data = out.get("structured_output")
        if data is None:
            try:
                data = json.loads(out.get("result") or "")
            except json.JSONDecodeError as e:
                raise LLMError(f"{agent}: no structured output") from e
        meta = CallMeta(self.name, model, out.get("total_cost_usd"), out.get("duration_ms"))
        return data, meta


@lru_cache(maxsize=1)
def default_backend() -> ClaudeCodeBackend:
    return ClaudeCodeBackend()
