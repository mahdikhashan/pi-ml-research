# Releasing

## Channels

| Branch | Channel | Release |
|---|---|---|
| `dev` | canary | `vX.Y.Z-canary.N`, a GitHub prerelease; its `latest-mac.yml` also replaces the one on the `canary` release |
| `main` | stable | `vX.Y.Z`, marked latest |

Feature branches merge into `dev`. To promote, open a pull request from `dev` to `main` and merge it with a merge commit. A canary's version is the next stable version plus the workflow run number. Apps choose a channel in Settings → General; canary also takes a newer stable release, and switching to stable never downgrades.

## Stable releases

Every merge to `main` builds the macOS app (Apple Silicon, unsigned) and publishes a GitHub Release, if there is anything new since the last release. There are no manual steps: **to cut a release, merge to `main`.**

**Docs-only changes do not build or release.** A push to `main`, a pull request or a branch push whose files are all under `docs/`, root `*.md` files (`README.md`, `AGENTS.md`, `CLAUDE.md`), `.github/ISSUE_TEMPLATE/` or `website/` (which has its own workflow, `pages.yml`) runs neither the release nor the CI checks (`paths-ignore` in both workflows). The docs commits are released with the next change that touches anything else and appear in its notes. The shipped prompts (`backend/python/pi_ml_research/prompts/*.md`) are app content, not docs: changing them still releases. To release a docs-only change anyway, run the *Release* workflow by hand.

- Workflow: [`.github/workflows/release.yml`](../.github/workflows/release.yml) (runs on `macos-latest`). Pull requests and other branches run fast checks only: [`.github/workflows/ci.yml`](../.github/workflows/ci.yml).
- Scripts (Node, no dependencies): [`scripts/release/`](../scripts/release/).
- Build: [`scripts/build-mac.sh`](../scripts/build-mac.sh).

## Versions

