"""Chat with the research. The agent loop runs in the pi sidecar (agent/, pi-agent-core).

This module starts the sidecar once (Node, or Electron's binary with ELECTRON_RUN_AS_NODE in the
packaged app), sends it one `prompt` per user message and turns its events into bus events for the UI:
{"type": "chat", "research", "chat", "event": {kind: start|init|text|tool|tool_result|done|error}}.

pi runs the tools (research data + workspace UI + external MCP servers such as neurips-2026). The model
is any pi-ai provider; the default `claude-code` runs the Claude Code CLI in the background. The chat
prompt is still composed here from the prompt fragments, so prompt overrides keep working.
`write_mcp_config` stays for the pipeline's auditor, which calls the Python MCP server.
"""
from __future__ import annotations

import base64
import json
import mimetypes
import atexit
import shutil
import subprocess
import sys
import threading
import uuid
from pathlib import Path

from . import api_keys
from .live import bus
from .llm.claude_code import claude_version, cli_env, find_claude
from .paths import PACKAGE_DIR, data_dir, env
from .prompting import compose
from .research import get_workspace, now
from .settings import load_settings


def mcp_command() -> list[str]:
    if getattr(sys, "frozen", False):  # PyInstaller bundle: the backend binary has an `mcp` subcommand
        return [sys.executable, "mcp"]
    return [sys.executable, "-m", "pi_ml_research.cli", "mcp"]


def write_mcp_config(slug: str, api_url: str, include_neurips: bool = True) -> str:
    ws = get_workspace(slug)
    cmd = mcp_command()
    servers = {"pi-ml-research": {"command": cmd[0], "args": cmd[1:], "env": {"PMR_API": api_url, "PMR_RESEARCH": slug}}}
    if include_neurips:
        for m in _mcp_servers():
            servers[m["name"]] = {"command": m["command"], "args": m["args"], "env": m["env"]}
    name = "mcp.json" if include_neurips else "mcp-tools.json"
    path = ws.dir / "chat" / name
    path.parent.mkdir(exist_ok=True)
    path.write_text(json.dumps({"mcpServers": servers}, indent=1))
    return str(path)


def _history_path(slug: str, chat_id: str) -> Path:
    return get_workspace(slug).dir / "chat" / f"{chat_id}.json"


def list_chats(slug: str) -> list[dict]:
    d = get_workspace(slug).dir / "chat"
    out = []
    for f in d.glob("c_*.json"):
        h = json.loads(f.read_text())
        out.append({"id": h["id"], "title": h.get("title") or "Chat", "updated": h.get("updated"), "n": len(h.get("messages", []))})
    return sorted(out, key=lambda c: c.get("updated") or "", reverse=True)


def load_chat(slug: str, chat_id: str) -> dict:
    p = _history_path(slug, chat_id)
    if p.exists():
        return json.loads(p.read_text())
    return {"id": chat_id, "session_id": None, "title": None, "messages": [], "updated": now()}


def _save_chat(slug: str, h: dict) -> None:
    h["updated"] = now()
    _history_path(slug, h["id"]).write_text(json.dumps(h, indent=1))


def new_chat_id() -> str:
    return f"c_{uuid.uuid4().hex[:10]}"


def _context_text(ctx: dict | None) -> str:
    if not ctx:
        return ""
    return "[UI context — what the researcher sees right now]\n" + json.dumps(ctx, indent=1) + "\n[/UI context]\n\n"


def _agent_command() -> tuple[list[str], dict[str, str]]:
    """How to start the sidecar: PMR_NODE/PMR_AGENT from Electron, else `node` + the repo build."""
    e = cli_env()
    node = env("NODE") or shutil.which("node", path=e["PATH"])
    agent = env("AGENT") or str(PACKAGE_DIR.parents[2] / "agent" / "dist" / "agent.mjs")
    if not node:
        raise RuntimeError("Node.js not found: the chat agent needs Node 20+ (or run inside the app).")
    if not Path(agent).exists():
        raise RuntimeError(f"Chat agent not built: {agent}. Run `npm run build` in agent/.")
    if env("NODE_IS_ELECTRON"):
        e["ELECTRON_RUN_AS_NODE"] = "1"
    return [node, agent], e


