"""The pipelines' LLM backend: the pi service's Complete RPC (one pi-subagents child per call).

The system prompt is composed here from the prompt fragments (with Settings overrides) and sent with every
call, so an edited prompt applies on the next call. The service returns JSON already validated against the
schema (and retries once when it is not); it is validated again here against the Pydantic model.
"""
from __future__ import annotations

import json
from functools import lru_cache

import grpc
from pydantic import BaseModel

from ..pi_grpc import pi_pb2
from ..pi_service import PiUnavailable, model_msg, service
from ..prompting import compose
from ..schema import inline_schema
from .base import CallMeta, LLMError, ToolAccess

TIMEOUT_S = 20 * 60  # one call; a long paper on a slow model can take minutes


class PiBackend:
    name = "pi"

    def complete_json(self, agent: str, content: str, schema: type[BaseModel], model, tools: ToolAccess | None = None) -> tuple[dict, CallMeta]:
        req = pi_pb2.CompleteRequest(
            agent=agent,
            system_prompt=compose(agent),
            content=content,
            json_schema=json.dumps(inline_schema(schema)),
            model=model_msg(model.provider, model.id),
            allowed_tools=list(tools.allowed) if tools else [],
            research=(tools.research or "") if tools else "",
            api=(tools.api or "") if tools else "",
            run_id=agent,
            timeout_ms=TIMEOUT_S * 1000,
        )
        try:
            r = service.call("Complete", req, timeout=TIMEOUT_S + 60)
        except grpc.RpcError as e:
            raise LLMError(f"{agent}: {e.details() or e.code().name}") from None
        except PiUnavailable as e:
            raise LLMError(f"{agent}: {e}") from None
        try:
            data = json.loads(r.json)
            schema.model_validate(data)
        except (json.JSONDecodeError, ValueError) as e:
            raise LLMError(f"{agent}: the answer does not match {schema.__name__}: {str(e)[:500]}") from None
        meta = CallMeta(
            backend=self.name,
            model=model.label if r.provider == model.provider else f"{r.provider}/{r.model}",
            cost_usd=r.cost_usd if r.HasField("cost_usd") else None,
            duration_ms=r.duration_ms,
            extra={"attempts": r.attempts, "usage": {"input": r.usage.input, "output": r.usage.output,
                                                     "cache_read": r.usage.cache_read, "cache_write": r.usage.cache_write,
                                                     "turns": r.usage.turns, "tool_calls": r.usage.tool_calls}},
        )
        return data, meta


@lru_cache(maxsize=1)
def default_backend() -> PiBackend:
    return PiBackend()
