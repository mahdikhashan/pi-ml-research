# Install

## macOS

{{download}}

1. Open the downloaded `.dmg` and drag the app to **Applications**.
2. The build is **not signed** with an Apple Developer ID, so macOS blocks the first launch. Right-click the app and choose **Open**, then **Open** again. Or go to **System Settings → Privacy & Security** and choose **Open Anyway**.
3. If macOS still refuses, remove the quarantine flag once:

```bash
xattr -dr com.apple.quarantine /Applications/pi-ml-research.app
```

The macOS build is for Apple silicon.

> Sakuya was called pi-ml-research. The current builds, the installed app (`pi-ml-research.app`), the `pi-ml-research` command, the data folder and the repository still carry the old name; the app itself shows the new one.

## What you need

- **Claude Code**, signed in, is the default model provider for the chat and the analysis. Install it from [claude.com/claude-code](https://claude.com/claude-code) and run `claude` once to sign in. Without it, add another provider under **Settings → Providers** (an API key, or a sign-in for providers that offer one).

## Windows and Linux

Installers for Windows (x64) and Linux (x64, AppImage) are attached to the [releases](https://github.com/mahdikhashan/pi-ml-research/releases). They are less tested than the Mac build.

- Both are unsigned, so Windows SmartScreen warns on first run.
- The app does not update itself there; install a newer build over the old one.
- On Linux, saving provider API keys needs a keyring (libsecret, GNOME Keyring or KWallet).
- Claude Code must be on the `PATH` as a real executable. An npm `claude.cmd` shim on Windows will not start.

## Updates

On macOS the app checks for updates 10 seconds after it starts and then once a day. When one is ready, a bar appears at the top of the window; the update installs when you quit or choose **Restart**. Turn this off under **Settings → General**. See [Releases and updates](../releases/).

## Run from source

You need [uv](https://docs.astral.sh/uv/), Node 22 and Rust (`brew install rustup && rustup default stable`).

```bash
git clone https://github.com/mahdikhashan/pi-ml-research.git
cd pi-ml-research
./scripts/dev.sh
```

The script builds the Rust index into the Python environment, generates the schemas and types, and starts the app, which starts its own backend.
