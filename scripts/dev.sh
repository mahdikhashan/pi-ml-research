#!/usr/bin/env bash
# Development: build the Rust index into the Python env and the pi agent sidecar, then start the
# Electron app (which starts the Python backend; the backend starts the agent).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH"

command -v uv >/dev/null || { echo "uv is required: https://docs.astral.sh/uv/"; exit 1; }
command -v cargo >/dev/null || { echo "Rust is required: brew install rustup && rustup default stable"; exit 1; }
command -v claude >/dev/null || echo "warning: Claude Code CLI not found on PATH; extraction and chat will fail"

echo "==> Python env + Rust index (maturin, via uv)"
(cd "$ROOT/backend/python" && uv sync --reinstall-package pi-ml-research-index)

echo "==> pi agent sidecar (agent/)"
(cd "$ROOT/agent" && { [ -d node_modules ] || npm install; } && npm run build >/dev/null)

echo "==> JSON Schema + TS types"
(cd "$ROOT/backend/python" && uv run pi-ml-research export-schema >/dev/null)
(cd "$ROOT/ui" && [ -d node_modules ] || npm install)
(cd "$ROOT/ui" && npm run types >/dev/null)

echo "==> Electron (backend starts automatically)"
cd "$ROOT/ui" && npm run dev
