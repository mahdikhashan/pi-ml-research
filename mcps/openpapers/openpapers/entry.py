"""One console script per venue: `openpapers-icml` runs `openpapers.entry:icml`, and so on."""
from __future__ import annotations

from .server import run
from .venues import VENUES


def _make(key: str):
    def main() -> None:
        run(key)

    main.__name__ = key
    main.__doc__ = f"Run the {VENUES[key].name} MCP server (stdio)."
    return main


for _key in VENUES:
    globals()[_key] = _make(_key)
