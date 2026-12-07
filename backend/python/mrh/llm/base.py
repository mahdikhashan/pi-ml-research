"""LLM backend protocol. Pipelines depend only on this, so other harnesses or APIs plug in
by adding one class (see docs/architecture.md: "Adding a backend")."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Protocol

from pydantic import BaseModel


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
    """Optional tools for agentic calls: an MCP config file and the tool names allowed."""

    mcp_config: str | None = None
    allowed: list[str] = field(default_factory=list)


class LLMBackend(Protocol):
    name: str

    def complete_json(
        self,
        agent: str,
        content: str,
        schema: type[BaseModel],
        model: str,
        tools: ToolAccess | None = None,
    ) -> tuple[dict, CallMeta]:
        """Run `agent` (its composed system prompt) on `content`; return JSON matching `schema`."""
        ...
