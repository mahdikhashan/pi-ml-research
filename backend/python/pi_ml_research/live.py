"""In-process event bus. Pipelines run in worker threads; the bus hands their events to the
asyncio loop, which fans them out to every connected WebSocket client.

Event types: delta (index changes), research (list changed), job (progress), ui (commands from
the chat agent to the workspace), chat (streamed chat events), records (paper/question records
changed: refetch; reload=true after a checkout or merge), trajectory (a new step, branch, merge, fork or
annotation: refetch the trajectory), toast.
"""
from __future__ import annotations

import asyncio
import threading
from typing import Any


class Bus:
    def __init__(self) -> None:
        self.loop: asyncio.AbstractEventLoop | None = None
        self.clients: set[asyncio.Queue] = set()
        self._lock = threading.Lock()

    def attach(self, loop: asyncio.AbstractEventLoop) -> None:
        self.loop = loop

    def subscribe(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=2000)
        with self._lock:
            self.clients.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        with self._lock:
            self.clients.discard(q)

    def _fanout(self, event: dict[str, Any]) -> None:
        with self._lock:
            clients = list(self.clients)
        for q in clients:
            try:
                q.put_nowait(event)
            except asyncio.QueueFull:
                pass

    def publish(self, event: dict[str, Any]) -> None:
        """Safe from any thread."""
        if self.loop is None:
            return
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if running is self.loop:
            self._fanout(event)
        else:
            self.loop.call_soon_threadsafe(self._fanout, event)


bus = Bus()
