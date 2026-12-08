"""User settings, stored as JSON in the data directory.

New fields must be optional with defaults, so older settings.json files keep loading.
"""
from __future__ import annotations

import json
from typing import Any

from pydantic import BaseModel, Field, model_validator

from .paths import data_dir

NEURIPS_MCP_NAME = "neurips-2026"
NEURIPS_MCP_COMMAND = [
    "uvx",
    "--from",
    "git+https://github.com/mahdikhashan/neurips-2026-mcp-server",
    "neurips-2026-mcp",
]


class ModelSettings(BaseModel):
    extractor: str = "sonnet"
    auditor: str = "haiku"
    namer: str = "haiku"
    synthesizer: str = "sonnet"
    verifier: str = "haiku"  # a different model than the synthesizer: a second judge
    strategist: str = "sonnet"
    chat: str = "sonnet"


class McpServer(BaseModel):
    """An MCP server attached to the chat agent (stdio)."""

    name: str
    command: str
    args: list[str] = Field(default_factory=list)
    env: dict[str, str] = Field(default_factory=dict)
    enabled: bool = True


class Settings(BaseModel):
    models: ModelSettings = Field(default_factory=ModelSettings)
    # Chat model: any pi-ai provider id. "claude-code" runs the Claude Code CLI (models: sonnet, opus,
    # haiku); e.g. "anthropic" with models.chat = "claude-sonnet-4-5" uses an API key instead
    # (Settings → Providers; kept in the macOS Keychain by the app, never in this file).
    chat_provider: str = "claude-code"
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
    # Deprecated: read once into mcp_servers; kept so older files and readers keep working.
    neurips_mcp: bool = True
    neurips_mcp_command: list[str] = Field(default_factory=lambda: list(NEURIPS_MCP_COMMAND))
    extensions: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _migrate_mcp(self) -> "Settings":
        if self.mcp_servers is None:
            cmd = self.neurips_mcp_command or NEURIPS_MCP_COMMAND
            self.mcp_servers = [McpServer(name=NEURIPS_MCP_NAME, command=cmd[0], args=cmd[1:], enabled=self.neurips_mcp)]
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
