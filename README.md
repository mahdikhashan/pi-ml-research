# pi-ml-research

A small desktop harness for finding **research gaps and opportunities** in machine-learning papers.

You feed it papers — one at a time or as a group, related or not. It reads each one in full with Claude Code and turns it into an agent-readable record: type, problem, methods (with the paper each method comes from), datasets, headline results, limitations and future work, every item backed by a quote. On top of those records:

- **Research questions** — papers that attack the same problem are grouped, and each question gets a **checked answer**: where the papers agree, where they disagree and why, and what none of them tests (gaps). A second model verifies every claim against the evidence.
- **Lineage** — methods are linked to the papers they originate in, so you can trace what a paper builds on and who builds on it.
- **Gap matrix** — method × dataset (or × task) coverage; empty cells between well-used rows and columns are candidate gaps.
- **Opportunities** — ranked, evidence-backed openings (combine, transfer, fix a limitation, new benchmark, formalize, resolve a conflict).
- **Chat** on the left that sees and drives the workspace on the right: it selects papers, opens lineages, highlights gaps, adds or removes papers, and accepts pasted images (figures, tables, diagrams). The chat's agent loop runs on [pi](https://github.com/earendil-works/pi) (`pi-agent-core`), with Claude Code doing the model work in the background — or any other pi-ai provider (Anthropic API, OpenAI, Gemini, Ollama, …).

It builds on the [NeurIPS 2026 explorer](https://jalammar.github.io/neurips_2026/) (its per-paper fields, research questions and checked-answer format; data via [neurips-2026-mcp-server](https://github.com/mahdikhashan/neurips-2026-mcp-server)), runs its chat agent on [pi](https://github.com/earendil-works/pi) (MIT: `pi-agent-core`, `pi-ai`, `pi-mcp`), and borrows ideas — not code — from [learnharness](https://github.com/amosblomqvist/learnharness) (prompt composition from fragments; extractor → auditor → merger; Claude Code as a pi provider).

## Layout of the app

| Left | Right |
|---|---|
| **Chat** (drag the edge to resize, × to close, 💬 to reopen; a drawer on narrow windows) | **Explorer** — map + list (papers by topic / problem / method), Questions, Categories, Opportunities · **Lineage** — DAG of papers, methods, datasets around a selection, with the gap matrix |

Top bar: research switcher, **New research** (empty / the whole graph / data such as NeurIPS 2026), **Add papers**, Explorer | Lineage, **Analyse**, Jobs, Prompts.

Every change (a paper finishing extraction, a removal, an analysis) arrives as a live delta from the Rust index: the map, list, graph and matrix update without a reload. Removing a node is undoable.

## Install (macOS)

Download the `.dmg` from the [latest release](https://github.com/mahdikhashan/pi-ml-research/releases/latest), open it and drag **pi-ml-research** to Applications.

The app is not signed with an Apple Developer ID, so macOS may refuse the first launch with **"pi-ml-research" is damaged and can't be opened. You should move it to the Bin (Trash).** The download is fine; macOS only marks files downloaded by a browser. Don't move it to the Bin. Clear the mark once, in Terminal:

```bash
xattr -dr com.apple.quarantine /Applications/pi-ml-research.app
```

Then open the app as usual. Alternatively, right-click the app → **Open** → **Open**, or System Settings → Privacy & Security → **Open Anyway**. After that the app updates itself, and there is nothing to repeat. More in [docs/releasing.md](docs/releasing.md#installing-an-unsigned-build).

## Requirements

- macOS (the build script targets Apple Silicon; dev works wherever Electron runs)
- [Claude Code](https://claude.com/claude-code) CLI, signed in — the default model provider for the pipelines and the chat, through pi. Other providers (API keys, or a Kimi Code sign-in) can be set per role in Settings.
- [uv](https://docs.astral.sh/uv/), Node 20+, Rust (`brew install rustup && rustup default stable`)

## Run

```bash
scripts/dev.sh
```

builds the Rust index into the Python env, generates schemas/types, and starts Electron (which starts the backend).

Headless / CLI:

```bash
cd backend/python
uv run pi-ml-research create "Transformers"                 # prints the slug
uv run pi-ml-research add transformers 1706.03762 1810.04805 # arXiv ids, URLs, PDF paths or titles
uv run pi-ml-research analyze transformers
uv run pi-ml-research lineage transformers arxiv:1810.04805
uv run pi-ml-research gaps transformers
```

Data lives in `~/Library/Application Support/pi-ml-research` (an older `MRH` folder is moved there on first start) (override with `PMR_DATA_DIR`).

## Chat model

The chat runs on pi, so its model is a setting (`settings.json` in the data folder):

```json
{ "chat_provider": "claude-code", "models": { "chat": "sonnet" } }
```

`claude-code` (default) uses your Claude Code login (`sonnet`, `opus`, `haiku`). Any pi-ai provider works instead, e.g. `"chat_provider": "anthropic"` with `"chat": "claude-sonnet-4-5"` and `ANTHROPIC_API_KEY` set; the tools and the UI stay the same.

## App icon

`ui/build/icon.svg` is the source. `node ui/scripts/make-icons.mjs` regenerates `ui/build/icon.png` and the macOS `ui/build/icon.icns`; the app also uses the SVG in its top bar and as favicon (`ui/src/renderer/public/`).

## Build a Mac app

```bash
scripts/build-mac.sh   # -> release/pi-ml-research-<version>-arm64.dmg (unsigned) + update zip, latest-mac.yml, notes
```

## Releases

Every merge to `main` builds the Mac app on GitHub Actions and publishes a [GitHub Release](https://github.com/mahdikhashan/pi-ml-research/releases) with the `.dmg`. Versions follow [semver](https://semver.org/) and are computed from [Conventional Commit](https://www.conventionalcommits.org/) messages since the last release (`feat:` → minor, `fix:` and others → patch, `!` / `BREAKING CHANGE:` → major). Builds are unsigned: on first launch, right-click the app → **Open**, or run `xattr -dr com.apple.quarantine /Applications/pi-ml-research.app`. Details: [docs/releasing.md](docs/releasing.md).

## Repository

```
agent/                 TypeScript: the chat agent — a pi Agent with a Claude Code provider, research tools, MCP tools
backend/python/pi_ml_research     Python: schema, pipelines (LangGraph), Claude Code backend, prompts, API, MCP server, chat
backend/rust/pi-ml-research-index Rust (PyO3): incremental graph + vector + BM25 + coverage index with deltas
ui/                    Electron + React + Mantine; deck.gl map, React Flow lineage
schema/                JSON Schema generated from the Pydantic models (source of truth: pi_ml_research/schema.py)
docs/                  architecture, data format, pipeline, prompts
```

Start with [docs/architecture.md](docs/architecture.md). Features are developed from spec issues (see `.github/ISSUE_TEMPLATE/feature-spec.yml`).

## Status

Proof of concept. No test suite yet. No licence has been chosen yet.

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Third-party components keep their own licenses.