Versions follow [Semantic Versioning](https://semver.org/): `MAJOR.MINOR.PATCH`. The source of truth is the git tags `vMAJOR.MINOR.PATCH` that the release workflow creates. The versions in `ui/package.json`, `agent/package.json` and `backend/python/pyproject.toml` are placeholders in the repository; CI writes the release version into them for the build and never commits it back. The app reports `ui/package.json`'s version (`app.getVersion()`).

On each push to `main`, `scripts/release/next-version.mjs` reads the commits since the last `v*` tag (merge commits and `chore(release)` commits are ignored) and picks the bump:

| Commits since the last tag | Bump | Example (from 1.4.2) |
|---|---|---|
| any breaking change: `!` after the type/scope (`feat!:`, `fix(ui)!:`) or a `BREAKING CHANGE:` footer | major | 2.0.0 |
| otherwise, any `feat:` | minor | 1.5.0 |
| otherwise, anything (fix, docs, refactor, a non-conventional message, …) | patch | 1.4.3 |
| no commits | no release | — |

- **While the major version is 0** (semver §4: anything may change), a breaking change bumps the **minor** version: 0.4.2 → 0.5.0. Version 1.0.0 is a deliberate decision, not a side effect of a commit message.
- **First release**: with no `v*` tag yet, the first release is `0.1.0`.
- **Forcing a version** (for example 1.0.0): run the *Release* workflow by hand (Actions → Release → Run workflow) with `release_as: 1.0.0`. It must be greater than the last release.

Try it locally (read-only; it does not tag anything):

```bash
node scripts/release/next-version.mjs          # 0.2.0
node scripts/release/next-version.mjs --json   # {"version":"0.2.0","previous":"0.1.0","bump":"minor","commits":3}
node scripts/release/notes.mjs                 # the release notes as Markdown
```

## Commit messages (Conventional Commits)

Write commit messages — and PR titles, when PRs are squash-merged — as [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<optional scope>)<optional !>: <description>

<optional body>

<optional footers, e.g. BREAKING CHANGE: ...>
```

| Type | Use for | Release notes group |
|---|---|---|
| `feat` | a new feature for the user | Features |
| `fix` | a bug fix | Fixes |
| `perf`, `refactor`, `docs`, `build`, `ci`, `test`, `style`, `chore` | everything else | Other changes |

Scopes are optional and free-form; useful ones are `ui`, `agent`, `backend`, `index` (Rust), `release`. Examples:

```
feat(ui): show the gap matrix for a question
fix(agent): resume the Claude session after a restart
feat(backend)!: store paper records in the v2 layout
docs: explain the lineage view
```

Messages that do not follow the format still release (as a patch) and appear under *Other changes* as written.

## Release notes

`scripts/release/notes.mjs` turns the commits since the last tag into Markdown: `## Features`, `## Fixes`, `## Other changes` (empty groups are dropped). The `type(scope):` prefix is removed and the first letter capitalised; breaking changes are marked **Breaking:**. The notes are the GitHub release body and are also attached as `release-notes.md`.

## What a release contains

Release `v<version>` (not a draft, not a prerelease, marked latest) at the merged commit, with exactly these assets:

| Asset | What |
|---|---|
| `pi-ml-research-<version>-arm64.dmg` | installer |
| `pi-ml-research-<version>-arm64-mac.zip` | update payload: `pi-ml-research.app` at the zip root, made with `ditto -c -k --sequesterRsrc --keepParent` |
| `latest-mac.yml` | update info in electron-builder's format (below) |
| `release-notes.md` | the release notes |

```yaml
version: 0.2.0
files:
  - url: pi-ml-research-0.2.0-arm64-mac.zip
    sha512: <base64 SHA-512 of the zip>
    size: <bytes>
path: pi-ml-research-0.2.0-arm64-mac.zip
sha512: <base64 SHA-512 of the zip>
releaseDate: '2026-01-01T00:00:00.000Z'
```

The newest release is always found at `https://github.com/mahdikhashan/pi-ml-research/releases/latest/download/latest-mac.yml`; its files at `https://github.com/mahdikhashan/pi-ml-research/releases/download/v<version>/<file>`. These names are a contract with the in-app updater: do not rename the assets.

## Building locally

```bash
scripts/build-mac.sh                  # version from ui/package.json
VERSION=0.3.0 scripts/build-mac.sh    # as CI does: stamps 0.3.0 for the build, restores the files after
```

Output: the four assets in `release/` (git-ignored); electron-builder's own output stays in `ui/dist/`. Needs macOS on Apple Silicon, uv, Node 20+, Rust, and about 6 GB of free disk.

The release workflow runs the same script after computing the version, checks that the four assets exist (and that `latest-mac.yml` matches the zip), then uploads them to a draft release and publishes it, which creates the tag. If a run fails, re-run it: nothing is tagged until the release is complete.

## Installing an unsigned build

The app is not signed with an Apple Developer ID and not notarized, so macOS blocks the first launch of a downloaded copy:

1. Open the `.dmg` and drag **pi-ml-research** to Applications.
2. Either right-click (Control-click) the app in Applications → **Open** → **Open**; on recent macOS, if no *Open* button is offered, go to System Settings → Privacy & Security and click **Open Anyway**.
   Or, in Terminal: `xattr -dr com.apple.quarantine /Applications/pi-ml-research.app`

If macOS says the app "is damaged and can't be opened", use the `xattr` command: it is the quarantine flag on an unsigned app, not a broken download.

## Signing (later)

Builds are unsigned by default (`mac.identity: null` in `ui/electron-builder.yml`). To ship signed and notarized builds:

1. Get a **Developer ID Application** certificate (Apple Developer Program), export it with its key as a `.p12`, and base64-encode it.
2. Add repository secrets: `CSC_LINK` (the base64 `.p12`), `CSC_KEY_PASSWORD`, and for notarization `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`.
3. In `.github/workflows/release.yml`, uncomment those secrets in the env of the *Build the app and the release assets* step.
4. In `ui/electron-builder.yml`, under `mac:`, remove `identity: null`, set `hardenedRuntime: true`, add `notarize: true`, and add entitlements Electron needs under the hardened runtime (`entitlements: build/entitlements.mac.plist`, `entitlementsInherit: build/entitlements.mac.plist`, with `com.apple.security.cs.allow-jit` and `com.apple.security.cs.allow-unsigned-executable-memory`). The PyInstaller backend in `Resources/backend` is signed along with the app.

`scripts/build-mac.sh` zips the app after electron-builder has signed it, so the update payload carries the signature; nothing else changes. Once builds are signed, the first-launch steps above are no longer needed.

## Linux and Windows installers

After the macOS release is published, the `desktop` job builds `pi-ml-research-<version>-linux-x86_64.AppImage` and `pi-ml-research-<version>-windows-x64.exe` (`scripts/build-desktop.sh` with the release version) and uploads them to the same release. A failure there leaves the macOS release as it is; re-run the failed job. The in-app updater is macOS only and ignores these assets.
