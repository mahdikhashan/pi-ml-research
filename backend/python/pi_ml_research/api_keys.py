"""Provider API keys for the chat agent, held in memory only.

The Electron main process keeps the keys encrypted with the OS keychain (safeStorage) and pushes the
decrypted set here at startup and whenever it changes (PUT /api/secrets). They are never written to
disk, never logged and never returned by the API; the chat runner forwards them to the pi sidecar with
each request, which hands them to pi through `getApiKey(provider)`.
"""
from __future__ import annotations

import hmac
import threading

from .paths import env

_lock = threading.Lock()
_keys: dict[str, str] = {}


def replace_all(keys: dict[str, str]) -> None:
    with _lock:
        _keys.clear()
        _keys.update({p: k for p, k in keys.items() if isinstance(p, str) and isinstance(k, str) and k})


def snapshot() -> dict[str, str]:
    with _lock:
        return dict(_keys)


def providers() -> list[str]:
    with _lock:
        return sorted(_keys)


def token_ok(token: str | None) -> bool:
    """When the app started the backend it set PMR_SECRETS_TOKEN; only the main process knows it."""
    expected = env("SECRETS_TOKEN")
    if not expected:
        return True
    return bool(token) and hmac.compare_digest(token, expected)
