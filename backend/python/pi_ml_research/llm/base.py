"""LLM backend protocol. Pipelines depend only on this. The backend in use is the pi service
(llm/pi.py); tests or another harness can pass their own (see docs/architecture.md: "Adding a backend")."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Protocol

from pydantic import BaseModel

if TYPE_CHECKING:
    from ..settings import ModelRef


class LLMError(RuntimeError):
    pass


@dataclass
class CallMeta:
    backend: str
    model: str
    cost_usd: float | None = None
    duration_ms: int | None = None
    extra: dict[str, Any] = field(default_factory=dict)


@dataclass
class ToolAccess:
    """Research tools an agentic call may use (by name, e.g. search_entities), and which research they read."""

    allowed: list[str] = field(default_factory=list)
    research: str | None = None
    api: str | None = None  # backend base URL the tools call


class LLMBackend(Protocol):
    name: str

    def complete_json(
        self,
        agent: str,
        content: str,
        schema: type[BaseModel],
        model: "ModelRef",
        tools: ToolAccess | None = None,
    ) -> tuple[dict, CallMeta]:
        """Run `agent` (its composed system prompt) on `content` with `model`; return JSON matching `schema`."""
        ...
