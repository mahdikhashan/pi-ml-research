#!/usr/bin/env bash
# Build the macOS app (arm64, unsigned) and its release assets:
#   1. Rust index wheel (maturin, release) installed into the Python env
#   2. Python backend frozen with PyInstaller (one folder: backend/dist/pi-ml-research-backend)
#   3. pi agent sidecar bundled (agent/dist/agent.mjs); Electron app packaged with electron-builder,
#      backend and agent bundled as resources
#   4. Release assets collected in release/ (see docs/releasing.md):
#        pi-ml-research-<version>-arm64.dmg      installer
#        pi-ml-research-<version>-arm64-mac.zip  update payload (pi-ml-research.app at the zip root)
#        latest-mac.yml                           update info (electron-builder format)
#        release-notes.md                         commits since the last vX.Y.Z tag
#
# Version: $VERSION if set (CI passes the computed release version; it is written into ui/package.json,
# agent/package.json and backend/python/pyproject.toml for the build and restored afterwards),
# otherwise the version already in ui/package.json.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH"
[ "$(uname)" = "Darwin" ] || { echo "macOS only"; exit 1; }

PRODUCT=pi-ml-research
if [ -n "${VERSION:-}" ]; then
  VERSION="${VERSION#v}"
  # Stamp the version for this build only; put the files back however the script exits.
  BACKUP="$(mktemp -d)"
  STAMPED=(ui/package.json agent/package.json backend/python/pyproject.toml backend/python/uv.lock)
  for f in "${STAMPED[@]}"; do mkdir -p "$BACKUP/$(dirname "$f")"; cp "$ROOT/$f" "$BACKUP/$f"; done
  restore() { for f in "${STAMPED[@]}"; do cp "$BACKUP/$f" "$ROOT/$f"; done; rm -rf "$BACKUP"; }
  trap restore EXIT
  node "$ROOT/scripts/release/stamp-version.mjs" "$VERSION"
else
  VERSION="$(node -p "require('$ROOT/ui/package.json').version")"
fi
echo "==> Building $PRODUCT $VERSION"

echo "==> 1/4 Python env with release Rust index"
cd "$ROOT/backend/python"
uv sync --reinstall-package pi-ml-research-index
uv run pi-ml-research export-schema >/dev/null

echo "==> 2/4 Freeze backend (PyInstaller)"
rm -rf "$ROOT/backend/build" "$ROOT/backend/dist"
# --copy-metadata: packages that call importlib.metadata.version() on themselves at import time.
# pynndescent does (imported by umap when Analyse lays out 15+ papers); without its dist-info the
# frozen backend fails with "No package metadata was found for pynndescent".
uv run --with pyinstaller pyinstaller \
  --noconfirm --clean --onedir --name pi-ml-research-backend \
  --distpath "$ROOT/backend/dist" --workpath "$ROOT/backend/build" --specpath "$ROOT/backend/build" \
  --add-data "$ROOT/backend/python/pi_ml_research/prompts:pi_ml_research/prompts" \
  --add-data "$ROOT/backend/python/pi_ml_research/procedures:pi_ml_research/procedures" \
  --collect-all fastembed --collect-all onnxruntime --collect-all tokenizers \
  --add-data "$ROOT/backend/python/pi_ml_research/retrieval/terminology.json:pi_ml_research/retrieval" \
  --collect-all qdrant_client --collect-all polars --collect-all _polars_runtime_32 \
  --collect-submodules pi_ml_research --collect-submodules uvicorn --collect-submodules langgraph \
  --collect-submodules mcp --collect-submodules sentry_sdk --hidden-import pi_ml_research_index --hidden-import sklearn.cluster \
  --collect-data pymupdf --copy-metadata fastembed \
  --copy-metadata pynndescent --copy-metadata umap-learn \
  "$ROOT/backend/python/pi_ml_research/__main__.py"
"$ROOT/backend/dist/pi-ml-research-backend/pi-ml-research-backend" --help >/dev/null && echo "backend binary OK"
for dist in pynndescent umap_learn fastembed; do
  ls -d "$ROOT"/backend/dist/pi-ml-research-backend/_internal/${dist}-*.dist-info >/dev/null 2>&1 \
    || { echo "missing $dist metadata in the frozen backend"; exit 1; }
done

