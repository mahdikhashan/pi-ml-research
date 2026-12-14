"""Client for the pi service (agent/, TypeScript): every model call goes through it over gRPC.

The backend starts the service once (Node, or Electron's binary with ELECTRON_RUN_AS_NODE in the packaged
app), waits for its `PMR_PI_READY <host:port>` line and talks to it on 127.0.0.1 with a per-launch bearer
token. If the process dies it is started again on the next call; a call that was in flight fails with
UNAVAILABLE and `call()` retries it once on the new process.

Credentials: API keys and sign-ins arrive from the app (api_keys.py) and are pushed to the service with
SetCredentials whenever they change or the service (re)starts. Contract: proto/pi/v1/pi.proto.
"""
from __future__ import annotations

import atexit
import os
import secrets
import shutil
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Callable, Iterator

import grpc

from . import api_keys, telemetry
from .llm.claude_code import cli_env, find_claude
from .paths import PACKAGE_DIR, data_dir, env
from .pi_grpc import pi_pb2, pi_pb2_grpc
from .settings import load_settings


class Cancelled(Exception):
    """The job this call belongs to was cancelled while the call was in flight."""


class PiUnavailable(RuntimeError):
    pass


# pi packages the app ships (agent/src/packages.ts), with whether each is on by default.
PACKAGE_DEFAULTS: dict[str, bool] = {
    "billion-context": True,
    "opencode-pi": True,
    "pi-web-access": True,
    "@getpipher/vision": True,
    "pi-memory": False,
    "pi-sleep-agent": False,
    "@quintinshaw/pi-dynamic-workflows": False,
    "pi-web-search": False,  # conflicts with pi-web-access (both register web_search)
    "pi-mcp-adapter": False,  # the app attaches MCP servers itself (Settings → MCP servers)
    "@langchain/langsmith-pi-extension": False,  # sends traces to LangSmith
    "@braintrust/pi-extension": False,  # sends traces to Braintrust
}


def enabled_packages(settings=None) -> list[str]:
    chosen = (settings or load_settings()).pi_packages or {}
    return [p for p, default in PACKAGE_DEFAULTS.items() if chosen.get(p, default)]


def _command() -> tuple[list[str], dict[str, str]]:
    """How to start the service: PMR_NODE/PMR_AGENT from Electron, else `node` + the repo build."""
    e = cli_env()
    node = env("NODE") or shutil.which("node", path=e["PATH"])
    agent = env("AGENT") or str(PACKAGE_DIR.parents[2] / "agent" / "dist" / "agent.mjs")
    if not node:
        raise PiUnavailable("Node.js not found: the pi service needs Node 20+ (or run inside the app).")
    if not Path(agent).exists():
        raise PiUnavailable(f"pi service not built: {agent}. Run `npm run build` in agent/.")
    if env("NODE_IS_ELECTRON"):
        e["ELECTRON_RUN_AS_NODE"] = "1"
    return [node, agent], e


