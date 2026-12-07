"""Chat with the research, on Claude Code (`claude -p`, stream-json in and out).

Each user message starts one CLI process that resumes the chat's Claude session. The agent
gets the `mrh` MCP server (data tools + UI tools that drive the workspace) and, when enabled,
the `neurips-2026` MCP server. The UI's current context (view, selection, focus) is sent with
each message. Pasted images travel as image content blocks.

Events are published on the bus as {"type": "chat", "research", "chat", "event": {...}}.
"""
from __future__ import annotations

import base64
import json
import mimetypes
import subprocess
import sys
import threading
import uuid
from pathlib import Path

from .live import bus
from .llm.claude_code import claude_version, cli_env, find_claude
from .paths import library_dir
from .prompting import compose
from .research import get_workspace, now
from .settings import load_settings


def mcp_command() -> list[str]:
    if getattr(sys, "frozen", False):  # PyInstaller bundle: the backend binary has an `mcp` subcommand
        return [sys.executable, "mcp"]
    return [sys.executable, "-m", "mrh.cli", "mcp"]


def write_mcp_config(slug: str, api_url: str, include_neurips: bool = True) -> str:
    ws = get_workspace(slug)
    cmd = mcp_command()
    servers = {"mrh": {"command": cmd[0], "args": cmd[1:], "env": {"MRH_API": api_url, "MRH_RESEARCH": slug}}}
    s = load_settings()
    if include_neurips and s.neurips_mcp and s.neurips_mcp_command:
        servers["neurips-2026"] = {"command": s.neurips_mcp_command[0], "args": s.neurips_mcp_command[1:],
                                   "env": {"PATH": cli_env()["PATH"]}}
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


class ChatRunner:
    def __init__(self) -> None:
        self.procs: dict[str, subprocess.Popen] = {}
        self.api_url: str = ""

    def send(self, slug: str, chat_id: str, text: str, images: list[str], ui_context: dict | None) -> None:
        threading.Thread(target=self._run, args=(slug, chat_id, text, images, ui_context), daemon=True).start()

    def stop(self, chat_id: str) -> None:
        p = self.procs.get(chat_id)
        if p and p.poll() is None:
            p.terminate()

    def _emit(self, slug: str, chat_id: str, event: dict) -> None:
        bus.publish({"type": "chat", "research": slug, "chat": chat_id, "event": event})

    def _run(self, slug: str, chat_id: str, text: str, images: list[str], ui_context: dict | None) -> None:
        h = load_chat(slug, chat_id)
        ws = get_workspace(slug)
        h["messages"].append({"role": "user", "text": text, "images": images, "context": ui_context, "at": now()})
        h["title"] = h.get("title") or text[:60]
        _save_chat(slug, h)
        assistant = {"role": "assistant", "text": "", "tools": [], "at": now()}
        try:
            claude_version()
            content: list[dict] = [{"type": "text", "text": _context_text(ui_context) + text}]
            for img in images:
                p = Path(img)
                mt = mimetypes.guess_type(p.name)[0] or "image/png"
                content.append({"type": "image", "source": {"type": "base64", "media_type": mt,
                                                             "data": base64.b64encode(p.read_bytes()).decode()}})
                content[0]["text"] += f"\n(Attached image saved at {p})"
            s = load_settings()
            args = [find_claude(), "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
                    "--include-partial-messages", "--model", s.models.chat, "--system-prompt", compose("chat"),
                    "--mcp-config", write_mcp_config(slug, self.api_url), "--strict-mcp-config",
                    "--tools", "Read,Grep,Glob", "--allowedTools", "mcp__mrh,mcp__neurips-2026,Read,Grep,Glob",
                    "--add-dir", str(ws.dir), "--add-dir", str(library_dir())]
            if h.get("session_id"):
                args += ["--resume", h["session_id"]]
            proc = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                    text=True, env=cli_env(), cwd=ws.dir, bufsize=1)
            self.procs[chat_id] = proc
            proc.stdin.write(json.dumps({"type": "user", "message": {"role": "user", "content": content}}) + "\n")
            proc.stdin.close()
            self._emit(slug, chat_id, {"kind": "start"})
            tool_names: dict[str, str] = {}
            for line in proc.stdout:
                line = line.strip()
                if not line:
                    continue
                try:
                    ev = json.loads(line)
                except json.JSONDecodeError:
                    continue
                t = ev.get("type")
                if t == "system" and ev.get("subtype") == "init":
                    h["session_id"] = ev.get("session_id")
                    mcp = {m.get("name"): m.get("status") for m in ev.get("mcp_servers") or []}
                    self._emit(slug, chat_id, {"kind": "init", "mcp": mcp})
                elif t == "stream_event":
                    se = ev.get("event") or {}
                    d = se.get("delta") or {}
                    if se.get("type") == "content_block_delta" and d.get("type") == "text_delta":
                        assistant["text"] += d.get("text", "")
                        self._emit(slug, chat_id, {"kind": "text", "text": d.get("text", "")})
                    elif se.get("type") == "message_stop" and assistant["text"] and not assistant["text"].endswith("\n\n"):
                        assistant["text"] += "\n\n"
                        self._emit(slug, chat_id, {"kind": "text", "text": "\n\n"})
                elif t == "assistant":
                    for block in (ev.get("message") or {}).get("content") or []:
                        if block.get("type") == "tool_use":
                            tool_names[block.get("id")] = block.get("name")
                            item = {"id": block.get("id"), "name": block.get("name"), "input": block.get("input")}
                            assistant["tools"].append(item)
                            self._emit(slug, chat_id, {"kind": "tool", **item})
                elif t == "user":
                    for block in (ev.get("message") or {}).get("content") or []:
                        if isinstance(block, dict) and block.get("type") == "tool_result":
                            self._emit(slug, chat_id, {"kind": "tool_result", "id": block.get("tool_use_id"),
                                                       "name": tool_names.get(block.get("tool_use_id")),
                                                       "is_error": bool(block.get("is_error"))})
                elif t == "result":
                    assistant["cost_usd"] = ev.get("total_cost_usd")
                    if ev.get("is_error"):
                        raise RuntimeError(str(ev.get("result"))[:500])
            proc.wait(timeout=30)
            if proc.returncode not in (0, None) and not assistant["text"]:
                raise RuntimeError((proc.stderr.read() if proc.stderr else "")[:500] or f"exit {proc.returncode}")
            self._emit(slug, chat_id, {"kind": "done", "cost_usd": assistant.get("cost_usd")})
        except Exception as e:
            assistant["error"] = str(e)
            self._emit(slug, chat_id, {"kind": "error", "message": str(e)})
        finally:
            self.procs.pop(chat_id, None)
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
