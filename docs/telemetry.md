# Telemetry (Sentry)

The app reports crashes, errors and usage events to Sentry ([issue #50](https://github.com/mahdikhashan/pi-ml-research/issues/50)). Users control it in **Settings → General → Diagnostics**.

## Projects

Organization `pi-ml-research`:

| Project | Platform | Sends |
|---|---|---|
| `pi-ml-research-electron` | electron | the Electron main process and renderer: JavaScript errors, native crashes (minidumps), release health, `app.*` events |
| `pi-ml-research-backend` | python-fastapi | the Python backend and the pi service: FastAPI errors, job failures, pi service start failures and crashes, `task.*` events |

All events carry the release `pi-ml-research@<version>`, the environment (`production` when packaged, `development` otherwise) and an anonymous **install id** as the Sentry user. The install id is a random UUID in `telemetry.json` in the app's userData folder, and Settings shows it. Sentry's users count per release is therefore the number of installs on that release.

## Switches

Settings → General → Diagnostics writes `telemetry.json` in userData. Changes apply at the next start.

| Switch | Default | What is sent |
|---|---|---|
| Send crash reports and usage events | on | errors and crashes, release health sessions, and these events (Sentry logs and counter metrics) without research content: `app.installed` (first start on a machine), `app.updated` (version change, with `from`), `app.launch`, and `task.succeeded` / `task.failed` with `kind` (`job.ingest`, `job.analyze`, `job.import_neurips`, `model_call`, `chat_turn`, `pi_service.start`, `pi_service.exit`), duration, agent, provider and model. A failed task is also an error event with its stack trace. |
| Troubleshooting mode | off | also console logs from main and renderer, Python logging and pi service stderr; tracing at 100%; profiling; session replay of the window, with typed inputs masked. Logs and replays can contain research content and prompts. |

**Report a problem** opens Sentry's feedback form. In troubleshooting mode it can include a screenshot.

Never sent:
- API keys or sign-in tokens. Strings that look like keys are redacted in main and backend.
- The hostname, IP address or user agent; the backend strips them.

## Configuration

- **Electron DSN:** `MAIN_VITE_SENTRY_DSN`, set at build time from the CI secret `SENTRY_DSN`. In development, `PMR_SENTRY_DSN` sets it.
- **Backend DSN:** `MAIN_VITE_SENTRY_BACKEND_DSN`, from the CI secret `SENTRY_BACKEND_DSN`. In development, `PMR_SENTRY_BACKEND_DSN` sets it.
- **Without a DSN** (local builds, forks), nothing is sent and the switches are disabled.
- **The backend's own settings:** the Electron main process passes `PMR_TELEMETRY` (`off`, `basic` or `troubleshoot`), `PMR_SENTRY_DSN`, `PMR_SENTRY_RELEASE`, `PMR_SENTRY_ENVIRONMENT` and `PMR_INSTALL_ID` to the backend (`backend/python/pi_ml_research/telemetry.py`).
- **Source maps:** release builds upload them for main and renderer when the CI secret `SENTRY_AUTH_TOKEN` is set, then delete them from the build (`ui/electron.vite.config.ts`). The token needs Project: Read & Write and Release: Admin; an organization token works.

## Try it locally

```bash
cd ui && npx electron-vite build
PMR_SENTRY_DSN=<electron dsn> PMR_SENTRY_BACKEND_DSN=<backend dsn> ./node_modules/.bin/electron . --user-data-dir=/tmp/pmr-ud
```
