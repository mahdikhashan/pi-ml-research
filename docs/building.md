# Building the desktop app

| System | Command | Output |
|---|---|---|
| macOS (arm64) | `scripts/build-mac.sh` | dmg and update zip in `release/` (see `docs/releasing.md`) |
| Linux (x64) | `scripts/build-desktop.sh` | AppImage in `ui/dist/` |
| Windows (x64) | `bash scripts/build-desktop.sh` (Git Bash) | NSIS installer in `ui/dist/` |

Build on the system you are building for. You need Node 22, Rust, and uv. The `Desktop builds (Linux, Windows)` workflow runs the Linux and Windows builds on demand (Actions → Run workflow) and keeps the installers as artifacts.

Differences on Linux and Windows:

- Data is kept in `%APPDATA%\pi-ml-research` (Windows) or `$XDG_DATA_HOME/pi-ml-research`, default `~/.local/share/pi-ml-research` (Linux).
- The window has the system's title bar.
- The app does not update itself; install a newer build over the old one.
- Releases carry both installers beside the macOS assets; they appear a few minutes after the release itself.
- Both installers are unsigned, so Windows SmartScreen warns on first run.
- On Linux, saving provider API keys needs a keyring (libsecret / GNOME Keyring or KWallet).
- Claude Code must be on the `PATH` as a real executable; an npm `claude.cmd` shim on Windows will not start.
- OpenCode on Windows uses the CLI's own data folder.
