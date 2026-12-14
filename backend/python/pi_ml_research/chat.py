"""Chat with the research. The agent loop runs in the pi service (agent/, pi-agent-core), over gRPC.

One Prompt call per user message: the composed chat prompt (from the prompt fragments, so overrides keep
working), the UI context, images, the chat model and the MCP servers to attach. The service streams the
turn's events back; they become bus events for the UI:
{"type": "chat", "research", "chat", "event": {kind: start|init|thinking_start|thinking|thinking_end|text|tool|tool_result|done|error}}.

pi runs the tools (research data + workspace UI + external MCP servers such as neurips-2026). The model
is any pi-ai provider; the default `claude-code` runs the Claude Code CLI in the background.
"""
from __future__ import annotations

import json
import time
import mimetypes
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

import grpc

from . import pdf_ai
from .live import bus
from .llm.claude_code import claude_version, cli_env, find_claude
from .pi_grpc import pi_pb2
from . import telemetry
from .pi_service import model_msg, on_error, provider_dict, service
from .prompting import compose
from .research import get_workspace, now
from .settings import describe_mcp, load_settings


def _history_path(slug: str, chat_id: str) -> Path:
    return get_workspace(slug).dir / "chat" / f"{chat_id}.json"


def list_chats(slug: str) -> list[dict]:
    d = get_workspace(slug).dir / "chat"
    out = []
    for f in d.glob("c_*.json"):
        h = json.loads(f.read_text())
        out.append({"id": h["id"], "title": h.get("title") or "Chat", "updated": h.get("updated"), "n": len(h.get("messages", [])),
                    "side": h.get("side")})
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


def _part_at() -> str:
    """Millisecond ISO time, so a saved turn's parts and pipeline events keep their order on reload."""
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def _context_text(ctx: dict | None) -> str:
    if not ctx:
        return ""
    return "[UI context — what the researcher sees right now]\n" + json.dumps(ctx, indent=1) + "\n[/UI context]\n\n"


def _chat_model() -> pi_pb2.Model:
    s = load_settings()
    return model_msg(s.chat_provider, s.models.chat, s.chat_reasoning or "off")


def mcp_spec(m) -> pi_pb2.McpServer:
    """A settings McpServer for the pi service. PATH is widened like the CLI's (uvx, npx)."""
    return pi_pb2.McpServer(name=m.name, command=m.command, args=list(m.args), env={"PATH": cli_env()["PATH"], **m.env},
                            description=describe_mcp(m))


def _mcp_servers() -> list[pi_pb2.McpServer]:
    return [mcp_spec(m) for m in (load_settings().mcp_servers or []) if m.enabled and m.command]


def _on_demand_mcp() -> list[pi_pb2.McpServer]:
    """The switched-off servers: the agent knows of them and may turn one on for a reply."""
    return [mcp_spec(m) for m in (load_settings().mcp_servers or []) if not m.enabled and m.command]