class AgentSidecar:
    """The pi agent process. Started lazily, restarted if it dies; one reader thread routes events
    (by chat_id) and responses to requests (by req_id)."""

    def __init__(self) -> None:
        self.proc: subprocess.Popen | None = None
        self.lock = threading.Lock()
        self.handlers: dict[str, callable] = {}
        self.pending: dict[str, tuple[threading.Event, dict]] = {}
        self.ready = threading.Event()

    def _start(self) -> None:
        cmd, e = _agent_command()
        log = open(data_dir() / "agent.log", "a")
        self.ready.clear()
        self.proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log, text=True, env=e, bufsize=1)
        threading.Thread(target=self._read, args=(self.proc,), daemon=True).start()
        if not self.ready.wait(30):
            raise RuntimeError("chat agent did not start within 30 s")

    def _read(self, proc: subprocess.Popen) -> None:
        for line in proc.stdout:
            try:
                msg = json.loads(line)
            except json.JSONDecodeError:
                continue
            if msg.get("type") == "ready":
                self.ready.set()
            elif msg.get("type") == "event":
                h = self.handlers.get(msg.get("chat_id"))
                if h:
                    h(msg["event"])
            elif msg.get("type") == "response":
                p = self.pending.get(msg.get("req_id"))
                if p:
                    p[1].update(msg)
                    p[0].set()
        for chat_id, h in list(self.handlers.items()):  # the process ended under running chats
            h({"kind": "error", "message": "The chat agent stopped unexpectedly."})
        for ev, slot in list(self.pending.values()):
            slot["error"] = "The chat agent stopped unexpectedly."
            ev.set()

    def send(self, obj: dict) -> None:
        with self.lock:
            if self.proc is None or self.proc.poll() is not None:
                self._start()
            self.proc.stdin.write(json.dumps(obj) + "\n")
            self.proc.stdin.flush()

    def request(self, obj: dict, timeout: float = 60) -> dict:
        """Send a command with a fresh req_id and wait for its {"type": "response", "req_id"} line."""
        rid = uuid.uuid4().hex
        ev, slot = threading.Event(), {}
        self.pending[rid] = (ev, slot)
        try:
            self.send({**obj, "req_id": rid})
            if not ev.wait(timeout):
                raise TimeoutError(f"chat agent did not answer {obj.get('type')!r} within {timeout:.0f} s")
            if slot.get("error"):
                raise RuntimeError(slot["error"])
            return slot
        finally:
            self.pending.pop(rid, None)

    def stop(self) -> None:
        if self.proc and self.proc.poll() is None:
            try:
                self.send({"type": "shutdown"})
                self.proc.wait(5)
            except Exception:
                self.proc.kill()


def _chat_model() -> dict:
    s = load_settings()
    return {"provider": s.chat_provider, "id": s.models.chat}


def mcp_spec(m) -> dict:
    """A settings McpServer as the sidecar's McpServerSpec. PATH is widened like the CLI's (uvx, npx)."""
    return {"name": m.name, "command": m.command, "args": list(m.args), "env": {"PATH": cli_env()["PATH"], **m.env}}


def _mcp_servers() -> list[dict]:
    return [mcp_spec(m) for m in (load_settings().mcp_servers or []) if m.enabled and m.command]


