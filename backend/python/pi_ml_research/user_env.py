"""Environment variables the researcher set in Settings → Environment (e.g. LangSmith tracing). The app's main
process keeps them encrypted and sends them over the loopback secrets endpoint; here they go into this
process's environment, which the pi service inherits when it next starts. Nothing is written to disk."""
from __future__ import annotations

import os
import re
import threading

NAME = re.compile(r"^[A-Z][A-Z0-9_]{0,63}$")
# variables that change what code runs, or that the app itself relies on
BLOCKED = {"PATH", "HOME", "SHELL", "USER", "NODE_OPTIONS", "NODE_PATH", "PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP"}
BLOCKED_PREFIXES = ("DYLD_", "LD_", "PMR_", "MRH_", "ELECTRON_")

_lock = threading.Lock()
_before: dict[str, str | None] = {}  # what each variable held before we set it


def allowed(name: str) -> bool:
    return bool(NAME.match(name)) and name not in BLOCKED and not name.startswith(BLOCKED_PREFIXES)


def apply(values: dict[str, str]) -> bool:
    """Replace the set of user variables; returns whether the environment changed."""
    wanted = {k: str(v) for k, v in values.items() if isinstance(k, str) and allowed(k) and v}
    with _lock:
        changed = False
        for name in [n for n in _before if n not in wanted]:
            old = _before.pop(name)
            if old is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = old
            changed = True
        for name, value in wanted.items():
            if os.environ.get(name) != value:
                _before.setdefault(name, os.environ.get(name))
                os.environ[name] = value
                changed = True
    if changed:
        _forget_cached_reads()
    return changed


def _forget_cached_reads() -> None:
    """LangSmith caches the variables it has read; make the next trace look again."""
    try:
        from langsmith import utils

        utils.get_env_var.cache_clear()
    except (ImportError, AttributeError):
        pass
