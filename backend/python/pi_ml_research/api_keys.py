"""Provider credentials for the pi service, held in memory only: API keys and subscription sign-ins.

The Electron main process keeps them encrypted with the OS keychain (safeStorage) and pushes the decrypted
set here at startup and whenever it changes (PUT /api/secrets). They are never written to disk, never
logged and never returned by the API, except sign-ins to the main process (GET /api/secrets/sign-ins, with
its token) so it can store a new sign-in or a refreshed token. pi_service.py forwards them to the pi
service with SetCredentials whenever `version()` changes.
"""
from __future__ import annotations

import hmac
import threading

from .paths import env

_lock = threading.Lock()
_keys: dict[str, str] = {}
_sign_ins: dict[str, str] = {}  # provider -> pi OAuth credential (JSON)
_version = 0


def _clean(d: dict) -> dict[str, str]:
    return {p: k for p, k in (d or {}).items() if isinstance(p, str) and isinstance(k, str) and k}


def replace_all(keys: dict[str, str], sign_ins: dict[str, str] | None = None) -> None:
    """Replace the API keys, and the sign-ins when given."""
    global _version
    with _lock:
        _keys.clear()
        _keys.update(_clean(keys))
        if sign_ins is not None:
            _sign_ins.clear()
            _sign_ins.update(_clean(sign_ins))
        _version += 1


def adopt_sign_ins(current: dict[str, str]) -> None:
    """Take the service's current sign-ins (after a sign-in, refresh or sign-out) without a new push."""
    with _lock:
        _sign_ins.clear()
        _sign_ins.update(_clean(current))


def sign_ins() -> dict[str, str]:
    with _lock:
        return dict(_sign_ins)


def version() -> int:
    with _lock:
        return _version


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
