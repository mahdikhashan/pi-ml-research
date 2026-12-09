"""The OpenCode CLI on this machine, for Settings → Providers (the opencode-pi package's `opencode-cli`
provider runs it). No model calls: only where it is and its version."""
from __future__ import annotations

import re
import shutil
import subprocess

from .claude_code import cli_env


def opencode_status() -> dict:
    out: dict = {"installed": False, "install_url": "https://opencode.ai"}
    path = shutil.which("opencode", path=cli_env()["PATH"])
    if not path:
        out["error"] = "OpenCode CLI not found. Install it from https://opencode.ai (or `npm install -g opencode-ai`)."
        return out
    out.update(installed=True, path=path)
    try:
        v = subprocess.run([path, "--version"], capture_output=True, text=True, env=cli_env(), timeout=30, stdin=subprocess.DEVNULL)
        m = re.search(r"(\d+)\.(\d+)\.(\d+)", v.stdout + v.stderr)
        if m:
            out["version"] = m.group(0)
        elif v.returncode:
            out["error"] = (v.stderr or v.stdout).strip()[:300]
    except Exception as e:  # noqa: BLE001
        out["error"] = f"Could not run opencode --version: {e}"
    return out
