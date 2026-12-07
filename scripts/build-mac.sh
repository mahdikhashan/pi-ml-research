#!/usr/bin/env bash
# Build a macOS .dmg (arm64, unsigned):
#   1. Rust index wheel (maturin, release) installed into the Python env
#   2. Python backend frozen with PyInstaller (one folder: backend/dist/pi-ml-research-backend)
#   3. pi agent sidecar bundled (agent/dist/agent.mjs); Electron app packaged with electron-builder,
#      backend and agent bundled as resources
# Output: ui/dist/pi-ml-research-<version>-arm64.dmg
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH"
[ "$(uname)" = "Darwin" ] || { echo "macOS only"; exit 1; }

echo "==> 1/3 Python env with release Rust index"
cd "$ROOT/backend/python"
uv sync --reinstall-package pi-ml-research-index
uv run pi-ml-research export-schema >/dev/null

echo "==> 2/3 Freeze backend (PyInstaller)"
rm -rf "$ROOT/backend/build" "$ROOT/backend/dist"
uv run --with pyinstaller pyinstaller \
  --noconfirm --clean --onedir --name pi-ml-research-backend \
  --distpath "$ROOT/backend/dist" --workpath "$ROOT/backend/build" --specpath "$ROOT/backend/build" \
  --add-data "$ROOT/backend/python/pi_ml_research/prompts:pi_ml_research/prompts" \
  --collect-all fastembed --collect-all onnxruntime --collect-all tokenizers \
  --collect-submodules pi_ml_research --collect-submodules uvicorn --collect-submodules langgraph \
  --collect-submodules mcp --hidden-import pi_ml_research_index --hidden-import sklearn.cluster \
  --collect-data pymupdf --copy-metadata fastembed \
  "$ROOT/backend/python/pi_ml_research/__main__.py"
"$ROOT/backend/dist/pi-ml-research-backend/pi-ml-research-backend" --help >/dev/null && echo "backend binary OK"

echo "==> pi agent sidecar (one bundled file, run by Electron in Node mode)"
cd "$ROOT/agent"
[ -d node_modules ] || npm install
npm run build

echo "==> 3/3 Electron app (electron-builder)"
cd "$ROOT/ui"
[ -d node_modules ] || npm install
npm run dist:mac
ls -lh "$ROOT/ui/dist/"*.dmg
