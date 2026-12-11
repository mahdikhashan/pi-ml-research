"""Prompt composition from Markdown fragments, with user overrides.

Layout (see docs/prompts.md):
    prompts/system.md                 shared base: what the harness is for
    prompts/<agent>/NN-name.md        the agent's own doctrine, sorted by filename
    prompts/shared/NN-name.md         appended to every agent (voice, accuracy, ids, formatting)

Composition for an agent: system.md -> <agent>/ fragments -> shared/ fragments. Each part is
trimmed, empty parts are dropped, and parts are joined with a horizontal rule.

An override file at <data>/prompts/<same path> applies only when its switch in settings.prompts
is on. File presence alone changes nothing, so a user can keep an edit and flip back to compare.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

from .paths import PROMPTS_DIR, prompt_overrides_dir
from .settings import load_settings

FRAGMENT_RE = re.compile(r"^\d+-[\w.-]+\.md$")
SEPARATOR = "\n\n---\n\n"
AGENTS = ("extractor", "auditor", "namer", "synthesizer", "verifier", "strategist", "chat", "chat-review", "chat-research")
CHAT_MODES = ("review", "research")


@dataclass
class Segment:
    path: str  # e.g. "extractor/10-fields.md"
    agent: str  # owning directory or "base"
    source: str
    override: str | None
    enabled: bool

    @property
    def effective(self) -> str:
        if self.enabled and self.override is not None:
            return self.override
        return self.source


def _fragments(directory: str) -> list[str]:
    d = PROMPTS_DIR / directory
    if not d.is_dir():
        return []
    return sorted(f.name for f in d.iterdir() if FRAGMENT_RE.match(f.name))


def _dirs(agent: str, mode: str | None) -> list[str]:
    """The fragment directories of an agent. The chat adds its mode's directory: chat, then chat-review or chat-research."""
    if agent == "chat":
        return ["chat", f"chat-{mode if mode in CHAT_MODES else 'research'}"]
    return [agent]


def list_segments(agent: str | None = None, mode: str | None = None) -> list[Segment]:
    """All segments (agent=None) or the composition list for one agent (for the chat: in one mode), in order."""
    switches = load_settings().prompts
    paths: list[tuple[str, str]] = [("system.md", "base")]
    agents = _dirs(agent, mode) if agent else list(AGENTS)
    for a in agents:
        paths += [(f"{a}/{f}", a) for f in _fragments(a)]
    paths += [(f"shared/{f}", "shared") for f in _fragments("shared")]
    out = []
    odir = prompt_overrides_dir()
    for p, owner in paths:
        src = (PROMPTS_DIR / p).read_text(encoding="utf-8")
        op = odir / p
        override = op.read_text(encoding="utf-8") if op.exists() else None
        out.append(Segment(p, owner, src, override, bool(switches.get(p))))
    return out


def compose(agent: str, mode: str | None = None) -> str:
    """The system prompt of an agent. For the chat, `mode` ("review" or "research", default research) picks the mode's fragments."""
    if agent not in AGENTS:
        raise ValueError(f"unknown agent {agent!r}")
    parts = [s.effective.strip() for s in list_segments(agent, mode)]
    return SEPARATOR.join(p for p in parts if p)


def write_override(path: str, text: str) -> None:
    if not _valid(path):
        raise ValueError(f"invalid segment path {path!r}")
    target = prompt_overrides_dir() / path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text, encoding="utf-8")


def delete_override(path: str) -> None:
    if _valid(path):
        (prompt_overrides_dir() / path).unlink(missing_ok=True)


def _valid(path: str) -> bool:
    if path == "system.md":
        return True
    parts = path.split("/")
    return len(parts) == 2 and (parts[0] in AGENTS or parts[0] == "shared") and bool(FRAGMENT_RE.match(parts[1]))