class ChatRunner:
    def __init__(self) -> None:
        self.sidecar = AgentSidecar()
        self.api_url: str = ""
        # MCP server status as last reported by the sidecar (a chat's `init` event or a check).
        self.mcp_status: dict[str, str] = {}
        self.mcp_checked_at: str | None = None

    def providers(self) -> list[dict]:
        """pi-ai's providers and models (plus claude-code), with whether each is configured."""
        return self.sidecar.request({"type": "providers", "api_keys": api_keys.snapshot()})["providers"]

    def refresh_models(self) -> dict:
        r = self.sidecar.request({"type": "refresh_models", "api_keys": api_keys.snapshot()}, timeout=120)
        return {"errors": r.get("errors", {}), "providers": r.get("providers", [])}

    def check_mcp(self) -> dict:
        r = self.sidecar.request({"type": "mcp_status", "mcp_servers": _mcp_servers()}, timeout=180)
        self._set_mcp_status(r.get("status", {}))
        return {"status": self.mcp_status, "tools": r.get("tools", {}), "checked_at": self.mcp_checked_at}

    def _set_mcp_status(self, status: dict) -> None:
        self.mcp_status = {k: v for k, v in status.items() if k != "pi-ml-research"}
        self.mcp_checked_at = now()

    def send(self, slug: str, chat_id: str, text: str, images: list[str], ui_context: dict | None) -> None:
        threading.Thread(target=self._run, args=(slug, chat_id, text, images, ui_context), daemon=True).start()

    def stop(self, chat_id: str) -> None:
        try:
            self.sidecar.send({"type": "abort", "chat_id": chat_id})
        except Exception:
            pass

    def _emit(self, slug: str, chat_id: str, event: dict) -> None:
        bus.publish({"type": "chat", "research": slug, "chat": chat_id, "event": event})

    def _run(self, slug: str, chat_id: str, text: str, images: list[str], ui_context: dict | None) -> None:
        h = load_chat(slug, chat_id)
        ws = get_workspace(slug)
        h["messages"].append({"role": "user", "text": text, "images": images, "context": ui_context, "at": now()})
        h["title"] = h.get("title") or text[:60]
        _save_chat(slug, h)
        assistant = {"role": "assistant", "text": "", "tools": [], "at": now()}
        finished = threading.Event()

        def on_event(ev: dict) -> None:
            kind = ev.get("kind")
            if kind == "text":
                assistant["text"] += ev.get("text", "")
            elif kind == "tool":
                assistant["tools"].append({"id": ev.get("id"), "name": ev.get("name"), "input": ev.get("input")})
            elif kind == "init":
                h["agent"] = {"provider": ev.get("provider"), "model": ev.get("model")}
                self._set_mcp_status(ev.get("mcp") or {})
            elif kind in ("done", "error"):
                assistant["cost_usd"] = ev.get("cost_usd")
                if kind == "error":
                    assistant["error"] = ev.get("message")
            self._emit(slug, chat_id, ev)
            if kind in ("done", "error"):
                finished.set()

        self.sidecar.handlers[chat_id] = on_event
        try:
            claude_path = None
            try:
                claude_path = find_claude()
                claude_version()
            except Exception:
                pass  # only needed for the claude-code provider; the agent reports a clear error
            imgs = []
            for img in images:
                p = Path(img)
                imgs.append({"mimeType": mimetypes.guess_type(p.name)[0] or "image/png", "data": base64.b64encode(p.read_bytes()).decode()})
            state = ws.dir / "chat" / "pi" / f"{chat_id}.json"
            self.sidecar.send({
                "type": "prompt", "chat_id": chat_id, "research": slug, "api": self.api_url,
                "system_prompt": compose("chat"), "model": _chat_model(),
                "text": _context_text(ui_context) + text + "".join(f"\n(Attached image: {Path(i).name})" for i in images),
                "images": imgs, "state_path": str(state), "cwd": str(ws.dir), "mcp_servers": _mcp_servers(),
                "claude_path": claude_path, "reasoning": load_settings().chat_reasoning or "off",
                "api_keys": api_keys.snapshot(),
            })
            finished.wait()
        except Exception as e:
            assistant["error"] = str(e)
            self._emit(slug, chat_id, {"kind": "error", "message": str(e)})
        finally:
            self.sidecar.handlers.pop(chat_id, None)
            h["messages"].append(assistant)
            _save_chat(slug, h)


def save_attachment(slug: str, data: bytes, filename: str) -> str:
    ws = get_workspace(slug)
    import hashlib

    ext = Path(filename).suffix.lower() or ".png"
    p = ws.dir / "attachments" / f"{hashlib.sha256(data).hexdigest()[:16]}{ext}"
    p.parent.mkdir(exist_ok=True)
    p.write_bytes(data)
    return str(p)


runner = ChatRunner()
atexit.register(runner.sidecar.stop)
