# CLAUDE.md

- Read `docs/architecture.md` first. Data contracts live in `backend/python/pi_ml_research/schema.py`; after changing them run `cd backend/python && uv run pi-ml-research export-schema` and `cd ui && npm run types`.
- Python: `cd backend/python && uv sync` (builds the Rust index via maturin). Rust changes: `uv sync --reinstall-package pi-ml-research-index`.
- Chat agent (pi): `cd agent && npm install && npm run build` (bundle) and `npm run typecheck`. Agent tools live in `agent/src/tools/`; keep their names in step with `backend/python/pi_ml_research/mcp_server.py`.
- UI: `cd ui && npm install && npx tsc --noEmit -p tsconfig.json`. Renderer-only dev in a browser: run `uv run pi-ml-research serve --port 8765`, then `npx vite --config vite.renderer.config.ts` and open `http://localhost:5173/?api=http://127.0.0.1:8765`.
- Prompts are fragments (`docs/prompts.md`). Change text there, not in Python.
- New record fields must be optional or go in `extensions`. Never break existing records.
- The backend binds to 127.0.0.1 only. Do not add network listeners on other interfaces.
- No test suite yet; describe manual verification in the PR, following the issue's acceptance criteria.
- Features come from spec issues (`.github/ISSUE_TEMPLATE/feature-spec.yml`); one issue, one PR.
- Commit messages (and PR titles, for squash merges) are Conventional Commits: `type(scope): description`, types `feat`, `fix`, `perf`, `refactor`, `docs`, `build`, `ci`, `test`, `chore`; `!` after the type/scope or a `BREAKING CHANGE:` footer for breaking changes. Feature PRs target `dev` (canary releases); `dev` is promoted to `main` (stable). They set the release version on merge to `main` (`feat` → minor, others → patch, breaking → major; minor while 0.x) and become the release notes. Do not bump versions in manifests by hand. See `docs/releasing.md`.
