# Architecture

The app is multi-tier: an Electron **UI tier**, a local Python **application tier** (FastAPI, on 127.0.0.1 only), **background workers** for the pipelines, an **agent tier** for the chat, and a **data tier** (files and the Rust index). Everything runs on the user's machine. The only network traffic is to model providers and paper sources.

### Tiers

```mermaid
flowchart TB
  subgraph UI["UI tier (Electron)"]
    main["Electron main<br/>spawns backend · secrets · updater"]
    renderer["React renderer<br/>zustand store · views"]
    main -- "preload bridge (window.pmr)" --> renderer
  end

  subgraph APP["Application tier (Python, 127.0.0.1)"]
    api["FastAPI<br/>HTTP /api/… · WS /ws"]
    bus["Event bus<br/>(live.py)"]
    jobs["Jobs<br/>(jobs.py)"]
    chat["ChatRunner<br/>(chat.py)"]
  end

  subgraph BG["Background workers (threads)"]
    ingestPool["ingest pool<br/>N workers"]
    analysisPool["analysis pool<br/>1 worker"]
  end

  subgraph AGENT["Agent tier (Node)"]
    sidecar["pi service (agent/)<br/>gRPC · chat Agent · pi-subagents host"]
  end

  subgraph DATA["Data tier"]
    ws["Workspace per research<br/>ledger · state · trajectory"]
    index["Rust index (PyO3)<br/>graph · vectors · BM25 · coverage"]
    files[("&lt;data&gt;/ library · researches · settings.json")]
  end

  llm(["Claude Code CLI / model providers"])

  main -- "starts `serve`, reads PMR_READY" --> api
  renderer -- "HTTP reads + commands" --> api
  bus -- "WS events" --> renderer
  api --> jobs
  api --> chat
  api --> ws
  jobs -- submit --> ingestPool
  jobs -- submit --> analysisPool
  ingestPool --> ws
  analysisPool --> ws
  ingestPool -- "gRPC Complete" --> sidecar
  analysisPool -- "gRPC Complete" --> sidecar
  chat -- "gRPC Prompt (stream)" --> sidecar
  sidecar -- "tools over HTTP" --> api
  sidecar --> llm
  ws --> index
  ws --> files
  jobs -- "job events" --> bus
  ws -- "delta · records · trajectory" --> bus
  chat -- "chat events" --> bus
```

### UI tier

```mermaid
flowchart TB
  subgraph MAIN["Electron main (ui/src/main)"]
    spawn["index.ts<br/>free port → spawn backend"]
    secrets["secrets.ts<br/>safeStorage (Keychain)"]
    updater["updater.ts<br/>check · download · install"]
    theme["theme:set → nativeTheme"]
  end
  preload["preload: window.pmr<br/>(api URL, secrets, updates)"]
  subgraph REN["Renderer (ui/src/renderer/src)"]
    store["lib/store.ts (zustand)<br/>papers · graph · jobs · trajectory · preview<br/>centerView · rail/pages widths · pages + activePage"]
    apiClient["lib/api.ts<br/>HTTP client"]
    wsClient["WebSocket /ws<br/>handleEvent · applyDelta · runUiCommand"]
    subgraph SHELL["Shell: rail · center · pages"]
      rail["NavRail<br/>trajectory nav (hover overlay / pinned)"]
      center["Center: Trajectory<br/>steps + tabs Chat | Step | Changes | Snapshot"]
      pagesPanel["PagesPanel<br/>Papers · Questions · Categories · Opportunities · Graph · Gaps (closable tab-pages + picker)"]
    end
  end
  backend(["Backend (FastAPI)"])

  spawn --> preload
  secrets -- "PUT /api/secrets" --> backend
  preload --> store
  SHELL <--> store
  store --> apiClient --> backend
  backend --> wsClient --> store
```

### Application tier and background jobs

