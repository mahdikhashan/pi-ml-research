#!/usr/bin/env bash
# Build the desktop app for Linux (AppImage) or Windows (NSIS installer), x64, unsigned. Run on the system
# you are building for (on Windows with Git Bash); macOS has scripts/build-mac.sh. Same steps as that one:
# Rust index, PyInstaller backend, pi service, Electron app. Output: ui/dist/. See docs/building.md.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PRODUCT=pi-ml-research
export PATH="$HOME/.cargo/bin:$PATH"

case "$(uname -s)" in
  Linux) OS=linux; TARGET=AppImage; UNPACKED=linux-unpacked; EXE="$PRODUCT"; BACKEND="$PRODUCT-backend"; NATIVE="$ROOT" ;;
  MINGW* | MSYS* | CYGWIN*)
    OS=win; TARGET=nsis; UNPACKED=win-unpacked; EXE="$PRODUCT.exe"; BACKEND="$PRODUCT-backend.exe"
    NATIVE="$(cygpath -m "$ROOT")" # D:/a/... : what Windows programs understand
    export MSYS2_ARG_CONV_EXCL='*'  # keep Git Bash from rewriting "source:destination" arguments
    ;;
  *) echo "this builds Linux or Windows; on macOS run scripts/build-mac.sh"; exit 1 ;;
esac

# $VERSION (set by the release workflow) is stamped into the manifests for this build only, as in build-mac.sh.
if [ -n "${VERSION:-}" ]; then
  VERSION="${VERSION#v}"
  BACKUP="$(mktemp -d)"
  STAMPED=(ui/package.json agent/package.json backend/python/pyproject.toml backend/python/uv.lock)
  for f in "${STAMPED[@]}"; do mkdir -p "$BACKUP/$(dirname "$f")"; cp "$ROOT/$f" "$BACKUP/$f"; done
  restore() { for f in "${STAMPED[@]}"; do cp "$BACKUP/$f" "$ROOT/$f"; done; rm -rf "$BACKUP"; }
  trap restore EXIT
  (cd "$ROOT" && node scripts/release/stamp-version.mjs "$VERSION")
fi

echo "==> 1/4 Python env with release Rust index"
cd "$ROOT/backend/python"
if [ -n "${VERSION:-}" ]; then LOCKED=(); else LOCKED=(--locked); fi # a stamped version changes the lock file
uv sync ${LOCKED[@]+"${LOCKED[@]}"} --reinstall-package pi-ml-research-index

echo "==> 2/4 Freeze backend (PyInstaller)"
rm -rf "$ROOT/backend/build" "$ROOT/backend/dist"
P="$NATIVE/backend"
uv run --with pyinstaller pyinstaller \
  --noconfirm --clean --onedir --name "$PRODUCT-backend" \
  --distpath "$P/dist" --workpath "$P/build" --specpath "$P/build" \
  --add-data "$P/python/pi_ml_research/prompts:pi_ml_research/prompts" \
  --add-data "$P/python/pi_ml_research/procedures:pi_ml_research/procedures" \
  --collect-all fastembed --collect-all onnxruntime --collect-all tokenizers \
  --add-data "$P/python/pi_ml_research/retrieval/terminology.json:pi_ml_research/retrieval" \
  --collect-all qdrant_client --collect-all polars --collect-all _polars_runtime_32 \
  --collect-submodules pi_ml_research --collect-submodules uvicorn --collect-submodules langgraph \
  --collect-submodules mcp --collect-submodules sentry_sdk --hidden-import pi_ml_research_index --hidden-import sklearn.cluster \
  --collect-data pymupdf --copy-metadata fastembed \
  --copy-metadata pynndescent --copy-metadata umap-learn \
  "$P/python/pi_ml_research/__main__.py"
"$ROOT/backend/dist/$PRODUCT-backend/$BACKEND" --help >/dev/null && echo "backend binary OK"

echo "==> 3/4 pi service (bundle + child tools + proto + runtime node_modules)"
cd "$ROOT/agent"
npm ci --no-audit --no-fund
npm run build
STAGE="$ROOT/agent/app"
rm -rf "$STAGE" && mkdir -p "$STAGE/proto/pi/v1"
cp dist/agent.mjs dist/child-tools.mjs "$STAGE/"
cp "$ROOT/proto/pi/v1/pi.proto" "$STAGE/proto/pi/v1/"
cp package.json package-lock.json "$STAGE/"
(cd "$STAGE" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)

echo "==> 4/4 Electron app ($TARGET)"
cd "$ROOT/ui"
npm ci --no-audit --no-fund
rm -rf "$ROOT/ui/dist"
npx electron-vite build
npx electron-builder "--$OS" dir --config electron-builder.yml --publish never
APP_DIR="$ROOT/ui/dist/$UNPACKED"
APP_NATIVE="$NATIVE/ui/dist/$UNPACKED" # the same folder, as a path a Windows program can open
# electron-builder leaves node_modules out of extraResources (as in build-mac.sh)
cp -R "$ROOT/agent/app/node_modules" "$APP_DIR/resources/agent/node_modules"
CHECK_OUT="$(mktemp)"
# (the service exits when its stdin closes, so it is held open)
sleep 70 | PMR_PI_TOKEN="build-check-$RANDOM" PMR_PI_HOME="$(mktemp -d)" ELECTRON_RUN_AS_NODE=1 \
  "$APP_DIR/$EXE" "$APP_NATIVE/resources/agent/agent.mjs" > "$CHECK_OUT" 2>&1 &
CHECK_PID=$!
for _ in $(seq 1 120); do grep -q '^PMR_PI_READY ' "$CHECK_OUT" && break; sleep 0.5; done
kill "$CHECK_PID" 2>/dev/null || true
if grep -q '^PMR_PI_READY ' "$CHECK_OUT"; then
  echo "pi service starts from inside the app"
else
  echo "the pi service does not start from inside the app:"; tail -20 "$CHECK_OUT"; exit 1
fi
npx electron-builder "--$OS" "$TARGET" --prepackaged "$APP_NATIVE" --config electron-builder.yml --publish never
ls -lh "$ROOT/ui/dist"
