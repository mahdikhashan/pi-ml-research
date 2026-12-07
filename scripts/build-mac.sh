#!/usr/bin/env bash
# Build a macOS .dmg (arm64, unsigned):
#   1. Rust index wheel (maturin, release) installed into the Python env
#   2. Python backend frozen with PyInstaller (one folder: backend/dist/mrh-backend)
#   3. Electron app built and packaged with electron-builder, backend bundled as a resource
# Output: ui/dist/Research Harness-<version>-arm64.dmg
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH"
[ "$(uname)" = "Darwin" ] || { echo "macOS only"; exit 1; }

echo "==> 1/3 Python env with release Rust index"
cd "$ROOT/backend/python"
uv sync --reinstall-package mrh-index
uv run mrh export-schema >/dev/null

echo "==> 2/3 Freeze backend (PyInstaller)"
rm -rf "$ROOT/backend/build" "$ROOT/backend/dist"
uv run --with pyinstaller pyinstaller \
  --noconfirm --clean --onedir --name mrh-backend \
  --distpath "$ROOT/backend/dist" --workpath "$ROOT/backend/build" --specpath "$ROOT/backend/build" \
  --add-data "$ROOT/backend/python/mrh/prompts:mrh/prompts" \
  --collect-all fastembed --collect-all onnxruntime --collect-all tokenizers \
  --collect-submodules mrh --collect-submodules uvicorn --collect-submodules langgraph \
  --collect-submodules mcp --hidden-import mrh_index --hidden-import sklearn.cluster \
  --collect-data pymupdf --copy-metadata fastembed \
  "$ROOT/backend/python/mrh/__main__.py"
"$ROOT/backend/dist/mrh-backend/mrh-backend" --help >/dev/null && echo "backend binary OK"

echo "==> 3/3 Electron app (electron-builder)"
cd "$ROOT/ui"
[ -d node_modules ] || npm install
npm run dist:mac
ls -lh "$ROOT/ui/dist/"*.dmg