Background jobs (`jobs.py`) run on two `ThreadPoolExecutor`s (parallel ingest, single-worker analysis). The jobs list is kept in SQLite (`job_store.py`, `jobs.sqlite` in the data folder: one row per job, saved on every change, the newest 500 kept), so it survives closing and reopening the app. A job that was queued or running when the app closed comes back as `error` with an "Interrupted" message, and Retry runs it again. Deleting a research removes its jobs. Every job carries `id`, `kind` (`ingest` | `analyze` | `import`), `research`, `label`, `status` (`queued` | `running` | `done` | `error` | `cancelled`), `step`, `detail`, `error`, `started` / `finished` (epoch seconds) and `calls`. `POST /api/jobs/{id}/cancel` sets a cooperative cancel flag (and cancels an unstarted future); `progress(...)` raises `JobCancelled` at the next pipeline step boundary, marks the job `cancelled` and skips auto-analysis for cancelled ingests. A model call in flight is interrupted too: the job's cancel event travels in a context variable (`cancellation.py`; `_pmap` copies the context to its workers), `PiService.call_cancellable` cancels the gRPC `Complete` call, the service sees `cancelled` and aborts the subagent run, and the job ends in about a second instead of at the call's 20-minute limit. `JobCancelled` is a `BaseException` so the pipelines' tolerant `except Exception` blocks (audit, verification) cannot swallow a cancellation. The chat's `list_jobs` and `cancel_job` tools (and the MCP server's) use `GET /api/r/{slug}/jobs` and `POST /api/r/{slug}/jobs/{id}/cancel`, which only touch that research's jobs. `POST /api/jobs/{id}/retry` re-submits a failed or cancelled job with its recorded input (ingest input, research slug for analyse, or corpus import).

```mermaid
flowchart TB
  api["api.py (FastAPI)"]
  subgraph JOBS["jobs.py"]
    ingestPool["ingest_pool<br/>ThreadPoolExecutor(ingest_concurrency)"]
    serialPool["serial_pool<br/>ThreadPoolExecutor(1): analysis"]
    timer["auto-analysis timer<br/>8 s after the last ingest"]
  end
  subgraph PIPE["LangGraph pipelines (pipeline/)"]
    ingestG["ingest: fetch → extract → resolve_lineage → embed → audit → merge"]
    analyzeG["analyze: questions → name → maps → answer → verify → opportunities"]
  end
  llmb["LLMBackend<br/>PiBackend (llm/pi.py)"]
  pi["pi service · Complete<br/>one pi-subagents child per call"]
  chat["chat.py → pi service (Prompt)"]
  ws["Workspace (research.py)<br/>every mutation = a trajectory step"]
  index["Rust index → delta"]
  bus["live.py bus"]
  clients(["WebSocket clients"])

  api -- "POST papers / pdf" --> ingestPool
  api -- "POST analyze" --> serialPool
  ingestPool --> ingestG
  ingestG -- "last ingest done" --> timer --> serialPool
  serialPool --> analyzeG
  ingestG --> llmb
  analyzeG --> llmb
  llmb -- gRPC --> pi
  pi -. "auditor tools over HTTP" .-> api
  ingestG --> ws
  analyzeG --> ws
  api --> ws
  api --> chat
  ws --> index
  ingestPool -- "job progress" --> bus
  serialPool -- "job progress" --> bus
  index -- delta --> bus
  ws -- "records · trajectory" --> bus
  chat -- "chat events" --> bus
  bus --> clients
```

### Adding papers, end to end

```mermaid
sequenceDiagram
  autonumber
  participant R as Renderer
  participant A as FastAPI
  participant J as Jobs
  participant I as ingest worker
  participant S as analysis worker
  participant W as Workspace + index
  participant B as Bus → WS

  R->>A: POST /api/r/{slug}/papers
  A->>J: ingest(slug, inputs)
  J-->>R: job ids (HTTP response)
  loop one job per input, in parallel
    J->>I: submit
    I->>I: fetch · extract (pi subagent) · embed
    I->>W: merge paper (ledger step, author "pipeline")
    W->>B: delta (nodes/edges now visible)
    I->>B: job progress / done
    B-->>R: job · delta events
  end
  J->>J: last ingest done → timer (8 s)
  J->>S: analyze(slug)
  S->>W: questions · maps · answers · opportunities
  S->>B: job progress / done
  B-->>R: records · job events (UI refreshes in place)
```

## Processes

- **Electron main** (`ui/src/main/index.ts`) opens the window immediately — the renderer shows a boot screen (the app icon at 208 px with the same horizontal shimmer as the chat's "Working" line, no spinner) — then finds a free port, starts `pi-ml-research serve --port N` (dev: `backend/python/.venv/bin/pi-ml-research`; packaged: the PyInstaller binary in `Resources/backend`), waits for `PMR_READY <url>`, and hands the URL to the renderer through the preload bridge (the renderer polls `api-base` until it is set or the start fails). The app icon is `ui/build/icon-source.png`, pre-resized by `ui/scripts/make-icons.mjs` into `build/icon.png` (window/packaged), `build/icon.icns` (Dock/dmg) and `src/renderer/public/icon-256.png` (favicon, top bar, welcome, boot screen).
- **Backend** (`pi_ml_research/api.py`) serves HTTP for reads and commands and a WebSocket that streams events from the bus (`pi_ml_research/live.py`): `delta`, `records`, `job`, `ui`, `chat`, `research`, `trajectory`.
- **Chat** (`pi_ml_research/chat.py`) sends the **pi service** one `Prompt` per user message: the composed chat prompt (from the prompt fragments), the UI context (view, selection, focus), images, the chat model and the MCP servers to attach. It turns the streamed events into the UI's chat events (`start`, `init`, `thinking_start`, `thinking`, `thinking_end`, `text`, `tool`, `tool_result`, `done`, `error`) and saves the assistant turn as ordered `parts` (thinking / text / tool) so a reload keeps the same flow. `ui_*` tools post commands that the backend broadcasts; the renderer executes them (`runUiCommand` in `ui/src/renderer/src/lib/store.ts`).
- **pi service** (`agent/`, TypeScript; `agent/dist/agent.mjs` with its `node_modules`; in the packaged app `Resources/agent`, run by Electron's binary with `ELECTRON_RUN_AS_NODE`). Every model call goes through it. See below.

## The pi service

Started by the backend (`pi_ml_research/pi_service.py`) with a per-launch token (`PMR_PI_TOKEN`). It listens on **127.0.0.1 only**, on a free port, and prints `PMR_PI_READY <host:port>`. Every call must carry `authorization: Bearer <token>`. If the process dies, the next call starts it again (a call in flight fails with `UNAVAILABLE` and is retried once).

- **Contract:** `proto/pi/v1/pi.proto` (package `pi.v1`; fields are only added, breaking changes go to `pi.v2`). The TypeScript server loads it at runtime. The Python client is generated with `scripts/gen-proto.sh` into `pi_ml_research/pi_grpc/`. Rust generates a client in `build.rs` (`backend/rust/pi-client-example`: `PMR_PI_TOKEN=<token> cargo run -- 127.0.0.1:<port>`).
- **Chat:** `Prompt` streams one turn of the chat's pi session (`AgentSession`, one per chat: the chat prompt, the research and MCP tools, the enabled packages; no shell or file tools); `Abort`, `CloseChat`.
- **Pipelines:** `Complete` runs one pipeline model call as a **pi-subagents** child (`agent/src/pipeline.ts`). A headless pi-coding-agent session (the host) loads `pi-subagents` (pinned). Each role (extractor, auditor, namer, synthesizer, verifier, strategist) is a runtime agent built from the system prompt the backend sends, so a prompt override applies on the next call. A call is a structured delegation: the child answers with JSON valid against the request's schema, or the service asks again once with the validation error. Children inherit the host's providers (`claude-code`, `kimi-coding`, API-key providers) and credentials. At most `pi_concurrency` children run at once (Settings, default 4). The auditor's lookup tools (`search_entities`, `get_node`) come from `agent/src/child-tools.ts`, loaded into every child with pi-subagents' `registerRequiredChildExtensions`; other roles get no tools.
- **Backend side:** `llm/pi.py::PiBackend` is the pipelines' `LLMBackend`. Each job wraps it in a `RecordingBackend`, which adds every call (role, model, duration, cost, retries) to `job.calls`, shown in the Jobs list.
- **Packages:** pi packages shipped with the app (pinned in `agent/package.json`, catalog in `agent/src/packages.ts`), turned on or off in Settings → Packages (`settings.pi_packages`; defaults in `pi_service.PACKAGE_DEFAULTS`). The backend passes the enabled ids as `PMR_PI_PACKAGES` and restarts the service when they change. Each enabled package's pi extension is loaded into the subagent host and, through `registerRequiredChildExtensions`, into every pipeline child (merged with any registration a package makes itself). **billion-context** (on by default) adds context compression through a local proxy on 127.0.0.1; in the app its self-update (`ACP_AUTO_UPDATE=0`) and SQLite download are off and its config and sessions live in `<data>/pi/billion-context`. **opencode-pi** (on by default) registers an `opencode-cli` provider that runs the local OpenCode CLI: OpenCode's models, including the free ones, without an OpenCode login or key; models come from `opencode models`, so they are never hard-coded, and they appear as "OpenCode (CLI)" in Settings → Agent for the chat and every pipeline role (packages' providers are listed by `ListProviders` from the subagent host). The app runs `opencode` through a wrapper that gives it its own data folder (`<data>/pi/opencode/data`, with the user's OpenCode `auth.json` linked in), so another OpenCode install's database cannot break it. Further packages from the package review (#48), each with an on/off switch: **pi-web-access** (on: web search, page/PDF fetching), **@getpipher/vision** (on: images for text-only models), and off by default **pi-memory**, **pi-sleep-agent**, **pi-dynamic-workflows**, **pi-web-search**, **pi-mcp-adapter**, **LangSmith** and **Braintrust** tracing (they send data to those services). **pi-claude-bridge** is always loaded and has no switch: it runs the `claude-code` provider through the Claude Agent SDK (`agent/src/claude-code/provider.ts` maps `sonnet`, `opus` and `haiku` to the newest model of each family), keeps Claude Code's session in step with the chat's history, and loads the user's `~/.claude/settings.json`. Packages that register the same tools declare `conflicts` (pi-web-access and pi-web-search both add `web_search`): only the first enabled one loads, Health reports the other, and the Packages page turns the other off. Only packages that loaded cleanly in the host are required in pipeline children, so one failing package cannot stop the pipelines. The chat runs as a pi session too (`agent/src/chat.ts`, pi-coding-agent `AgentSession` with pi's shell and file tools off), so packages apply to the chat as well. billion-context compresses requests to API providers; `claude-code` models run through Claude Code, which it cannot rewrite.
- **Credentials:** `SetCredentials` (API keys and sign-ins, pushed by `pi_service.py` whenever they change), `GetSignIns`, and the sign-in flow `BeginLogin` / `AnswerLogin` / `Logout` (see Settings → Providers below).

## The chat agent (pi)

The loop is [pi](https://github.com/earendil-works/pi)'s `Agent` (`pi-agent-core`): it makes the turns, validates tool arguments, runs the tools, and emits events. One Agent per chat; its transcript is saved to `researches/<slug>/chat/pi/<chat>.json`.

- **Tools** (`agent/src/tools/research.ts`): `AgentTool`s with pi-schema parameters over the backend HTTP API — the same set and names as `pi_ml_research/mcp_server.py` (search, papers, lineage, similar, gap matrix, questions, answers, add/remove papers, opportunities, analysis, `ui_*`). External MCP servers (neurips-2026) are attached with `pi-mcp`'s client and wrapped as tools (`neurips_*`, `agent/src/tools/mcp.ts`).
- **Models**: pi-ai's built-in providers plus a **`claude-code` provider** (`agent/src/claude-code/`). Settings choose `chat_provider` and `models.chat`.

### Claude Code as a pi provider

`claude-code` is run by the [pi-claude-bridge](https://pi.dev/packages/pi-claude-bridge) package (pinned in `agent/package.json`), which drives the installed Claude Code through the Claude Agent SDK with your own login. `agent/src/claude-code/provider.ts` keeps the app's provider and model names and hands each call to the package. Claude Code gets pi's system prompt as its whole prompt, has none of its own tools and no MCP servers of its own, and reaches the app's tools through the package's bridge. The package writes Claude Code's session file from pi's history, so a chat keeps its context across restarts and model switches, and a process runs only for the length of a reply. It loads your `~/.claude/settings.json` (hooks included). Its settings file is written at service start into the service's pi folder.

**MCP servers on demand.** Servers that are switched on are loaded with every chat session. Switched-off servers are not: the agent gets three gateway tools (`agent/src/tools/mcp-on-demand.ts`), `mcp_turn_on` (its description lists each switched-off server and what it offers, from `McpServer.description` or a built-in line), `mcp_call` and `mcp_turn_off`. **Nothing switched off starts, so nothing is downloaded, without approval:** `mcp_turn_on` answers that the agent should suggest the server, and the chat asks under the reply (`components/AskCard.tsx`): **Yes, turn it on** (⌘↩; sends the next message with `approved_mcp` in its context, which allows that server for that reply), **Not now** or ✕ (remembered), and **Always on**. A server started this way is closed when the reply ends. `settings.mcp_auto_on` (default off) lets the agent start one without asking. Only servers in the app's list can be named. The tool set does not change when a server starts, so it works with every provider in the same reply.

**Paper mentions.** Every mention has a **PDF** button beside it (the viewer for a research paper; arXiv for others, or an arXiv title search when no id is known). Ids the tool results do not explain are looked up with `GET /api/papers/lookup`. In an assistant reply, a paper's id, title or coined short name ("LinearRAG") is an inline button (`lib/paperMentions.ts`, a remark plugin). Known papers are the research's own and those the reply's tools returned: the agent attaches `papers` (`id`, `title`, `year`) to each `tool_result`, read before the output is cut. A paper in the research (by id, or by title) opens in the paper drawer; any other (dashed) offers **Add to research** (arXiv id, else title), **Find related papers** and, for arXiv ids, **Open on arXiv**.

**Citations** (`citations.py`). Each research has a citation list in `<research>/citations.json`: title, authors, year, venue, arXiv/DOI/URL, a key (`surnameYearWord`). Entries are filled from the library or the literature corpus, or from what the caller states; unknown fields are left out, and the same work is not listed twice. `build` writes BibTeX, APA or Markdown. Served at `/api/r/{slug}/citations`, as `list_citations` / `add_citation` / `remove_citation` / `build_citations` for the agent and MCP clients, on the Citations page, and from “Cite” on a paper.

**Open PDFs and chat context.** Several PDFs stay open as tabs in the Files page (remembered per research), each keeping its place. The page on screen is the chat's default subject (`ui context.active_pdf`); the first message about a paper carries its facts (`GET …/pdf/context`: record, venue, sections, captions, code, contributions, questions, references). A selection takes over: text selected on a page (an invisible word layer from `GET …/pdf/words`), a figure/table/formula picked with “Ask about this” (`selected_part`), or a paper or node selected elsewhere. The composer shows which.

**References in replies.** "Figure 1", "Table 2", "Eq. 13", "§2.1", "page 3" and quoted passages in a reply are links (`lib/pdfRefs.ts`, matched in the UI, so any model and older replies work). The paper is the one the turn's tools read, else the one open when it was asked. A click asks `GET …/pdf/locate` (caption, equation number, heading or exact words; widened to the whole figure, table or formula by the layout model when installed), scrolls there and blinks.

**Zoom.** Pinching on a trackpad, or ⌘/Ctrl with the scroll wheel, zooms the pages (50–400 %) about the pointer; the percentage button returns to fit.

**Authors.** Clicking an author lists their papers (this research, other researches, the corpus). Each opens to its abstract with: add to research, read the PDF (or find it on arXiv), find related work, cite.\n\n**Pages in their own window.** A side-panel tab's right-click menu closes, moves or opens the page in a new window. That window is filled by a portal from the main renderer (`components/Popout.tsx`), so there is one store: the chat still takes the PDF open there as context, and reference links move it. It can be kept on top or docked back; closing it docks it. Code that looks into the document uses `lib/popout.ts`.

**Maths in replies.** `$…$`, `$$…$$`, `\(…\)` and `\[…\]` are rendered with KaTeX (`lib/math.ts`, `remark-math`, `rehype-katex`); prices such as `$5` and code are left as written.

**Errors in the chat.** A failed or stopped reply shows a card (`components/ChatError.tsx`): what happened in plain words, what to do, **Try again** (re-sends the last message), a settings shortcut for sign-in or model problems, and the raw message under Details. A stopped reply is not styled as an error. A failed tool call shows its first line without being opened.

**Steering.** While a reply is being written, Enter in the message box adds to it (`POST …/chats/{id}/steer` → pi's `session.steer`): pi hands it to the model after the current step, in the same turn; with Claude Code it is written to the CLI with the tool results. It shows as “Queued” until the model has it, then as your message inside the reply. A message still queued when the turn ends goes back into the box.

**Side chats.** Selecting text in a chat message offers “Ask in side chat”. It opens the Side chat page in the right panel: a separate chat session on the same research (`context.side_chat` carries the selection and the message it came from on the first turn). Side chats are saved like chats, flagged `side`, listed on that page, and never reopened as the main conversation.

**Paper links.** An ingest input that is a web link and not arXiv is downloaded (`sources/web.py`): a PDF directly, or a paper's page through its `citation_pdf_url` tag. Only public addresses are fetched, checked at every redirect, up to 100 MB. It then goes the same way as a local PDF.
**Interactive PDF** (`pdf_ai.py`, `components/PdfAi.tsx`). The magic button on the PDF viewer reads the paper page by page (a shimmer sweeps the whole viewer while it reads). Layout regions (figures, tables, formulas, algorithms) come from PaddleOCR's `PP-DocLayout_plus-L`, run as ONNX with onnxruntime (no Paddle install); the 124 MB model is downloaded once from a pinned Hugging Face revision and checked by SHA-256. Citations come from the PDF's own `cite.*` links and the entry at their destination, matched to the paper's known references; code links, research questions, contribution sentences and author names come from the PDF text. Everything runs locally and is cached per PDF (`library/analysis/`). On the page: “Ask about this …” attaches the crop to the chat box; a citation opens the paper menu; an author opens their papers (this research, other researches, literature corpus) and a graph; the venue is a tag with how it is known. Authors are matched by name only.

**Saved index.** `<research>/index/`: `index.bin` (snapshot, with `meta.json`: layout number, corpus files and each indexed record's version) plus `journal.sqlite`, the changes since it. Saving appends to the journal; the snapshot is rewritten when the index is rebuilt or the journal is long. On open: snapshot, then journal; rebuilt if a record changed, `INDEX_LAYOUT` was raised or a file cannot be read.

**Catalog.** `library/catalog.sqlite` (`catalog.py`) is built from the JSON records and follows every write: citations (`library.citing`) and full-text search (`library.search`). It can be deleted at any time.

**Large researches.** No response carries an unbounded graph: `/graph` is whole only up to 5000 nodes, else the most connected entities; `/subgraph` stops at `limit` nodes; `/overview` gives clusters of papers by method (the Graph page starts there above 300 papers). `/papers` returns at most 5000 rows, with `q`, `offset`, `limit`, `sort=added`. Vector fields of 20 000 or more are searched through an inverted-file index (`vectors.rs`).

**Rendering rules.** Components read the store through selectors (`useStore((s) => …)` or `useShallow`), never the whole store: a whole-store subscription re-renders on every update anywhere. Chat messages are memoised; the composer keeps its text locally and saves it after a pause; Timeline and Conversation both stay mounted. The paper and question maps are one 2D canvas (`lib/mapCanvas.ts`) that draws only when something changed and keeps its camera out of React state.

**PDF viewer and highlights** (`highlights.py`, `views/PdfPage.tsx`). The PDF viewer (a tab of the Files page, or the paper drawer's window) shows the pages of the PDF ingest saved, rendered to PNG by PyMuPDF, with highlight rectangles over them. A highlight (`<research>/highlights.json`: paper, page, rectangles as page fractions, quote, note) is made only where the quote's words are found in order in the PDF (line breaks and hyphenation allowed). The agent uses `read_pdf`, `highlight_text` (which opens the viewer on the passage through the `open_pdf` UI command), `list_highlights`, `remove_highlight`; the paper drawer has a “PDF” button. The PDF itself is never changed.

**OpenReview MCP.** `openreview` is added by default, switched off, so the agent can suggest it. It runs `openreview-mcp` from our fork (`mahdikhashan/openreview-mcp`) at a pinned commit; update the pin in `settings.py` after reviewing upstream changes. It helps write `openreview-py` code (method search, signatures, test examples); it does not fetch reviews or papers.

## Settings

The Settings dialog (`ui/src/renderer/src/components/Settings.tsx`, pages in `components/settings/`; opened from the button at the bottom of the left side panel or with ⌘,) has: **Providers**, **Agent** (models per role, model catalog, pipeline thresholds, system prompts), **General** (version, updates, data folder), **MCP servers**, **Tools** (a switch per tool) and **Appearance**. Plain settings live in `<data>/settings.json` (`pi_ml_research/settings.py`): `models`, `chat_provider`, `chat_reasoning` (pi thinking level), `providers` (provider id → offered for the chat; missing = on), `prompts`, pipeline thresholds, and `mcp_servers` (`[{name, command, args, env, enabled}]`; filled from the older `neurips_mcp`/`neurips_mcp_command` when absent).

- **OpenCode (CLI).** Settings → Providers has a card for the opencode-pi provider (`GET /api/agent/opencode`: path and `opencode --version`, no model call; model and free counts from `ListProviders`), with the switch that offers it for the chat and roles. **Database clash:** the OpenCode desktop app 2.x migrates `~/.local/share/opencode/opencode.db` to a layout the npm CLI 1.x cannot read ("Database is not empty and has no session table"). The app is not affected (it gives OpenCode its own data folder). For the CLI in a terminal, give it its own folder too (for example a `~/.local/bin/opencode` wrapper that sets `XDG_DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share/opencode-cli}"` and runs the real binary), or use the same major version as the desktop app; never delete the desktop app's database.
- **Free models.** `ListProviders` marks each model `free` (zero input and output price in pi's catalog, on a provider that is not plan-billed: token and coding plans, subscriptions and `claude-code` are excluded; `PLAN_BILLED` in `agent/src/runtime.ts`) and counts them per provider (`free_models`). Settings → Providers lists the providers with free models that are not set up yet under "Free models" (with an Add-key card), and Settings → Agent marks free models "(free)".
- **Models per role.** Settings → Agent picks a provider and a model for the chat and for each pipeline role. `models.<role>` is `{provider, id}`, or a bare id meaning `claude-code` (the older form).
- **Providers.** The list comes from the pi service (`GET /api/agent/providers` → `ListProviders`: pi-ai's providers that take an API key or offer a sign-in, plus `claude-code`, with models, thinking levels and whether each is configured).
- **Subscription sign-in** (Kimi Code; allowlist `SIGN_IN_PROVIDERS` in `agent/src/runtime.ts`). The card runs pi's own flow: `POST /api/agent/login/{provider}` starts it, `GET /api/agent/login/{id}` returns its events (a device code and link, prompts), `POST …/answer`, `DELETE …` cancels, `POST /api/agent/logout/{provider}`. Claude subscriptions are used only through the official CLI (`claude-code`), never as an OAuth token here. The tokens stay in the service's memory; Electron main reads them with `GET /api/secrets/sign-ins` (its token only) after a sign-in or sign-out and every 5 minutes (pi refreshes tokens on its own) and keeps them encrypted next to the API keys. Claude Code's card uses `GET /api/agent/claude-code` (`claude --version` and `claude auth status`, no model call). `POST /api/agent/refresh-models` runs pi-ai's `models.refresh()`.
- **API keys** never touch `settings.json`. The main process (`ui/src/main/secrets.ts`) encrypts them with Electron `safeStorage` (Keychain) into `userData/secrets.json`; the renderer can only `secrets:list` (provider ids), `secrets:set` and `secrets:delete`. Main pushes the decrypted set to `PUT /api/secrets` at startup and on every change, with a per-launch token it also passes to the backend as `PMR_SECRETS_TOKEN`. `PUT /api/secrets` carries `{api_keys, sign_ins}`. The backend keeps them in memory (`api_keys.py`) and pushes them to the pi service (`SetCredentials`), which puts them in pi's in-memory credential store. In a plain browser keys cannot be set.
- **MCP servers.** Defaults: `neurips-2026` and `arxivsignals` (today's arXiv papers from arxivsignals.io, `mcps/arxivsignals` in this repository, started with `uvx --from git+…#subdirectory=mcps/arxivsignals`). Defaults are added to existing settings once (`extensions.mcp_defaults_added`); a removed one stays removed. MCP servers that live in this repository go in `mcps/<name>/`, each its own package. `chat.py` sends the enabled entries with each prompt. Status is what the pi service last reported (a chat's `init` event, or `POST /api/agent/mcp-check`; read with `GET /api/agent/mcp-status`). `potentialpaper` (`mcps/potentialpaper`: potentialpaper.com's public read API, for submissions, reviews and score distributions) is added turned off. Also added, turned off, are the 22 `openpapers-<venue>` servers (`mcps/openpapers`: one stdio server per venue OpenPapers covers, reading each venue's open source live with a one-week disk cache, or local OpenPapers output from `OPENPAPERS_DATA`); `DEFAULT_MCP_DISABLED` in `settings.py` lists the defaults that start off. See `mcps/openpapers/README.md`.
- **Appearance.** Black / White / System = Mantine color scheme `dark` / `light` / `auto`, stored in `localStorage` (`pmr.color-scheme`). CSS colours are variables in `styles.css` switched by `[data-mantine-color-scheme]`; deck.gl and React Flow read `useIsDark()` (`lib/theme.ts`). The main process mirrors the choice (`theme:set` → `nativeTheme.themeSource`, `userData/theme.json`) for the title bar and window background.
- **Icons.** One set: Lucide line icons (`lucide-react`), used only through `components/Icon.tsx` (`<Icon name="settings" />`). Names are semantic (`branch`, `verified`, `like`); add a name there before using a new icon. Step kinds and branch kinds map to names in `lib/trajectory.ts` (`KIND_ICON`, `BRANCH_ICON`). Typographic characters in text (× in "3 × 4", arrows in prose, ⌘) stay as text.

**Environment variables** (Settings → Environment). Kept encrypted by the desktop app next to the API keys (`secrets.json`), pushed to the backend with them (`user_env.py`), and inherited by the pi service, which is restarted when they change. Names that change what code runs (`PATH`, `NODE_OPTIONS`, `DYLD_*`, …) or that the app relies on are refused. The page's LangSmith switch sets `LANGSMITH_TRACING` and turns on the LangSmith pi package, so both analysis runs (LangGraph) and the chat are traced. The package itself only starts on `TRACE_TO_LANGSMITH`, which `packages.ts` sets when `LANGSMITH_TRACING` is on.

## The shell: rail, center, pages

The renderer is a fixed three-region shell (no view switcher; the old Explorer/Lineage tabs and the closable chat panel are gone).

- **Left rail** (`views/trajectory/Sidebar.tsx` in a shell region): the trajectory navigation (filter + Branches, and Forks / Questions / Methods / Datasets / Evals only when they have entries; under **Others**, the chat's MCP servers and tools, each with a switch). No on-screen strip — it opens/closes only from the branch icon in the TopBar (where the old chat toggle was). Its inner edge is a drag handle for width (220–600 px, persisted as `railWidth` / `railPinned`).
- **Stop.** A click on the red Stop button asks the turn to stop (`POST …/chats/{id}/stop`, pi `Abort`). Holding it for 1.5 s force-stops (`?force=true`): the backend cancels its stream to the pi service so the turn ends at once ("Force-stopped."), then tells the service to abort and close that chat's session; the next message builds a new session from the saved transcript.
- **Look.** The left rail, the center pane and the right pages panel are each a rounded white card (14 px radius, 1 px border, no shadow, 4 px gaps) on the grey app background, and the top bar uses that same grey with no border, so it runs into the area around the cards; chat text is 14 px with a 1.65 line height. The UI font is Inter (the latin variable subset, `src/assets/fonts/inter-latin-wght-normal.woff2`, SIL OFL 1.1) with the system font as fallback. The card's header shows the research initial, `research / branch` and a `…` menu, and an icon switch between **Timeline** and **Conversation** (the chat).
- **Center** (`views/trajectory/Trajectory.tsx`): no chunky top toolbar — just a slim subbar with the checked-out branch/tip (or MCP status) and a **Timeline | Chat** switch (`centerView`, persisted; default Chat), so either the step list (oldest first) or the PR-style chat feed fills the pane. The Chat view (`views/trajectory/ChatFeed.tsx`) merges chat messages (right-aligned rounded user bubbles, plain assistant markdown with copy/branch/method/question/fork icons + timestamp), trajectory steps and jobs (muted compact rows) into one time-ordered centered column (`max-width: 780px`). An assistant turn renders as the ordered flow it happened in: a collapsible **Thinking** block (open while it streams, collapsed when done), text, and inline tool-call rows (spinner, then duration/error, click for the input), with the trajectory steps and jobs that ran during the turn interleaved between them by timestamp, and a shimmering **Working** line at the end while the turn is still running. When the assistant says it kept an idea (“saved this as an opportunity”), the word becomes an inline **opportunity** chip that opens the Opportunities page and flashes the matching card. A step row expands inline into **Step / Changes / Snapshot** (`StepBody`); the only next-step affordance is the small copy/branch/method/question/fork icon row on the last assistant reply (the old labeled action bar after the chat was a duplicate and is gone). There is no "New chat" button: a fresh chat session starts automatically when a new line of inquiry opens (branch, question, method, checkout, merge — `startChat()`). The composer is a rounded box containing the unstyled textarea, thumbnails, a "+" menu (**Add papers…** / **Add images…**), a **Research / Review** mode select (sent as `chat_mode` in `uiContext`), and a **model picker button** that opens a centered search modal (`components/ModelPicker.tsx`: Recent models in `localStorage`, provider groups with Free badges, and "+" / sliders shortcuts to Settings → Providers / Agent), and the send/stop button. Trajectory dialogs and the step/branch right-click menu are store-driven (`dlg`, `ctxMenu`) and mounted once in `App.tsx`.
- **Top bar** (`components/TopBar.tsx`): the left-rail toggle, the research picker and the New… menu on the left; on the right the **Inbox** (`components/AnalyseInbox.tsx`: the analysis of the open research waits there with a trigger button; analysis never starts by itself) and the pages-panel toggle (plus the green update button when an update is ready). Settings is the footer of the left rail (⌘,). The **Analyse** line (text with an inline button) is the last item of the chat feed, shown when there are changes since the last analysis and none is running.
- **Right pages** (`views/PagesPanel.tsx` in a shell region): closing the last page closes the panel; the Explorer subpages (Papers, Questions — each showing either the map or the list via a toggle — plus Categories and Opportunities with branch/method/question/fork/chat action icons), the remaining Lineage subpages (Graph, Gaps) and **Jobs** (`views/JobsPage.tsx`: an expandable list of jobs whose expanded output — progress, error, calls — sits on a dimmer background). The same interactive **`JobCard`** (`components/JobCard.tsx`) renders jobs inline in the chat feed: a live ticking elapsed timer (total duration once finished), progress bar, **Cancel** while queued/running and **Retry** when failed/cancelled. Open/closes only from the TopBar icon before Settings; inner edge drag-resizes (340–960 px, persisted as `pagesWidth` / `pagesPinned`). With no page open, a centered picker lists all seven pages; with pages open, "+" is a dropdown menu anchored to the tab bar that adds a page without hiding the panel. The TopBar also has icon-only New research ("+") and a conditional Analyse icon (enabled and highlighted when `needsAnalyse` detects unanalysed papers/changes since the last `analysis_completed` step). `PreviewBanner` shows above the pages while a step snapshot is previewed.

The chat's `ui_*` tools were remapped, not renamed: `ui_set_view` opens the corresponding page, `ui_show_trajectory` selects the step in the center, `ui_highlight_gap` opens the Gaps page. `uiContext()` keeps its field names (`view: 'trajectory'`, `explorer_tab` = the active explorer page, `lineage_tab` = graph / gaps / trajectory) so prompts need no changes.

### The pages in detail

- **Trajectory** (the center, `views/trajectory/Trajectory.tsx`), laid out like a git client. The step list shows one row per step, oldest first; its lane graph comes from `lib/lanes.ts`, a pure git-log lane layout, and rows are virtualised. Branch actions open from the icon row on the last assistant reply (or the step/branch right-click menu); each is a single request to the trajectory API and a dialog from `views/trajectory/Dialogs.tsx`. The bottom pane's step tabs (**Step** — refs that open their page, links with basis badges, comments and likes for the step and for any branch whose head it is; **Changes** — the diff against the first parent; **Snapshot**) render the selected step (`StepDetail.tsx`).
- **Graph** is the paper/method DAG. A basis filter (citation, method, similarity, dataset, task) maps edge kinds to bases: `cites` is citation; `introduces`, `uses`, `extends`, `compares` and `originates_in` are method; `evaluates_on` is dataset; `addresses` is task. "Similarity" fetches `GET similar-links` for the papers on screen and draws dashed `similar_to` edges. Clicking a paper selects every node and link on a path through it — ancestors and descendants, through papers, methods, datasets and tasks — highlights them (everything else dims) and sends the set to the chat as its selection context (`uiContext().selection`); clicking the background empties the selection, clearing the highlight and the context. A click never opens the paper; the paper opens from the node's right-click menu. Links attach to a node's left/right sides (the graph is ranked right-to-left), not its top/bottom.
- **Gaps** (`components/GapMatrix.tsx`, full page): method × dataset (or task) coverage over every paper in the research. Dashed cells are candidate gaps; click a filled cell to select its papers, an empty one to ask the chat. The chat's `ui_highlight_gap` opens this page.

**Preview.** The store (`lib/store.ts`) holds `trajectory`, `selectedStep` and `preview`. "Preview in Explorer" (the Snapshot tab) loads `GET snapshot?step=` into `preview`. The Papers and Questions pages then show the snapshot's papers and questions, read-only, under a banner with *Exit preview* and *Check out*. Live data is untouched, and exiting brings it back. The store refetches `GET trajectory` when a research opens and on each `trajectory` WebSocket event. `uiContext()` sends `branch`, `tip` and `selected_step` to the chat. Comments and likes (`components/Annotations.tsx`) also appear on questions and opportunities. Their author is `settings.user_name` (Settings → General → Your name).

**Renderer-only dev without the trajectory API:** add `&mock=trajectory` to the dev URL. `views/trajectory/mock.ts` then answers the trajectory endpoints from fixtures, and every other request still goes to the backend. Writes are logged to the console and to `window.__pmrMock.log`. The mock is a separate chunk that the app never loads.

## The live index (Rust)

`backend/rust/pi-ml-research-index` holds, per research:

- a typed graph (petgraph StableDiGraph) with **soft removal**: nodes are flagged, not deleted, so removal is undoable. Visibility is derived: papers/questions unless removed; methods/datasets/tasks when linked to a visible paper; cited `ref` nodes when linked to anything visible.
- flat cosine vector stores per field (`paper`, `problem`, `method_text`, `entity`)
- incremental BM25 (same tokenisation as the NeurIPS MCP server)
- coverage matrices (method × dataset, × task)

`Index.apply(ops)` takes JSON operations (`upsert_node`, `add_edge`, `remove_node`, `restore_node`, `set_text`, …) and returns a **delta** — nodes/edges that became visible or hidden — which the backend broadcasts and the UI applies in place. Snapshots are saved with bincode; if a snapshot is missing or stale, the index is rebuilt from the ledger-derived state and the paper library.

## Trajectory

A research's history is a git-style commit DAG over its ledger (`pi_ml_research/trajectory.py`). Each ledger line is a **step**: `id`, `parents` (two for a merge), `branch`, `kind` (the event type), `title`, `author`, `at`, `payload` (the event's own fields), `refs` (papers, methods, questions, opportunities it touches) and an optional `status` (`verified` / `disputed` for analysis steps). A **branch** is a named line of inquiry; its head is its newest step, or its base until it has one. The **tip** is the head of the checked-out branch (`HEAD`) and is what the workspace shows.

- **Migration.** Ledger lines written before trajectories have no step fields. On read they become a linear `main` with deterministic ids (`"s_" + sha1(f"{slug}:{line_no}:{line}")[:12]`, 0-based line number, the line as stored), so the ids are stable across restarts. Lines are never rewritten; new lines are written as whole steps.
- **State at a step** (`state_at`) folds every ancestor of the step in ledger order: papers (in order), removed, aliases, the researcher's own questions and methods, and opportunity ids. A merge step's ancestors include both sides, so a merge is the union of both, with the later step winning (the source's removals apply). Analysis results (`analysis.json`) are not per branch.
- **Every mutation is a step.** `Workspace._ledger()` appends to the checked-out branch. The author is `settings.user_name` for requests from the UI, the `X-PMR-Author` header when one is sent (the MCP server sends `chat`), and `pipeline` for background jobs (ingest, analysis).
- **Node timestamps.** Every node's `attrs` carry `added_at` / `added_by` / `added_step` (the first step on the checked-out branch that introduced it: `paper_added`, a `corpus_loaded` that added the paper, `question_asked`, `method_added`) and `updated_at` (the latest step touching it). They are derived from the same ledger fold as the state and merged in on every rebuild and live upsert (`Workspace._stamp`), so nothing extra is stored in the ledger or the Rust snapshot and the values are deterministic across checkouts and rebuilds. `GET /api/r/{slug}/node/{id}` returns the node with its `history` (steps that introduced/changed/removed/restored it, newest first) and `GET /api/r/{slug}/changes` lists recent changes (optionally `kind=papers|methods|questions|opportunities|analysis`) with resolved node labels; the agent tools expose the same through `added_at` on `list_papers` / `get_paper` / `list_questions`, `get_node` (attrs + history) and the new `recent_changes`.
- **Checkout** sets `HEAD`, replaces the derived state with `state_at(tip)`, rebuilds the Rust index (its `rev` keeps increasing across rebuilds) and publishes `records {reload: true}`. The rebuild is skipped when the state is unchanged.
- **Questions and methods.** `POST questions` opens `q/<slug>` from a step, checks it out and adds a `question_asked` step plus a user question (`origin: "user"`, node `q:uq-<slug>`; analysis clustering never touches it). `POST methods` opens `m/<key>` and adds a `method_added` step plus a method node (`attrs.origin: "user"`, visible on its own) with `extends` (basis method) or `cites` (basis citation) edges to what it builds on. `POST datasets` opens `d/<key>` with a `dataset_added` step and a dataset node (`d:<key>`, `attrs.origin: "user"`); the methods/papers in `used_by` get an `evaluates_on` edge to it (basis dataset). `POST evals` opens `e/<key>` with an `eval_added` step and a task node (`t:<key>`, `attrs.is_eval`) that `evaluates_on` its datasets, while the methods/papers it scores `address` it (basis task). The fold, `state.json`, checkout, merge and fork carry `datasets` and `evals` next to `methods`.
- **Chat tools on and off.** `disabled_tools` in settings lists tool names the chat must not have (research tools by name, MCP tools as `<server>_<tool>`). It goes to the pi service in `PromptRequest.disabled_tools` and the agent filters its tool list (a changed list builds a new session, history kept). `McpStatusResponse.tool_names` (also in `GET /api/agent/mcp-status`) lists each server's tools after a chat start or a server check. The side panel's Others group and Settings → Tools edit the same list; servers use `mcp_servers[].enabled`.
- **Merge** appends a `merge` step on the target with parents `[target head, source head]` and marks the source `merged_into`. **Fork** creates a new research whose first steps are `research_created` and `fork` (the `fork` payload carries the seeded state), with `research.json.forked_from = {research, step, name}`; the source lists it in `forks.json`. Analysis, map positions and the opportunities in that state are copied.
- **Annotations** (comments and likes on a branch, step, question or opportunity) live in `annotations.jsonl` and never change state. One like per author per target.
- **Links and basis.** `GET steps/{id}` returns the graph links around the step's refs from the live index, each with a basis: `citation` (`cites`), `method` (`introduces`, `uses`, `extends`, `compares`, `originates_in`), `similarity` (`similar_to`), `dataset` (`evaluates_on`), `task` (`addresses`), `question` (`asks`). `similar_to` links are never stored: `GET similar-links` computes them with the index's `knn_id` on the `paper` field above a threshold.
- **Live.** Every new step, branch, checkout, merge, fork or annotation publishes `{"type": "trajectory", "research": slug}`.

Endpoints (under `/api/r/{slug}`): `GET trajectory`, `GET steps/{id}`, `GET snapshot?step=`, `POST branches`, `POST checkout`, `POST questions`, `POST methods`, `POST merge`, `POST fork`, `GET|POST annotations`, `DELETE annotations/{id}`, `GET similar-links`.

**Changes the agent proposes** (`agent/src/tools/changes.ts`, `lib/proposals.ts`). For branches, questions, methods, datasets, evals, forks, merges, switches, edits, removals and restores the agent has `propose_*` tools that change nothing; the chat asks under the reply and the UI performs an approved one, building the request from the tool's arguments. Removing is soft: a branch is archived (`PATCH …/branches/{name}`, hidden from the list, restorable from the Archived section), a node is removed in the ledger (restorable). `PATCH …/items/{id}` edits your own methods, datasets, evals and questions; the edit is a new step. External MCP clients keep `remove_node` and `restore_node`.

## Storage

See [data-format.md](data-format.md). In short: the **library** holds each extracted paper once (JSON + Markdown mirror + embeddings), shared by all researches. A **research** holds an append-only `ledger.jsonl`, derived `state.json`, `analysis.json`, `opportunities.jsonl`, the index snapshot, chats, attachments, and agent-readable views (`views/*.jsonl`, `q/*.md`, `llms.txt`).

## Pipelines

See [pipeline.md](pipeline.md).

## Adding a backend (another harness or an API)

Every model call goes through pi, so a new model service is a **pi provider**, and it then works for the chat and for every pipeline role (Settings → Agent). pi-ai ships many providers. One it does not ship is added in `agent/src/runtime.ts` (`models.setProvider`) and registered with the subagent host in `agent/src/pipeline.ts` (`pi.registerProvider`). For tests, the pipelines still accept any `LLMBackend` (`pi_ml_research/llm/base.py`) through `ingest(..., backend=...)` / `analyze(..., backend=...)`. A provider pi-ai does not ship is added in `agent/src/index.ts` with pi-ai's `createProvider()` (see `agent/src/claude-code/provider.ts` for a full example: a provider whose stream function drives a CLI instead of an HTTP API).

## Literature retrieval

`pi_ml_research/retrieval/` is a global search engine over a large paper corpus (title, abstract, metadata), separate from any research: Parquet corpus, optional enrichment (rules or the `enricher` role), an embedded Qdrant collection with five named vectors plus BM25, hybrid search with reranking, and `corpus_*` tools served by `/api/retrieval/*`, the MCP server and the chat agent. See `docs/retrieval.md`.

## Updates

The installed macOS app updates itself; users do not re-download the dmg. Code: `ui/src/main/updater.ts` (main process), the **General** panel in Settings, the update bar and the release-notes modal (`ui/src/renderer/src/components/Settings.tsx`, `UpdateBar.tsx`, `Updates.tsx`).

**Why not Squirrel.Mac / electron-updater.** The builds are not signed with an Apple Developer ID, and Squirrel.Mac (which electron-updater's `MacUpdater` uses) refuses to install into an unsigned app. So the app swaps its own bundle. Files the app downloads itself (Node/`net.fetch`) carry no quarantine flag, so Gatekeeper does not block the new bundle; the installer still runs `xattr -dr com.apple.quarantine` on it.

**Release contract** (published by CI as a public GitHub Release of `mahdikhashan/pi-ml-research`, tag `v<version>`):

- `latest-mac.yml` (electron-builder format: `version`, `files[].url|sha512|size`, `path`, `sha512`, `releaseDate`), read from `https://github.com/mahdikhashan/pi-ml-research/releases/latest/download/latest-mac.yml`. `sha512` is base64.
- `pi-ml-research-<version>-arm64-mac.zip` with `pi-ml-research.app` at its root (`ditto -c -k --sequesterRsrc --keepParent`).
- `release-notes.md` (Markdown, shown in *What's new*).
- Versions are `MAJOR.MINOR.PATCH` and must equal the bundle's `CFBundleShortVersionString`.

**Flow.** With *Automatic updates* on, the app checks 10 s after start and then once every 24 hours; *Check for updates* works always. If the feed's version is newer: download the zip to `userData/updates/<version>/` (streamed, progress in %), check size and sha512, extract with `ditto -x -k`, check that the bundle's `CFBundleShortVersionString` equals the version, fetch `release-notes.md`, state **ready**. Only the newest prepared update is kept. A prepared update survives a relaunch (no new download).

**Install.** On quit (`before-quit`) or **Restart**, the app writes `userData/updates/install.sh` and runs it detached. The script waits for the app's PID to exit and for helper processes started from the bundle (Python backend, pi agent) to end, copies the new bundle next to the old one, swaps them with two renames (the old one is restored if the second fails), clears quarantine, deletes the old copy and, for Restart only, relaunches with `open -n`. It logs to `userData/updates/install.log`; on failure it writes `userData/updates/install-failed`, and the next launch shows that error. The running bundle is found from `app.getPath('exe')` (`…/X.app/Contents/MacOS/X`). If the app runs translocated (`/AppTranslocation/`), from a disk image, or from a folder it cannot write to, it does not try and shows *Move pi-ml-research to Applications to enable updates.*

**Update bar.** When an update is ready, a full-width bar is the window's first row, above the top bar, in the title-bar area (84 px left inset for the traffic lights; a window drag region): *pi-ml-research v1.4.0 is out with 3 new features, 2 bug fixes, and 1 other change.*, then *Release notes* (the prepared version's notes in the release-notes modal; GitHub release page if the bridge has no notes), *Restart now* and ×. The counts are the top-level `- ` items under each `## ` heading of the cached `release-notes.md` (Features / Fixes / anything else; nested bullets and `**Breaking:**` prefixes do not change the count); without countable notes the sentence is *pi-ml-research v1.4.0 is ready.* × hides the bar for that version (localStorage `pmr.updateBar.dismissed`); a newer version shows it again. While a download runs the bar shows its progress (× hides that for the session). `#root` is a flex column (bar, top bar, `.shell`), so the extra row never overflows the window.

**State** (`userData/updater.json`): `{ auto, lastCheck, lastSeenVersion }`. *What's new* is shown once, when the app first runs a version newer than `lastSeenVersion`, from the cached `updates/<version>/release-notes.md` (fallback: fetch it, then a link to the GitHub release).

**IPC** (`window.pmr.updates` in the preload): `updates:get-state`, `updates:check`, `updates:restart`, `updates:set-auto`, `updates:whats-new`, `updates:notes` (`{ version, notes | null, url }` of the prepared update, or null), and `updates:state` events. State: `{ status: idle | disabled | checking | available | downloading | ready | up-to-date | error, current, latest?, progress?, error?, auto, lastCheck?, releaseNotesUrl, summary? }`; `summary` (`{ features, fixes, other }`) is set for the prepared version when its notes have items. In a plain browser (`?api=`) there is no bridge: General shows *Version dev* and no update controls.

**Testing without a release.** In dev the updater is off unless `PMR_UPDATE_FEED` is set, and it never replaces the dev app. Dev state lives in `userData/updater-dev/`.

```sh
# A feed folder holds latest-mac.yml, the zip and release-notes.md (assets sit next to latest-mac.yml).
PMR_UPDATE_FEED=/path/to/feed            # folder or http(s) URL
PMR_UPDATE_CURRENT_VERSION=0.1.0         # pretend to be this version
PMR_UPDATE_TARGET=/tmp/fake-apps         # optional: install into /tmp/fake-apps/pi-ml-research.app
cd ui && npx electron-vite build && npx electron .
```

Without `PMR_UPDATE_TARGET` the update stops at *ready* and the log says what the install would do. `updater.ts` imports no Electron code at runtime, so `node` (with type stripping) can import it and drive `Updater` directly.

## Where Rust goes next

Rust is used where an incremental structure must stay fast as a research grows (the index). Candidates when measurements call for them: bulk PDF/section parsing, an ANN index for corpora far beyond 10k papers, and layout for very large graphs.

## Auto model

Choosing **Auto** as the chat model or as a pipeline role's model (`provider: "auto", id: "auto"`) lets `agent/src/router.ts` pick a model for each chat message and each pipeline call. Among the providers that are signed in and switched on, it takes the models strong enough for the task (the role, or what the message asks for) with room for the request and its images, ordered cheapest, then fastest, then strongest. Free models come first, then plan-covered ones (Claude Code), then paid ones by price. When a model fails, the next choice is tried (in the chat only if nothing was shown yet) and the failed one rests for ten minutes. The chat shows the model and the reason under the reply; pipeline choices are in `agent.log`.

pi's catalog has no benchmark or latency figures, so strength and speed are estimated from the model's name and price; speed is corrected by the calls made since the service started.

**Files page** (`views/FilesPage.tsx`). One viewer in the right panel for what a research holds as files: a tree on the left (the code of a branch, with a branch picker and a filter, and a "Papers" folder of the papers read from a PDF) and tabs on the right, PDFs first, then code files. A tab is a PDF (`pdfs`, `pdf`) or a code file (`codeTabs`, `file`; remembered per research); `viewing` says which kind is shown. The chat's `open_pdf` and `open_file` UI commands, the paper drawer's PDF button and a tree row all open a tab here; `ui context.active_pdf` is set only while a PDF is the tab on show. The tree can be hidden (`pmr.fileTree`). The page that used to be called PDF is gone: a saved `pdf` page id opens Files.

**Tables from the chat** (`tables.py`, `lib/tables.ts`, `views/TableView.tsx`, `views/trajectory/ChatTable.tsx`). A Markdown table in a reply gets a bar on hover: open it in Files (a tab with search, sorting by column, copy and download as CSV), save it with the research, or download it. Saved tables are `<research>/tables.json` (`GET/POST /api/r/{slug}/tables`, `PATCH/DELETE …/tables/{id}`; title, columns, rows of text), not ledger steps, and are listed under "Tables" in the Files tree. An open table that is not saved lives only in the page (`tables`, `tableActive`) and goes with a reload. Cells are plain text: links and formatting in the reply's table are not kept.
