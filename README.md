# Minimal Research Harness

A small desktop harness for finding **research gaps and opportunities** in machine-learning papers.

You feed it papers — one at a time or as a group, related or not. It reads each one in full with Claude Code and turns it into an agent-readable record: type, problem, methods (with the paper each method comes from), datasets, headline results, limitations and future work, every item backed by a quote. On top of those records:

- **Research questions** — papers that attack the same problem are grouped, and each question gets a **checked answer**: where the papers agree, where they disagree and why, and what none of them tests (gaps). A second model verifies every claim against the evidence.
- **Lineage** — methods are linked to the papers they originate in, so you can trace what a paper builds on and who builds on it.
- **Gap matrix** — method × dataset (or × task) coverage; empty cells between well-used rows and columns are candidate gaps.
- **Opportunities** — ranked, evidence-backed openings (combine, transfer, fix a limitation, new benchmark, formalize, resolve a conflict).
- **Chat** on the left that sees and drives the workspace on the right: it selects papers, opens lineages, highlights gaps, adds or removes papers, and accepts pasted images (figures, tables, diagrams).

It builds on the [NeurIPS 2026 explorer](https://jalammar.github.io/neurips_2026/) (its per-paper fields, research questions and checked-answer format; data via [neurips-2026-mcp-server](https://github.com/mahdikhashan/neurips-2026-mcp-server)) and borrows ideas — not code — from [learnharness](https://github.com/amosblomqvist/learnharness) (prompt composition from fragments; extractor → auditor → merger).

## Layout of the app

| Left | Right |
|---|---|
| **Chat** (drag the edge to resize, × to close, 💬 to reopen; a drawer on narrow windows) | **Explorer** — map + list (papers by topic / problem / method), Questions, Categories, Opportunities · **Lineage** — DAG of papers, methods, datasets around a selection, with the gap matrix |

Top bar: research switcher, **New research** (empty / the whole graph / data such as NeurIPS 2026), **Add papers**, Explorer | Lineage, **Analyse**, Jobs, Prompts.

Every change (a paper finishing extraction, a removal, an analysis) arrives as a live delta from the Rust index: the map, list, graph and matrix update without a reload. Removing a node is undoable.

## Requirements

- macOS (the build script targets Apple Silicon; dev works wherever Electron runs)
- [Claude Code](https://claude.com/claude-code) CLI, signed in — it is the LLM backend (`claude -p`)
- [uv](https://docs.astral.sh/uv/), Node 20+, Rust (`brew install rustup && rustup default stable`)

## Run

```bash
scripts/dev.sh
```

builds the Rust index into the Python env, generates schemas/types, and starts Electron (which starts the backend).

Headless / CLI:

```bash
cd backend/python
uv run mrh create "Transformers"                 # prints the slug
uv run mrh add transformers 1706.03762 1810.04805 # arXiv ids, URLs, PDF paths or titles
uv run mrh analyze transformers
uv run mrh lineage transformers arxiv:1810.04805
uv run mrh gaps transformers
```

Data lives in `~/Library/Application Support/MRH` (override with `MRH_DATA_DIR`).

## Build a Mac app

```bash
scripts/build-mac.sh   # -> ui/dist/Research Harness-<version>-arm64.dmg (unsigned)
```

## Repository

```
backend/python/mrh     Python: schema, pipelines (LangGraph), Claude Code backend, prompts, API, MCP server, chat
backend/rust/mrh-index Rust (PyO3): incremental graph + vector + BM25 + coverage index with deltas
ui/                    Electron + React + Mantine; deck.gl map, React Flow lineage
schema/                JSON Schema generated from the Pydantic models (source of truth: mrh/schema.py)
docs/                  architecture, data format, pipeline, prompts
```

Start with [docs/architecture.md](docs/architecture.md). Features are developed from spec issues (see `.github/ISSUE_TEMPLATE/feature-spec.yml`).

## Status

Proof of concept. No test suite yet. No licence has been chosen yet.
