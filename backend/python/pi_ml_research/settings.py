"""User settings, stored as JSON in the data directory."""
from __future__ import annotations

import json
from typing import Any

from pydantic import BaseModel, Field

from .paths import data_dir


class ModelSettings(BaseModel):
    extractor: str = "sonnet"
    auditor: str = "haiku"
    namer: str = "haiku"
    synthesizer: str = "sonnet"
    verifier: str = "haiku"  # a different model than the synthesizer: a second judge
    strategist: str = "sonnet"
    chat: str = "sonnet"


class Settings(BaseModel):
    models: ModelSettings = Field(default_factory=ModelSettings)
    # Chat model: any pi-ai provider id. "claude-code" runs the Claude Code CLI (models: sonnet, opus,
    # haiku); e.g. "anthropic" with models.chat = "claude-sonnet-4-5" uses ANTHROPIC_API_KEY instead.
    chat_provider: str = "claude-code"
    # Prompt override switches: segment path -> enabled (an override applies only when on).
    prompts: dict[str, bool] = Field(default_factory=dict)
    min_papers_per_question: int = 2
    question_distance_threshold: float = 0.35  # cosine distance for merging problem statements
    entity_link_auto: float = 0.95  # similarity above which entities link without the auditor
    entity_link_floor: float = 0.82  # below this a new entity is created without the auditor
    ingest_concurrency: int = 3
    neurips_mcp: bool = True
    neurips_mcp_command: list[str] = Field(
        default_factory=lambda: [
            "uvx",
            "--from",
            "git+https://github.com/mahdikhashan/neurips-2026-mcp-server",
            "neurips-2026-mcp",
        ]
    )
    extensions: dict[str, Any] = Field(default_factory=dict)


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
