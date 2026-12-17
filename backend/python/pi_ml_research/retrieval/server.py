"""A Qdrant server the app runs itself, for indexes too big for the embedded store (it keeps data on disk and can be
shared by the app and the CLI). Opt-in: `pi-ml-research corpus server install` downloads a pinned release into
<data>/qdrant-server/; from then on the app starts it on 127.0.0.1 when retrieval needs it and stops it on exit.
`PMR_QDRANT_URL` still wins: with it set, nothing is started here."""
from __future__ import annotations

import atexit
import hashlib
import io
import os
import platform
import subprocess
import tarfile
import threading
import time
from collections.abc import Callable
from pathlib import Path

import httpx

from ..paths import data_dir, env

VERSION = "1.20.3"
_RELEASE = f"https://github.com/qdrant/qdrant/releases/download/v{VERSION}"
ASSETS = {  # (system, machine) -> (asset, sha256 of the archive)
    ("Darwin", "arm64"): ("qdrant-aarch64-apple-darwin.tar.gz", "aa68b0cfeb32a042b12af06de72f30c550e3407c851156693b0edd64b9db9729"),
    ("Darwin", "x86_64"): ("qdrant-x86_64-apple-darwin.tar.gz", "e8d1f84d8791e5e08b5920a1a968924dda3add6d3391ed84b22e905197faad73"),
    ("Linux", "x86_64"): ("qdrant-x86_64-unknown-linux-musl.tar.gz", "3d0dc4b50492afa37fb4657a605211e86c8e4c9ba53f31161f72ed5c60fc24a2"),
    ("Linux", "aarch64"): ("qdrant-aarch64-unknown-linux-musl.tar.gz", "d6e2c5b7f2bd4a35a9aca8ca810bb22cae4a1eee4038cb92b458cac346c4bf41"),
}
_lock = threading.Lock()
_process: subprocess.Popen | None = None


def server_dir() -> Path:
    return data_dir() / "qdrant-server"


def binary() -> Path:
    return server_dir() / f"qdrant-{VERSION}"


def installed() -> bool:
    return binary().exists()


def ports() -> tuple[int, int]:
    """HTTP and gRPC. Not Qdrant's defaults, so a server the user runs themselves is left alone."""
    http = int(env("QDRANT_PORT", "6343"))
    return http, http + 1


def url() -> str:
    return f"http://127.0.0.1:{ports()[0]}"


def running() -> bool:
    try:
        return "qdrant" in httpx.get(url() + "/", timeout=2, trust_env=False).json().get("title", "")
    except (httpx.HTTPError, ValueError, AttributeError):
        return False


def install(progress: Callable[[str], None] = lambda m: None) -> Path:
    if installed():
        return binary()
    key = (platform.system(), platform.machine())
    if key not in ASSETS:
        raise RuntimeError(f"no Qdrant build for {key[0]} {key[1]}; run a server yourself and set PMR_QDRANT_URL")
    asset, sha256 = ASSETS[key]
    progress(f"downloading {asset} ({VERSION})")
    r = httpx.get(f"{_RELEASE}/{asset}", follow_redirects=True, timeout=600)
    r.raise_for_status()
    if hashlib.sha256(r.content).hexdigest() != sha256:
        raise RuntimeError(f"{asset} does not match its pinned checksum; nothing was installed")
    server_dir().mkdir(parents=True, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(r.content), mode="r:gz") as tar:
        data = tar.extractfile("qdrant").read()  # only the one file, so nothing else in the archive is written
    tmp = binary().with_suffix(".part")
    tmp.write_bytes(data)
    tmp.chmod(0o755)
    tmp.replace(binary())
    return binary()


def ensure_running(wait: float = 120.0) -> str:
    """Start the installed server unless one already answers on its port; return its URL."""
    global _process
    with _lock:
        if running():
            return url()
        if not installed():
            raise RuntimeError("the Qdrant server is not installed; run `pi-ml-research corpus server install`")
        d = server_dir()
        http, grpc = ports()
        environ = {**os.environ, "QDRANT__SERVICE__HOST": "127.0.0.1", "QDRANT__SERVICE__HTTP_PORT": str(http),
                   "QDRANT__SERVICE__GRPC_PORT": str(grpc), "QDRANT__STORAGE__STORAGE_PATH": str(d / "storage"),
                   "QDRANT__STORAGE__SNAPSHOTS_PATH": str(d / "snapshots"), "QDRANT__TELEMETRY_DISABLED": "true"}
        log = d / "qdrant.log"
        with log.open("ab") as out:
            _process = subprocess.Popen([str(binary())], cwd=d, env=environ, stdout=out, stderr=subprocess.STDOUT)
        atexit.register(stop)
        deadline = time.monotonic() + wait  # loading a large collection takes a while
        while time.monotonic() < deadline:
            if running():
                return url()
            if _process.poll() is not None:
                break
            time.sleep(0.2)
        stop()
        raise RuntimeError(f"the Qdrant server did not start; see {log}")


def stop() -> None:
    """Stop the server if this process started it (one started elsewhere is left running)."""
    global _process
    p, _process = _process, None
    if p is None or p.poll() is not None:
        return
    p.terminate()
    try:
        p.wait(timeout=30)
    except subprocess.TimeoutExpired:
        p.kill()
