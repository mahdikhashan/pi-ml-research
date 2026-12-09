"""Sentry for the backend (issue #50).

The Electron main process decides (Settings → General → Diagnostics) and passes the switches in the
environment; nothing is sent outside the app or when the user turned diagnostics off:

- ``PMR_TELEMETRY``: ``off`` (default), ``basic`` or ``troubleshoot``
- ``PMR_SENTRY_DSN``, ``PMR_SENTRY_RELEASE``, ``PMR_SENTRY_ENVIRONMENT``, ``PMR_INSTALL_ID``

``basic`` sends errors (FastAPI, job failures, pi service crashes) and our own ``task.*`` events: kind,
outcome, duration, model. No research content. ``troubleshoot`` adds Python logging, pi service stderr
and tracing.
"""
from __future__ import annotations

import logging
import os
import re
from typing import Any

MODE = os.environ.get("PMR_TELEMETRY", "off")
_active = False

_SECRET = re.compile(r"(sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|api[_-]?key[\"'=:\s]+[A-Za-z0-9._-]{16,})", re.I)


def troubleshooting() -> bool:
    return _active and MODE == "troubleshoot"


def _scrub(value: Any) -> Any:
    if isinstance(value, str):
        return _SECRET.sub("[redacted]", value)
    if isinstance(value, dict):
        return {k: _scrub(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_scrub(v) for v in value]
    return value


_PRIVATE_ATTRS = ("server.address", "user.ip_address", "user_agent.original")


def _private(event: dict) -> dict:
    """No hostname, IP address or user agent: the install id is the only identity."""
    event.pop("server_name", None)
    if isinstance(event.get("user"), dict):
        event["user"].pop("ip_address", None)
    req = event.get("request")
    if isinstance(req, dict):
        req.pop("env", None)
        if isinstance(req.get("headers"), dict):
            req["headers"] = {k: v for k, v in req["headers"].items() if k.lower() not in ("authorization", "cookie", "user-agent")}
    attrs = event.get("attributes")
    if isinstance(attrs, dict):
        for k in _PRIVATE_ATTRS:
            attrs.pop(k, None)
    return event


def init() -> None:
    """Start Sentry if the app asked for it. Safe to call more than once."""
    global _active
    dsn = os.environ.get("PMR_SENTRY_DSN", "")
    if _active or MODE not in ("basic", "troubleshoot") or not dsn:
        return
    import sentry_sdk
    from sentry_sdk.integrations.logging import LoggingIntegration

    deep = MODE == "troubleshoot"

    def before_send_log(log, _hint):
        # Outside troubleshooting only our own structured events leave the machine.
        if deep or str(log.get("body", "")).startswith(("task.", "app.")):
            return _private(_scrub(log))
        return None

    sentry_sdk.init(
        dsn=dsn,
        release=os.environ.get("PMR_SENTRY_RELEASE") or None,
        environment=os.environ.get("PMR_SENTRY_ENVIRONMENT") or "production",
        traces_sample_rate=1.0 if deep else None,
        integrations=[LoggingIntegration(level=logging.INFO if deep else None, event_level=None,
                                         breadcrumb_level=logging.INFO if deep else None)],
        server_name="pi-ml-research",
        before_send=lambda event, _hint: _private(_scrub(event)),
        before_send_metric=lambda metric, _hint: _private(metric),
        before_send_span=lambda span, _hint=None: _private(span),
        before_send_log=before_send_log,
    )
    sentry_sdk.set_user({"id": os.environ.get("PMR_INSTALL_ID") or None})
    sentry_sdk.set_tag("process", "backend")
    sentry_sdk.set_tag("troubleshoot", str(deep).lower())
    _active = True


def event(name: str, level: str = "info", **attrs: Any) -> None:
    """A structured event (``task.succeeded``, ``task.failed``, …) as a Sentry log and a counter."""
    if not _active:
        return
    from sentry_sdk import logger, metrics

    clean = {k: v for k, v in attrs.items() if v is not None}
    getattr(logger, level, logger.info)(name, attributes=clean)
    metrics.count(name, 1, attributes={k: v for k, v in clean.items() if k in ("kind", "agent", "provider", "model", "status")})


def task(kind: str, ok: bool, duration_s: float, error: BaseException | str | None = None, **attrs: Any) -> None:
    """A finished job, model call or chat turn. Failures with an exception are also sent as error events."""
    if not _active:
        return
    import sentry_sdk

    duration_ms = int(duration_s * 1000)
    if ok:
        event("task.succeeded", kind=kind, duration_ms=duration_ms, **attrs)
        return
    message = str(error)[:500] if error is not None else None
    event("task.failed", level="error", kind=kind, duration_ms=duration_ms, error=message, **attrs)
    with sentry_sdk.new_scope() as scope:
        scope.set_tag("task", kind)
        for k, v in attrs.items():
            if v is not None:
                scope.set_tag(k, str(v)[:200])
        if isinstance(error, BaseException):
            sentry_sdk.capture_exception(error)
        else:
            sentry_sdk.capture_message(f"{kind} failed: {message}", level="error")


def log_line(source: str, line: str) -> None:
    """One line of a child process's output (pi service stderr), in troubleshooting mode only."""
    if not troubleshooting():
        return
    from sentry_sdk import logger

    line = line.rstrip()
    if line:
        level = "error" if re.search(r"\b(error|failed|exception)\b", line, re.I) else "info"
        getattr(logger, level)(line[:2000], attributes={"source": source})
