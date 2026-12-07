# Architecture

```
Electron main ── spawns ──> Python backend (FastAPI, 127.0.0.1:<port>)
     │                         ├─ LangGraph pipelines: ingest_paper, analyze_research
React renderer                 ├─ LLMBackend protocol ── ClaudeCodeBackend (`claude -p --json-schema`)
 ├─ HTTP  /api/...             ├─ ChatRunner ── stdio JSON lines ──> pi agent sidecar (Node, agent/)
 └─ WS    /ws  (live events)   │                                       ├─ pi Agent per chat (pi-agent-core): loop + tools
                               │                                       ├─ tools: research + ui_* (HTTP → backend), MCP (pi-mcp)
                               │                                       └─ model: pi-ai provider — claude-code (CLI + tool bridge)
                               │                                                                 or anthropic / openai / …
                               ├─ Workspace (one per research): ledger, state, views, Rust Index
                               └─ Rust pi_ml_research_index (PyO3): graph · vectors · BM25 · coverage · deltas
```

## Processes

- **Electron main** (`ui/src/main/index.ts`) finds a free port, starts `pi-ml-research serve --port N` (dev: `backend/python/.venv/bin/pi-ml-research`; packaged: the PyInstaller binary in `Resources/backend`), waits for `PMR_READY <url>`, and hands the URL to the renderer through the preload bridge.
- **Backend** (`pi_ml_research/api.py`) serves HTTP for reads and commands and a WebSocket that streams events from the bus (`pi_ml_research/live.py`): `delta`, `records`, `job`, `ui`, `chat`, `research`.
- **Chat** (`pi_ml_research/chat.py`) starts the **pi agent sidecar** once and sends it one `prompt` per user message: the composed chat prompt (from the prompt fragments), the UI context (view, selection, focus), images, the chat model and the MCP servers to attach. It turns the sidecar's events into the UI's chat events (`start`, `init`, `text`, `tool`, `tool_result`, `done`, `error`). `ui_*` tools post commands that the backend broadcasts; the renderer executes them (`runUiCommand` in `ui/src/renderer/src/lib/store.ts`).
- **Agent sidecar** (`agent/`, TypeScript, bundled to `agent/dist/agent.mjs`; in the packaged app run by Electron's binary with `ELECTRON_RUN_AS_NODE`). See below.

## The chat agent (pi)

The loop is [pi](https://github.com/earendil-works/pi)'s `Agent` (`pi-agent-core`): it makes the turns, validates tool arguments, runs the tools, and emits events. One Agent per chat; its transcript and Claude session id are saved to `researches/<slug>/chat/pi/<chat>.json`.

- **Tools** (`agent/src/tools/research.ts`): `AgentTool`s with pi-schema parameters over the backend HTTP API — the same set and names as `pi_ml_research/mcp_server.py` (search, papers, lineage, similar, gap matrix, questions, answers, add/remove papers, opportunities, analysis, `ui_*`). External MCP servers (neurips-2026) are attached with `pi-mcp`'s client and wrapped as tools (`neurips_*`, `agent/src/tools/mcp.ts`).
- **Models**: pi-ai's built-in providers plus a **`claude-code` provider** (`agent/src/claude-code/`). Settings choose `chat_provider` and `models.chat`.

### Claude Code as a pi provider

`claude-code` runs the Claude Code CLI in the background (`claude -p`, stream-json in and out, `--tools ""`, `--strict-mcp-config`, `--setting-sources ""`, your own login). The agent's tools reach the CLI only through the **tool bridge**: a loopback MCP server (Streamable HTTP, random port, bearer token) that lists pi's tools.

1. pi calls the provider's stream function for a turn. New user input goes to the CLI's stdin; output is parsed into one pi assistant message (text, thinking, tool calls).
2. When Claude calls a bridge tool, the bridge **holds** the MCP request. The turn ends with stop reason `toolUse`, carrying exactly the held calls.
3. pi runs the tools. On the next turn the stream function answers the held requests with pi's tool results, and the same CLI process continues.
4. The CLI's `result` ends the turn (`stop`). The process stays alive for the next message; if it is gone (restart, model change, Stop), the next prompt resumes the Claude session with `--resume`, or — with no session — starts fresh with the earlier transcript.

## The live index (Rust)

`backend/rust/pi-ml-research-index` holds, per research:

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

Implement `LLMBackend.complete_json(agent, content, schema, model, tools)` from `pi_ml_research/llm/base.py`: compose the system prompt with `pi_ml_research.prompting.compose(agent)`, return JSON matching the Pydantic `schema`. Pass the backend into `ingest(..., backend=...)` / `analyze(..., backend=...)`. That is for the pipelines. The chat already takes any pi-ai provider: set `chat_provider` / `models.chat` in settings. A provider pi-ai does not ship is added in `agent/src/index.ts` with pi-ai's `createProvider()` (see `agent/src/claude-code/provider.ts` for a full example: a provider whose stream function drives a CLI instead of an HTTP API).

## Where Rust goes next

Rust is used where an incremental structure must stay fast as a research grows (the index). Candidates when measurements call for them: bulk PDF/section parsing, an ANN index for corpora far beyond 10k papers, and layout for very large graphs.