echo "==> pi service (run by Electron in Node mode): bundle + child tools + proto + runtime node_modules"
cd "$ROOT/agent"
[ -d node_modules ] || npm install
npm run build
# pi loads extensions (pi-subagents, the child research tools) from file paths at runtime, so the app
# ships a production node_modules next to the bundle. Layout = Resources/agent/ in the app.
STAGE="$ROOT/agent/app"
rm -rf "$STAGE" && mkdir -p "$STAGE/proto/pi/v1"
cp dist/agent.mjs dist/child-tools.mjs "$STAGE/"
cp "$ROOT/proto/pi/v1/pi.proto" "$STAGE/proto/pi/v1/"
cp package.json package-lock.json "$STAGE/"
(cd "$STAGE" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
# Drop what only development needs (source maps, type declarations, Markdown, package docs and
# examples): about half the size. Code files are never matched.
(
  cd "$STAGE/node_modules"
  find . -type f \( -name "*.map" -o -name "*.d.ts" -o -name "*.d.mts" -o -name "*.d.cts" -o -name "*.md" \) \
    -not -path "./pi-subagents/prompts/*" -not -path "./pi-subagents/skills/*" -delete
  rm -rf @types
  find . -mindepth 2 -maxdepth 2 -type d \( -name docs -o -name examples \) -exec rm -rf {} +
  find . -mindepth 3 -maxdepth 3 -path "./@*/*/*" -type d \( -name docs -o -name examples \) -exec rm -rf {} +
)
echo "pi service node_modules: $(du -sh "$STAGE/node_modules" | cut -f1)"
for f in agent.mjs child-tools.mjs proto/pi/v1/pi.proto node_modules/pi-subagents/bundle/index.js node_modules/typebox/package.json; do
  [ -e "$STAGE/$f" ] || { echo "missing $f in the staged pi service"; exit 1; }
done

echo "==> 3/4 Electron app (electron-builder)"
cd "$ROOT/ui"
[ -d node_modules ] || npm install
rm -rf "$ROOT/ui/dist"
# electron-builder leaves node_modules folders out of extraResources, so the app is packed as a folder
# first, the pi service's node_modules is copied into it, the service is checked to start from inside the
# app, and only then is the dmg made from that same app (--prepackaged).
npx electron-vite build
npx electron-builder --mac dir --config electron-builder.yml --publish never
APP_DIR="$(ls -d "$ROOT"/ui/dist/mac*/"$PRODUCT".app | head -1)"
ditto "$ROOT/agent/app/node_modules" "$APP_DIR/Contents/Resources/agent/node_modules"
CHECK_OUT="$(mktemp)"
PMR_PI_TOKEN="build-check-$RANDOM" PMR_PI_HOME="$(mktemp -d)" ELECTRON_RUN_AS_NODE=1 \
  "$APP_DIR/Contents/MacOS/$PRODUCT" "$APP_DIR/Contents/Resources/agent/agent.mjs" < /dev/zero > "$CHECK_OUT" 2>&1 &
CHECK_PID=$!
for _ in $(seq 1 60); do grep -q '^PMR_PI_READY ' "$CHECK_OUT" && break; sleep 0.5; done
kill "$CHECK_PID" 2>/dev/null || true
if grep -q '^PMR_PI_READY ' "$CHECK_OUT"; then
  echo "pi service starts from inside the app: $(grep '^PMR_PI_READY ' "$CHECK_OUT")"
else
  echo "the pi service does not start from inside the app:"; tail -20 "$CHECK_OUT"; exit 1
fi
npx electron-builder --mac dmg --prepackaged "$APP_DIR" --config electron-builder.yml --publish never

echo "==> 4/4 Release assets -> release/"
OUT="$ROOT/release"
APP="$ROOT/ui/dist/mac-arm64/$PRODUCT.app"
DMG="$PRODUCT-$VERSION-arm64.dmg"
ZIP="$PRODUCT-$VERSION-arm64-mac.zip"
[ -d "$APP" ] || { echo "missing $APP"; exit 1; }
[ -f "$ROOT/ui/dist/$DMG" ] || { echo "missing ui/dist/$DMG"; exit 1; }
rm -rf "$OUT" && mkdir -p "$OUT"
cp "$ROOT/ui/dist/$DMG" "$OUT/$DMG"
# Update payload: the .app at the zip root, symlinks and resource forks kept (same as Squirrel.Mac expects).
ditto -c -k --sequesterRsrc --keepParent "$APP" "$OUT/$ZIP"
# Every entry must sit under pi-ml-research.app/ (or ditto's __MACOSX/ resource-fork folder).
STRAY="$(unzip -Z1 "$OUT/$ZIP" | awk -v app="$PRODUCT.app/" 'index($0, app) != 1 && index($0, "__MACOSX/") != 1')"
[ -z "$STRAY" ] || { echo "$ZIP: entries outside $PRODUCT.app/:"; echo "$STRAY" | head; exit 1; }
node "$ROOT/scripts/release/latest-mac.mjs" --version "$VERSION" --zip "$OUT/$ZIP" --out "$OUT/latest-mac.yml"
node "$ROOT/scripts/release/notes.mjs" --cwd "$ROOT" --out "$OUT/release-notes.md"
ls -lh "$OUT"