class ChatRunner:
    def __init__(self) -> None:
        self.api_url: str = ""
        # MCP server status as last reported by the service (a chat's `init` event or a check).
        self.mcp_status: dict[str, str] = {}
        self.mcp_checked_at: str | None = None
        self.forced: set[str] = set()  # chats whose turn was force-stopped
        self.mcp_tool_names: dict[str, list[str]] = {}  # server -> tool names, from the last check
        self.calls: dict[str, object] = {}  # chat id -> the running Prompt stream

    def providers(self) -> list[dict]:
        """pi-ai's providers and models (plus claude-code), with whether each is configured."""
        r = on_error(lambda: service.call("ListProviders", pi_pb2.Empty(), timeout=60))
        return [provider_dict(p) for p in r.providers]

    def refresh_models(self) -> dict:
        r = on_error(lambda: service.call("RefreshModels", pi_pb2.Empty(), timeout=120))
        return {"errors": dict(r.errors), "providers": [provider_dict(p) for p in r.providers]}

    def check_mcp(self) -> dict:
        r = on_error(lambda: service.call("McpStatus", pi_pb2.McpStatusRequest(servers=_mcp_servers()), timeout=180))
        self._set_mcp_status(dict(r.status))
        self.mcp_tool_names = {k: list(v.names) for k, v in r.tool_names.items()}
        return {"status": self.mcp_status, "tools": dict(r.tools), "tool_names": self.mcp_tool_names,
                "checked_at": self.mcp_checked_at}

    def _set_mcp_status(self, status: dict) -> None:
        self.mcp_status = {k: v for k, v in status.items() if k != "pi-ml-research"}
        self.mcp_checked_at = now()

    def send(self, slug: str, chat_id: str, text: str, images: list[str], ui_context: dict | None) -> None:
        threading.Thread(target=self._run, args=(slug, chat_id, text, images, ui_context), daemon=True).start()

    def steer(self, chat_id: str, text: str) -> bool:
        """Add a message to the running turn; False when none is running (send it as a new message)."""
        r = on_error(lambda: service.call("Steer", pi_pb2.SteerRequest(chat_id=chat_id, text=text), timeout=15))
        return bool(r.accepted)

    def stop(self, chat_id: str, force: bool = False) -> None:
        """Ask the turn to stop. `force` (the Stop button held for a moment) also drops the stream to the pi service,
        so the turn ends here at once even if the service is stuck, and closes the service's session for this chat
        (the next message builds a new one from the saved transcript)."""
        if force:
            self.forced.add(chat_id)
            call = self.calls.get(chat_id)
            if call is not None:
                try:
                    call.cancel()
                except Exception:
                    pass

        def tell_service() -> None:
            for rpc in (("Abort", 10), ("CloseChat", 5)) if force else (("Abort", 10),):
                try:
                    service.call(rpc[0], pi_pb2.ChatRef(chat_id=chat_id), timeout=rpc[1])
                except Exception:
                    pass

        if force:
            threading.Thread(target=tell_service, daemon=True).start()  # a stuck service must not stall the request
        else:
            tell_service()

    def _emit(self, slug: str, chat_id: str, event: dict) -> None:
        bus.publish({"type": "chat", "research": slug, "chat": chat_id, "event": event})

    def _run(self, slug: str, chat_id: str, text: str, images: list[str], ui_context: dict | None) -> None:
        h = load_chat(slug, chat_id)
        ws = get_workspace(slug)
        if "#" in text:
            ctx = ui_context or {}
            named = [m.get("id") for m in ctx.get("mentions") or []] + [(ctx.get(k) or {}).get(f) for k, f in (("selected_part", "paper"), ("active_pdf", "id"))] + [ctx.get("open_pdf")]
            named = [p for p in dict.fromkeys(named) if p]
            if parts := pdf_ai.refs(text, named, [p for p in ws.visible_papers() if p not in named]):
                ui_context = {**ctx, "parts": parts}
        h["messages"].append({"role": "user", "text": text, "images": images, "context": ui_context, "at": now()})
        h["title"] = h.get("title") or text[:60]
        about = (ui_context or {}).get("side_chat")
        if about and not h.get("side"):  # a side chat: listed apart, never reopened as the main conversation
            h["side"] = {"quote": str(about.get("selected_text") or "")[:600]}
        _save_chat(slug, h)
        assistant = {"role": "assistant", "text": "", "tools": [], "parts": [], "at": now()}

        def on_event(ev: dict) -> None:
            kind = ev.get("kind")
            parts = assistant["parts"]
            at = _part_at()
            if kind == "text":
                text = ev.get("text", "")
                assistant["text"] += text
                if text:
                    if parts and parts[-1]["kind"] == "text":
                        parts[-1]["text"] += text
                    else:
                        parts.append({"kind": "text", "text": text, "at": at})
            elif kind == "thinking_start":
                parts.append({"kind": "thinking", "text": "", "at": at, "done": False})
            elif kind == "thinking":
                text = ev.get("text", "")
                if parts and parts[-1]["kind"] == "thinking" and not parts[-1].get("done"):
                    parts[-1]["text"] += text
                else:
                    parts.append({"kind": "thinking", "text": text, "at": at, "done": False})
            elif kind == "thinking_end":
                for p in reversed(parts):
                    if p["kind"] == "thinking" and not p.get("done"):
                        p["done"] = True
                        break
            elif kind == "tool":
                t = {"id": ev.get("id"), "name": ev.get("name"), "input": ev.get("input"), "at": at}
                assistant["tools"].append(t)
                parts.append({"kind": "tool", **t})
            elif kind == "tool_result":
                for t in assistant["tools"]:
                    if t.get("id") == ev.get("id"):
                        t.update(done=True, is_error=ev.get("is_error"), ms=ev.get("ms"), output=ev.get("output"))
                        if ev.get("papers"):
                            t["papers"] = ev["papers"]
                for p in parts:
                    if p["kind"] == "tool" and p.get("id") == ev.get("id"):
                        p.update(done=True, is_error=ev.get("is_error"), ms=ev.get("ms"), output=ev.get("output"))
                        if ev.get("papers"):
                            p["papers"] = ev["papers"]
            elif kind == "steer":  # the model has received the message: it stays where it arrived in the reply
                parts.append({"kind": "steer", "text": ev.get("text", ""), "at": at})
            elif kind == "init":
                h["agent"] = {"provider": ev.get("provider"), "model": ev.get("model")}
                self._set_mcp_status(ev.get("mcp") or {})
            elif kind == "route":  # the Auto model: which model answers, and why
                assistant["route"] = {k: ev.get(k) for k in ("provider", "model", "name", "reason", "after")}
                h["agent"] = {"provider": ev.get("provider"), "model": ev.get("model")}
            elif kind in ("done", "error"):
                assistant["done_at"] = at
                assistant["cost_usd"] = ev.get("cost_usd")
                if kind == "error":
                    assistant["error"] = ev.get("message")
            self._emit(slug, chat_id, ev)

        finished = False
        t0 = time.monotonic()
        chat_model = _chat_model()
        where = {"provider": chat_model.provider, "model": chat_model.id}
        try:
            claude_path = ""
            try:
                claude_path = find_claude()
                claude_version()
            except Exception:
                pass  # only needed for the claude-code provider; the service reports a clear error
            imgs = []
            for img in images:
                p = Path(img)
                imgs.append(pi_pb2.Image(mime_type=mimetypes.guess_type(p.name)[0] or "image/png", data=p.read_bytes()))
            state = ws.dir / "chat" / "pi" / f"{chat_id}.json"
            req = pi_pb2.PromptRequest(
                chat_id=chat_id, research=slug, api=self.api_url, system_prompt=compose("chat"), model=_chat_model(),
                text=_context_text(ui_context) + text + "".join(f"\n(Attached image: {Path(i).name})" for i in images),
                images=imgs, state_path=str(state), cwd=str(ws.dir), mcp_servers=_mcp_servers(), claude_path=claude_path,
                on_demand_mcp_servers=_on_demand_mcp(), mcp_auto_on=load_settings().mcp_auto_on,
                approved_mcp_servers=[str(n) for n in (ui_context or {}).get("approved_mcp") or []],
                disabled_tools=list(load_settings().disabled_tools),
            )
            stream = service.stream("Prompt", req)
            self.calls[chat_id] = stream
            for msg in stream:
                ev = json.loads(msg.json)
                on_event(ev)
                if ev.get("kind") in ("done", "error"):
                    finished = True
            if not finished:
                raise RuntimeError("The pi service ended the turn without an answer.")
            failed = assistant.get("error")
            telemetry.task("chat_turn", not failed, time.monotonic() - t0, failed, tools=len(assistant["tools"]), **where)
        except Exception as e:
            message = "Force-stopped." if chat_id in self.forced else (e.details() if isinstance(e, grpc.RpcError) else str(e))
            assistant["error"] = message
            self._emit(slug, chat_id, {"kind": "error", "message": message})
            telemetry.task("chat_turn", False, time.monotonic() - t0, message, **where)
        finally:
            self.calls.pop(chat_id, None)
            self.forced.discard(chat_id)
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
