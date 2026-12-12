"""User settings, stored as JSON in the data directory.

New fields must be optional with defaults, so older settings.json files keep loading.
"""
from __future__ import annotations

import json
from typing import Any

from pydantic import BaseModel, Field, model_validator

from .paths import data_dir

NEURIPS_MCP_NAME = "neurips-2026"
# Today's arXiv papers (arxivsignals.io), from this repository's mcps/arxivsignals.
ARXIVSIGNALS_MCP_NAME = "arxivsignals"
ARXIVSIGNALS_MCP_COMMAND = [
    "uvx",
    "--from",
    "git+https://github.com/mahdikhashan/pi-ml-research#subdirectory=mcps/arxivsignals",
    "arxivsignals-mcp",
]
# One MCP server per venue OpenPapers covers (mcps/openpapers): openpapers-icml, openpapers-acl, ... They are added
# turned off: 22 servers at once would put about 130 tools in front of the model. A venue is switched on in Settings.
OPENPAPERS_VENUES = [
    "neurips", "icml", "iclr", "aaai", "cvpr", "colt", "uai", "jmlr", "aistats", "ijcai", "acl",
    "emnlp", "naacl", "iccv", "eccv", "tacl", "eacl", "coling", "colm", "corl", "aamas", "ecai",
]
OPENPAPERS_MCP_COMMAND = [
    "uvx",
    "--from",
    "git+https://github.com/mahdikhashan/pi-ml-research#subdirectory=mcps/openpapers",
]
OPENPAPERS_MCP_SERVERS = {f"openpapers-{v}": [*OPENPAPERS_MCP_COMMAND, f"openpapers-{v}"] for v in OPENPAPERS_VENUES}
# MCP servers added by default (besides neurips-2026, which older settings already carry), each once:
# a server the user removed is not added again (tracked in extensions["mcp_defaults_added"]).
DEFAULT_MCP_SERVERS = {ARXIVSIGNALS_MCP_NAME: ARXIVSIGNALS_MCP_COMMAND, **OPENPAPERS_MCP_SERVERS}
# OpenReview's own MCP server (how to use openreview-py), from our fork, pinned to a reviewed commit so an
# upstream change never runs by itself. It has no licence file: we run it, we do not ship its code.
OPENREVIEW_MCP_NAME = "openreview"
OPENREVIEW_MCP_COMMAND = [
    "uvx",
    "--from",
    "git+https://github.com/mahdikhashan/openreview-mcp@bfd0686467f30efc3a56cd1e4622031a1cee2731",
    "openreview-mcp",
]
DEFAULT_MCP_SERVERS[OPENREVIEW_MCP_NAME] = OPENREVIEW_MCP_COMMAND
# potentialpaper.com's papers, reviews and scores, from this repository's mcps/potentialpaper.
POTENTIALPAPER_MCP_NAME = "potentialpaper"
DEFAULT_MCP_SERVERS[POTENTIALPAPER_MCP_NAME] = [
    "uvx",
    "--from",
    "git+https://github.com/mahdikhashan/pi-ml-research#subdirectory=mcps/potentialpaper",
    "potentialpaper-mcp",
]
# Default servers that start turned off.
DEFAULT_MCP_DISABLED = {*OPENPAPERS_MCP_SERVERS, OPENREVIEW_MCP_NAME, POTENTIALPAPER_MCP_NAME}
NEURIPS_MCP_COMMAND = [
    "uvx",
    "--from",
    "git+https://github.com/mahdikhashan/neurips-2026-mcp-server",
    "neurips-2026-mcp",
]


class ModelRef(BaseModel):
    """A model through the pi service: a pi-ai provider id and a model id within it."""

    provider: str = "claude-code"
    id: str

    @property
    def label(self) -> str:
        """For records: the bare id under claude-code (as before), else provider/id."""
        return self.id if self.provider == "claude-code" else f"{self.provider}/{self.id}"


# A role's model is a ModelRef, or a plain model id (the older form) meaning provider claude-code.
RoleModel = str | ModelRef


class ModelSettings(BaseModel):
    extractor: RoleModel = "sonnet"
    auditor: RoleModel = "haiku"
    namer: RoleModel = "haiku"
    synthesizer: RoleModel = "sonnet"
    verifier: RoleModel = "haiku"  # a different model than the synthesizer: a second judge
    strategist: RoleModel = "sonnet"
    enricher: RoleModel = "haiku"  # literature corpus enrichment (retrieval/enrich.py): cheap, run per paper
    chat: str = "sonnet"  # the chat's provider is `chat_provider`

    def ref(self, role: str) -> ModelRef:
        m = getattr(self, role)
        return m if isinstance(m, ModelRef) else ModelRef(provider="claude-code", id=m)


class McpServer(BaseModel):
    """An MCP server attached to the chat agent (stdio)."""

    name: str
    command: str
    args: list[str] = Field(default_factory=list)
    env: dict[str, str] = Field(default_factory=dict)
    enabled: bool = True
    # What the server offers, one line. The chat agent reads it to decide whether to turn a switched-off server on.
    description: str = ""


