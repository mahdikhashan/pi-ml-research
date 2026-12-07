# Architecture

```
Electron main ── spawns ──> Python backend (FastAPI, 127.0.0.1:<port>)
     │                         ├─ LangGraph pipelines: ingest_paper, analyze_research
React renderer                 ├─ LLMBackend protocol ── ClaudeCodeBackend (`claude -p --json-schema`)
 ├─ HTTP  /api/...             ├─ Chat runner (`claude -p` stream-json, resumed sessions)
 └─ WS    /ws  (live events)   │      └─ MCP servers: mrh (this research + UI tools), neurips-2026
                               ├─ Workspace (one per research): ledger, state, views, Rust Index
                               └─ Rust mrh_index (PyO3): graph · vectors · BM25 · coverage · deltas
```

## Processes

- **Electron main** (`ui/src/main/index.ts`) finds a free port, starts `mrh serve --port N` (dev: `backend/python/.venv/bin/mrh`; packaged: the PyInstaller binary in `Resources/backend`), waits for `MRH_READY <url>`, and hands the URL to the renderer through the preload bridge.
- **Backend** (`mrh/api.py`) serves HTTP for reads and commands and a WebSocket that streams events from the bus (`mrh/live.py`): `delta`, `records`, `job`, `ui`, `chat`, `research`.
- **Chat** (`mrh/chat.py`) runs one `claude -p` process per message, resuming the chat's session. Claude gets the `mrh` MCP server (`mrh/mcp_server.py`, a thin HTTP client of the backend) and, if enabled, the `neurips-2026` MCP server. `ui_*` tools post commands that the backend broadcasts; the renderer executes them (`runUiCommand` in `ui/src/renderer/src/lib/store.ts`). The renderer sends its current context (view, selection, focus) with every message.

## The live index (Rust)

`backend/rust/mrh-index` holds, per research:

- a typed graph (petgraph StableDiGraph) with **soft removal**: nodes are flagged, not deleted, so removal is undoable. Visibility is derived: papers/questions unless removed; methods/datasets/tasks when linked to a visible paper; cited `ref` nodes when linked to anything visible.
- flat cosine vector stores per field (`paper`, `problem`, `method_text`, `entity`)
- incremental BM25 (same tokenisation as the NeurIPS MCP server)
- coverage matrices (method × dataset, × task)

`Index.apply(ops)` takes JSON operations (`upsert_node`, `add_edge`, `remove_node`, `restore_node`, `set_text`, …) and returns a **delta** — nodes/edges that became visible or hidden — which the backend broadcasts and the UI applies in place. Snapshots are saved with bincode; if a snapshot is missing or stale, the index is rebuilt from the ledger-derived state and the paper library.

## Storage

See [data-format.md](data-format.md). In short: the **library** holds each extracted paper once (JSON + Markdown mirror + embeddings), shared by all researches. A **research** holds an append-only `ledger.jsonl`, derived `state.json`, `analysis.json`, `opportunities.jsonl`, the index snapshot, chats, attachments, and agent-readable views (`views/*.jsonl`, `q/*.md`, `llms.txt`).

## Pipelines

See [pipeline.md](pipeline.md).

## Adding a backend (another harness or an API)

Implement `LLMBackend.complete_json(agent, content, schema, model, tools)` from `mrh/llm/base.py`: compose the system prompt with `mrh.prompting.compose(agent)`, return JSON matching the Pydantic `schema`. Pass the backend into `ingest(..., backend=...)` / `analyze(..., backend=...)`. Chat is Claude-Code-specific today (`mrh/chat.py`); a second chat runner would mirror its event contract (`start`, `init`, `text`, `tool`, `tool_result`, `done`, `error`).

## Where Rust goes next

Rust is used where an incremental structure must stay fast as a research grows (the index). Candidates when measurements call for them: bulk PDF/section parsing, an ANN index for corpora far beyond 10k papers, and layout for very large graphs.
