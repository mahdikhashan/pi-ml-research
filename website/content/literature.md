# Literature search

Besides the papers in a research, the app can search a large **literature corpus**: titles and abstracts of conference papers, indexed once on your computer. The chat uses it to find papers on a method, a problem or a dataset, to find work similar to a paper, and to compare methods.

## How search works

A query is turned into a plan: what to look for (problem, method, dataset), filters such as a year range or a venue, and a few preferences. The app searches several indexes at once (the abstract, the problem, the methods, the experiments, the contributions, and a keyword index), merges the results, and re-ranks the best with a small model. Each result says how it matched. Searches run on your machine and use no language model for ranking.

Ask the chat in plain words, for example "recent papers using diffusion models for medical image segmentation, preferably with self-supervised learning", or use the tools it has: search, search by method, by problem, by dataset, by architecture, find similar papers, find foundational or recent work, and compare methods.

## Build the index

You need a file of papers (JSON lines with `title` and `abstract`, and optionally `id`, `authors`, `venue`, `year`). From a source checkout:

```bash
cd backend/python
uv run pi-ml-research corpus build papers.jsonl      # clean and deduplicate
uv run pi-ml-research corpus enrich --extractor rules # structured facts, no model call
uv run pi-ml-research corpus index                    # embed and store; safe to stop and restart
uv run pi-ml-research corpus search "graph neural networks for molecules"
```

Indexing about 200,000 papers takes around 10 hours on a laptop CPU, and the index needs a few gigabytes of disk. A GPU makes it far faster; see below.

## A server for large indexes

By default the index is kept in memory, which is too much for a full corpus on a laptop. The app can run its own Qdrant server instead, which keeps the data on disk:

```bash
uv run pi-ml-research corpus server install    # downloads a pinned release and checks its checksum
uv run pi-ml-research corpus server status
```

Once installed, the app starts it on 127.0.0.1 when search needs it and stops it when it quits. It starts empty, so index again or restore a snapshot. macOS and Linux only.

## Index on another machine

Build the index on a machine with a GPU, take a snapshot, and load it on your laptop:

```bash
# on the machine that built it
curl -X POST http://localhost:6333/collections/research_papers/snapshots

# on your laptop, after copying the .snapshot file over
uv run pi-ml-research corpus server restore research_papers.snapshot
```

A GPU indexer for this is in [pmr-index-corpus-gpu](https://github.com/mahdikhashan/pmr-index-corpus-gpu). It reads the output of `corpus build` and `corpus enrich` and writes the same index.

## About the data

A corpus is not part of the app, and the app does not include one. Titles and abstracts belong to their authors and publishers, so check the terms of your source before you share an index.
