"""The pipelines' LLM backend: the pi service's Complete RPC (one pi-subagents child per call).

The system prompt is composed here from the prompt fragments (with Settings overrides) and sent with every
call, so an edited prompt applies on the next call. The service returns JSON already validated against the
schema (and retries once when it is not); it is validated again here against the Pydantic model.
"""
from __future__ import annotations

import json
import time
from functools import lru_cache

import grpc
from pydantic import BaseModel

from .. import telemetry
from ..pi_grpc import pi_pb2
from .. import cancellation
from ..pi_service import Cancelled, PiUnavailable, model_msg, service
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
        t0 = time.monotonic()
        where = {"agent": agent, "provider": model.provider, "model": model.id}
        try:
            r = service.call_cancellable("Complete", req, cancellation.current.get(), timeout=TIMEOUT_S + 60)
        except Cancelled:
            from ..jobs import JobCancelled  # imported here: jobs imports this module's callers

            raise JobCancelled("Cancelled by user") from None
        except grpc.RpcError as e:
            telemetry.task("model_call", False, time.monotonic() - t0, e.details() or e.code().name, **where)
            raise LLMError(f"{agent}: {e.details() or e.code().name}") from None
        except PiUnavailable as e:
            telemetry.task("model_call", False, time.monotonic() - t0, e, **where)
            raise LLMError(f"{agent}: {e}") from None
        try:
            data = json.loads(r.json)
            schema.model_validate(data)
        except (json.JSONDecodeError, ValueError) as e:
            telemetry.task("model_call", False, time.monotonic() - t0, f"answer does not match {schema.__name__}", **where)
            raise LLMError(f"{agent}: the answer does not match {schema.__name__}: {str(e)[:500]}") from None
        telemetry.task("model_call", True, time.monotonic() - t0, attempts=r.attempts, cost_usd=r.cost_usd if r.HasField("cost_usd") else None, **where)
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


class RecordingBackend:
    """Wraps a backend for one job and records each model call (a pi subagent run) on it:
    role, model, duration, cost, attempts, and errors. `on_call` gets the updated list."""

    def __init__(self, inner, on_call):
        import threading

        self.inner, self.on_call = inner, on_call
        self.name = getattr(inner, "name", "pi")
        self.calls: list[dict] = []
        self.lock = threading.Lock()

    def complete_json(self, agent, content, schema, model, tools=None):
        import time

        t0 = time.monotonic()
        rec = {"role": agent, "model": model.label}
        try:
            data, meta = self.inner.complete_json(agent, content, schema, model, tools)
            rec.update(model=meta.model, duration_ms=meta.duration_ms or int((time.monotonic() - t0) * 1000),
                       cost_usd=meta.cost_usd, attempts=(meta.extra or {}).get("attempts", 1),
                       tool_calls=((meta.extra or {}).get("usage") or {}).get("tool_calls", 0))
            return data, meta
        except BaseException as e:  # includes JobCancelled: the call is recorded as ended
            rec.update(duration_ms=int((time.monotonic() - t0) * 1000), error=str(e)[:300])
            raise
        finally:
            with self.lock:
                self.calls.append(rec)
                calls = list(self.calls)
            self.on_call(calls)
