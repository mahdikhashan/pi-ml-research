# Sakuya

A desktop app for finding **research gaps and opportunities** in machine-learning papers. It reads each paper in full, groups papers by the question they ask, and shows what nobody has tried. It runs on your computer.

<p>
  <a href="https://github.com/sakuya-app/sakuya/releases/latest"><b>Download for macOS</b></a> (Apple silicon) ·
  <a href="https://sakuya-app.github.io/">Website and docs</a>
</p>

## Use it

1. Install the app and sign in to [Claude Code](https://claude.com/claude-code), or add another model provider in Settings.
2. Create a research, add papers (arXiv ids, links, PDFs or titles) and run the analysis.
3. Ask the chat: "Which gaps here are worth a paper?"

## Run from source

You need [uv](https://docs.astral.sh/uv/), Node 22 and Rust.

```bash
./scripts/dev.sh
```

More in [`docs/`](docs/): [architecture](docs/architecture.md), [building](docs/building.md), [releasing](docs/releasing.md).

> Sakuya was called pi-ml-research. The repository's older names, the `pi-ml-research` command, the data folder and the installed `.app` keep that name for now.

Apache-2.0
