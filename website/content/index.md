# Overview

pi-ml-research is a desktop app for finding **research gaps and opportunities** in machine-learning papers. It reads each paper in full, turns it into a record an agent can read, and shows what the papers agree on, where they disagree and what none of them tests.

It runs on your computer. The chat uses the coding agent you already have, Claude Code by default, and other model providers can be set per task.

## How it works

- **Bring papers.** Add arXiv ids, links, PDFs or titles, one at a time or in groups, related or not. Or load a corpus such as NeurIPS 2026.
- **Read in full.** Every paper becomes a record: type, problem, methods (with the paper each one comes from), datasets, headline results and limits.
- **Ask questions of the whole set.** Papers that attack the same problem are grouped into a research question. Each gets an answer that a second model checks claim by claim.
- **See the gaps.** A method × dataset matrix shows the cells nobody filled. Opportunities are ranked and carry their evidence.
- **Follow the lineage.** Methods link to the papers they come from, so you can trace what a paper builds on and who builds on it.
- **Work with a chat that drives the app.** It sees what you have open, selects papers, opens lineages, highlights gaps and runs procedures such as a literature review or a paper review.
- **Keep the history.** Every change is a step in a git-style history, with branches, forks and merges.
- **Own your data.** Everything is stored on your machine.

## Quick start

1. [Install](install/) the app.
2. Sign in to Claude Code, or add another model provider in **Settings → Providers**.
3. Choose **New…** → **New research**: empty, the whole library, or a corpus.
4. **Add papers** from the chat's **+** menu or the top bar. Each paper runs as a job you can watch.
5. Open the **Inbox** and start the analysis. It never starts by itself.
6. Ask the chat: "Which gaps here are worth a paper?"

{{download}}

## Where to go next

| If you want to | Read |
|---|---|
| Get the app running | [Install](install/) |
| Add and explore papers | [Papers and the Explorer](papers/) |
| Understand gaps and opportunities | [Questions, gaps and opportunities](questions/) |
| Use the chat well | [Chat and commands](chat/) |
| Search a large corpus | [Literature search](literature/) |