def describe_mcp(server: McpServer) -> str:
    """The server's own description, else a built-in one for the servers added by default."""
    if server.description:
        return server.description
    if server.name.startswith("openpapers-"):
        venue = server.name.removeprefix("openpapers-").upper()
        return f"{venue} conference/journal papers from OpenPapers: search them and read their records."
    if server.name == NEURIPS_MCP_NAME:
        return "NeurIPS 2026 papers, the research questions they ask, and checked answers."
    if server.name == OPENREVIEW_MCP_NAME:
        return "OpenReview's API for Python (openreview-py): find methods, their signatures and real examples."
    if server.name == POTENTIALPAPER_MCP_NAME:
        return "potentialpaper.com: venue submissions, their peer reviews, decisions and review score distributions."
    if server.name == ARXIVSIGNALS_MCP_NAME:
        return "arxivsignals.io's daily arXiv feed: today's new papers, categorised and searchable."
    return ""


class Settings(BaseModel):
    models: ModelSettings = Field(default_factory=ModelSettings)
    # Chat model: any pi-ai provider id. "claude-code" runs the Claude Code CLI (models: sonnet, opus,
    # haiku); e.g. "anthropic" with models.chat = "claude-sonnet-4-5" uses an API key instead
    # (Settings → Providers; kept in the macOS Keychain by the app, never in this file).
    chat_provider: str = "claude-code"
    # Pipeline model calls (pi-subagents children) running at once in the pi service.
    pi_concurrency: int = 4
    # pi packages shipped with the app (Settings → Packages): id -> on. Missing means the package default.
    pi_packages: dict[str, bool] = Field(default_factory=dict)
    # Thinking level for the chat model (pi's thinkingLevel): off, minimal, low, medium, high, xhigh, max.
    chat_reasoning: str = "off"
    # Provider switches: provider id -> offered as a chat provider. Missing means on.
    providers: dict[str, bool] = Field(default_factory=dict)
    # Prompt override switches: segment path -> enabled (an override applies only when on).
    prompts: dict[str, bool] = Field(default_factory=dict)
    min_papers_per_question: int = 2
    question_distance_threshold: float = 0.35  # cosine distance for merging problem statements
    entity_link_auto: float = 0.95  # similarity above which entities link without the auditor
    entity_link_floor: float = 0.82  # below this a new entity is created without the auditor
    ingest_concurrency: int = 3
    # Author of the researcher's own trajectory steps and annotations.
    user_name: str = "you"
    # MCP servers for the chat agent. None (older files) is filled from neurips_mcp/neurips_mcp_command.
    mcp_servers: list[McpServer] | None = None
    # May the chat agent start a switched-off MCP server by itself (which downloads it the first time)?
    # Off: it suggests the server, and starts it for one reply only after the researcher agrees.
    mcp_auto_on: bool = False
    # Tools the chat agent must not have (research tool names, or <server>_<tool> for MCP tools).
    disabled_tools: list[str] = Field(default_factory=list)
    # Deprecated: read once into mcp_servers; kept so older files and readers keep working.
    neurips_mcp: bool = True
    neurips_mcp_command: list[str] = Field(default_factory=lambda: list(NEURIPS_MCP_COMMAND))
    extensions: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _migrate_mcp(self) -> "Settings":
        if self.mcp_servers is None:
            cmd = self.neurips_mcp_command or NEURIPS_MCP_COMMAND
            self.mcp_servers = [McpServer(name=NEURIPS_MCP_NAME, command=cmd[0], args=cmd[1:], enabled=self.neurips_mcp)]
        added = list(self.extensions.get("mcp_defaults_added") or [])
        for name, cmd in DEFAULT_MCP_SERVERS.items():
            if name in added:
                continue
            if not any(m.name == name for m in self.mcp_servers):
                self.mcp_servers.append(McpServer(name=name, command=cmd[0], args=cmd[1:], enabled=name not in DEFAULT_MCP_DISABLED))
            added.append(name)
        self.extensions = {**self.extensions, "mcp_defaults_added": added}
        # Keep the old fields in step for readers of the old shape.
        neurips = next((m for m in self.mcp_servers if m.name == NEURIPS_MCP_NAME), None)
        self.neurips_mcp = bool(neurips and neurips.enabled)
        if neurips:
            self.neurips_mcp_command = [neurips.command, *neurips.args]
        return self

    def provider_enabled(self, provider: str) -> bool:
        return self.providers.get(provider, True)


def _path():
    return data_dir() / "settings.json"


def load_settings() -> Settings:
    p = _path()
    if p.exists():
        try:
            return Settings.model_validate_json(p.read_text())
        except Exception:
            pass
    return Settings()


def save_settings(s: Settings) -> None:
    _path().write_text(json.dumps(s.model_dump(), indent=2))
