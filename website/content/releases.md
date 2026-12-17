# Releases and updates

## Channels

| Channel | Where from | Versions |
|---|---|---|
| **Stable** | the `main` branch | `v0.31.0`, marked *latest* on the releases page |
| **Canary** | the `dev` branch | `v0.32.0-canary.N`, a GitHub pre-release for each change |

The download button on this site is the latest **stable** release. Canary builds have the newest features and fewer checks; find them on the [releases page](https://github.com/mahdikhashan/pi-ml-research/releases).

## Versions

Versions follow semantic versioning, computed from commit messages: a `feat` raises the minor version, other changes raise the patch version, and a breaking change raises the major version (the minor version while the major version is 0). The commit messages become the release notes.

## Updates in the app

On macOS the app checks for an update 10 seconds after it starts and then once a day. A bar at the top of the window offers **Restart** when one is ready; otherwise it installs when you quit. **Settings → General** has a switch for automatic updates and a **Check for updates** button, and the version you are running. After an update, a **What's new** note is shown once.

Windows and Linux builds do not update themselves; install a newer build over the old one.

## Build it yourself

```bash
scripts/build-mac.sh        # release/pi-ml-research-<version>-arm64.dmg
```

See `docs/building.md` in the repository for Linux and Windows.