class PiService:
    def __init__(self) -> None:
        self.proc: subprocess.Popen | None = None
        self.channel: grpc.Channel | None = None
        self.stub: pi_pb2_grpc.PiStub | None = None
        self.token = ""
        self.lock = threading.Lock()
        self.pushed_version = -1  # api_keys.version() last sent with SetCredentials
        self.started_with: tuple | None = None  # (pi_concurrency, packages) the process was started with

    def apply_settings(self, settings) -> None:
        """Restart the service (on its next call) when a setting it reads at start changed."""
        if self.started_with is not None and self.started_with != (settings.pi_concurrency, tuple(enabled_packages(settings))):
            self.stop()

    # ---- process ---------------------------------------------------------------------------------

    def _alive(self) -> bool:
        return self.proc is not None and self.proc.poll() is None and self.stub is not None

    def _start(self) -> None:
        cmd, e = _command()
        self.token = secrets.token_hex(24)
        home = data_dir() / "pi"
        home.mkdir(exist_ok=True)
        s = load_settings()
        self.started_with = (s.pi_concurrency, tuple(enabled_packages(s)))
        e.update({"PMR_PI_TOKEN": self.token, "PMR_PI_HOME": str(home),
                  "PMR_PI_CONCURRENCY": str(s.pi_concurrency), "PMR_PI_PACKAGES": ",".join(enabled_packages(s))})
        try:
            e["PMR_CLAUDE_PATH"] = find_claude()  # the Claude Code the service runs
        except Exception:  # noqa: BLE001 - not installed: the claude-code provider reports it on use
            pass
        log = open(data_dir() / "agent.log", "a")
        # Troubleshooting mode (Settings → General → Diagnostics) also sends the service's stderr to Sentry.
        deep = telemetry.troubleshooting()
        # stdin stays open: the service exits when the backend (and with it this pipe) goes away.
        self.proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE if deep else log,
                                     text=True, env=e, bufsize=1)
        if deep:
            threading.Thread(target=self._pump_stderr, args=(self.proc, log), daemon=True).start()
        started = time.monotonic()
        deadline = time.monotonic() + 60
        addr = ""
        while time.monotonic() < deadline:
            line = self.proc.stdout.readline()
            if not line:
                break
            if line.startswith("PMR_PI_READY "):
                addr = line.split()[1].strip()
                break
        if not addr:
            self.proc.kill()
            telemetry.task("pi_service.start", False, time.monotonic() - started, "the pi service did not start", packages=",".join(enabled_packages(s)))
            raise PiUnavailable("the pi service did not start (see agent.log)")
        telemetry.task("pi_service.start", True, time.monotonic() - started, packages=",".join(enabled_packages(s)))
        threading.Thread(target=self._drain, args=(self.proc, self), daemon=True).start()
        self.channel = grpc.insecure_channel(addr, options=[("grpc.max_receive_message_length", 64 << 20),
                                                            ("grpc.max_send_message_length", 64 << 20)])
        self.stub = pi_pb2_grpc.PiStub(self.channel)
        self.pushed_version = -1

    @staticmethod
    def _drain(proc: subprocess.Popen, owner: "PiService") -> None:
        for _ in proc.stdout:  # nothing else is printed there; keep the pipe from filling
            pass
        code = proc.wait()
        if code != 0 and owner.proc is proc:  # stop() and settings restarts drop proc first
            telemetry.task("pi_service.exit", False, 0, f"the pi service exited with code {code} (see agent.log)")

    @staticmethod
    def _pump_stderr(proc: subprocess.Popen, log) -> None:
        for line in proc.stderr:
            log.write(line)
            log.flush()
            telemetry.log_line("pi-service", line)

    def ensure(self) -> pi_pb2_grpc.PiStub:
        with self.lock:
            if not self._alive():
                if self.channel:
                    self.channel.close()
                self._start()
            stub = self.stub
        self._push_credentials(stub)
        return stub

    def stop(self) -> None:
        with self.lock:
            proc, self.proc = self.proc, None  # an intentional exit: the drain thread does not report it
            if proc and proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(5)
                except subprocess.TimeoutExpired:
                    proc.kill()
            if self.channel:
                self.channel.close()
            self.proc = self.channel = self.stub = None

    # ---- calls -----------------------------------------------------------------------------------

    def metadata(self) -> list[tuple[str, str]]:
        return [("authorization", f"Bearer {self.token}")]

    def call(self, method: str, request: Any, timeout: float | None = None) -> Any:
        """A unary call; one retry when the service was down or restarted underneath it."""
        for attempt in (1, 2):
            stub = self.ensure()
            try:
                return getattr(stub, method)(request, metadata=self.metadata(), timeout=timeout)
            except grpc.RpcError as e:
                if e.code() == grpc.StatusCode.UNAVAILABLE and attempt == 1 and not self._alive():
                    continue
                raise
        raise PiUnavailable("unreachable")

    def call_cancellable(self, method: str, request: Any, cancel: threading.Event | None, timeout: float | None = None) -> Any:
        """Like call(), but when `cancel` is set the call is cancelled (the service then stops the work) and
        grpc.RpcError with CANCELLED is raised. Without a switch it is a plain call."""
        if cancel is None:
            return self.call(method, request, timeout=timeout)
        for attempt in (1, 2):
            stub = self.ensure()
            fut = getattr(stub, method).future(request, metadata=self.metadata(), timeout=timeout)
            try:
                while True:
                    if cancel.is_set():
                        fut.cancel()
                        raise Cancelled()
                    try:
                        return fut.result(timeout=0.5)
                    except grpc.FutureTimeoutError:
                        continue
            except grpc.RpcError as e:
                if e.code() == grpc.StatusCode.UNAVAILABLE and attempt == 1 and not self._alive():
                    continue
                raise
        raise PiUnavailable("unreachable")

    def stream(self, method: str, request: Any) -> Iterator[Any]:
        stub = self.ensure()
        return getattr(stub, method)(request, metadata=self.metadata())

    def _push_credentials(self, stub: pi_pb2_grpc.PiStub) -> None:
        v = api_keys.version()
        if v == self.pushed_version:
            return
        keys, sign_ins = api_keys.snapshot(), api_keys.sign_ins()
        stub.SetCredentials(pi_pb2.Credentials(api_keys=keys, sign_ins=sign_ins), metadata=self.metadata(), timeout=30)
        self.pushed_version = v

    def sign_ins(self) -> dict:
        """Sign-ins as the service holds them now (after logins and token refreshes), for the app to store."""
        r = self.call("GetSignIns", pi_pb2.Empty(), timeout=15)
        return {"sign_ins": dict(r.sign_ins), "version": r.version}


service = PiService()
atexit.register(service.stop)


def model_msg(provider: str, model_id: str, reasoning: str = "") -> pi_pb2.Model:
    off = [p for p, on in load_settings().providers.items() if not on] if provider == "auto" else []
    return pi_pb2.Model(provider=provider, id=model_id, reasoning=reasoning or "", excluded_providers=off)


def provider_dict(p: Any) -> dict:
    return {
        "id": p.id, "name": p.name, "api_key": p.api_key, "configured": p.configured, "auth_source": p.auth_source or None,
        "models": [{"id": m.id, "name": m.name, "reasoning": m.reasoning, "thinking_levels": list(m.thinking_levels), "free": m.free}
                   for m in p.models],
        "sign_in": p.sign_in, "sign_in_label": p.sign_in_label or None, "signed_in": p.signed_in, "free_models": p.free_models,
    }


def on_error(fn: Callable[[], Any]) -> Any:
    """Turn a gRPC failure into a readable RuntimeError (for HTTP 503 answers)."""
    try:
        return fn()
    except grpc.RpcError as e:
        raise RuntimeError(e.details() or str(e.code())) from None
