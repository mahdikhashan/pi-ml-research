# Literature retrieval

A local, persistent search engine over a large paper corpus (title, abstract, metadata), for the chat agent's Research and Review modes (issue #98). Code: `backend/python/pi_ml_research/retrieval/`. It is separate from a research's own papers: the corpus is global, a research is a workspace.

```
papers.jsonl ──build──▶ processed/papers.parquet ──enrich──▶ enriched/<extractor>/part-*.parquet
                              │                                        │
                              └──────────────index (join)──────────────┘
                                         │
                       Qdrant `research_papers`  (5 named dense vectors + BM25 sparse + payload)
                                         │
 query ─▶ plan ─▶ dense searches per dimension + BM25 ─▶ RRF ─▶ filters ─▶ rerank ─▶ dedupe / MMR ─▶ hits
```

All of it lives under `<data>/retrieval/` (`raw/`, `processed/`, `enriched/`, `qdrant/`, `index.json`, `manifest.sqlite`, `eval/`). Nothing from the corpus is committed to the repo.

## Build it

```bash
cd backend/python && uv sync
uv run pi-ml-research corpus build ~/tmp/crawl-openpaper/data/papers.jsonl   # normalise + deduplicate -> Parquet
uv run pi-ml-research corpus enrich --extractor rules                        # structured facts, no model call (minutes)
uv run pi-ml-research corpus index                                           # embed + upsert; resumable
uv run pi-ml-research corpus status
uv run pi-ml-research corpus search "diffusion models for medical image segmentation, since 2022"
```

- **Source data.** JSON lines with `title` and `abstract`; `id`, `authors`, `venue`, `year` are used when present. The reference corpus is the OpenPapers crawl (`id, title, authors, abstract, venue, year`; ICML, NeurIPS, ICLR, CVPR, AAAI, COLT). It carries no DOI and no URL, so `url` stays empty in results. The site that serves it asks that its data is used for search and reference only, not to train models; this engine only embeds and searches it.
- **build** drops records without a title or with an abstract under 40 characters, and removes duplicates (same id; same normalised title and abstract start). Original text is kept as is (whitespace collapsed).
- **enrich** is independent of indexing and incremental: it writes immutable Parquet shards, skips papers already done for the same extractor, model, schema version and content hash, and `--redo` forces it. `--extractor rules` uses the terminology dictionary and sentence patterns (fills what the text states: methods, architectures, datasets, tasks, metrics, a problem sentence, contribution sentences; leaves the rest empty). `--extractor llm` runs the `enricher` prompt (`prompts/enricher/`) on the model in `settings.models.enricher` (or `--model provider/id`) through the app's LLM backend with the `PaperFacts` schema: async, `--concurrency` and `--rpm` limits, retries with backoff, a shard per 100 papers as the checkpoint, failures in `enriched/failures.jsonl`. Every record stores `extractor`, `model`, `schema_version`, `extracted_at` and (LLM) `confidence`. Unknown fields are null or empty, never guessed. Schema evolution: shards are unioned with missing columns as null, `SCHEMA_VERSION` (`config.py`) bumps trigger a redo.
- **index** upserts one point per paper (stable id: UUIDv5 of the paper id). A SQLite manifest stores a hash of what was embedded per paper, so a re-run only embeds new or changed papers and an interrupted run resumes. The LLM enrichment wins over rules for the same paper (`--enrich auto`). `--sample N` indexes a random subset (for trying it on a laptop), `--recreate` rebuilds after changing the embedding model.
- **Embedded Qdrant allows one process.** While the app's backend has used the index it holds the store; call `POST /api/retrieval/release` (or restart the backend) before running `corpus index`, or set `PMR_QDRANT_URL` to a Qdrant server and both can share it.

## A Qdrant server run by the app

The embedded store keeps the whole index in memory, which is too much for a full corpus on a laptop. The app can run a Qdrant server itself, which keeps data on disk and lets the app and the CLI share it:

```bash
uv run pi-ml-research corpus server install    # pinned release, checksum-verified, into <data>/qdrant-server/
uv run pi-ml-research corpus server status
```

Once installed, the app and the CLI start it on 127.0.0.1 (ports 6343 and 6344; `PMR_QDRANT_PORT` moves them) when retrieval needs it, and the process that started it stops it on exit. `PMR_QDRANT_URL` takes precedence. It starts empty, with its own indexing record: the embedded index is not migrated, so run `corpus index` again or restore a snapshot. Delete `<data>/qdrant-server/` to go back to the embedded store. macOS and Linux only.

**Restore an index built elsewhere.** Take a snapshot of the collection on the machine that built it (`curl -X POST http://localhost:6333/collections/research_papers/snapshots`), copy the file over, and run:

```bash
uv run pi-ml-research corpus server restore research_papers.snapshot
```

It replaces the collection in the app's server (not one given by `PMR_QDRANT_URL`). A `manifest.sqlite` next to the snapshot is taken over, so `corpus index` skips those papers. Keep the snapshot file as your backup; Qdrant needs about its size again on disk.

## What is in the index

One collection, `research_papers`:

| Vector | Built from | Present for |
|---|---|---|
| `abstract` | title + abstract | every paper |
| `problem` | research problem, tasks, domains | enriched papers that have them |
| `method` | methods, architectures | enriched papers that have them |
| `experimental` | datasets, metrics, setup | enriched papers that have them |
| `contribution` | contribution phrases | enriched papers that have them |
| `bm25` (sparse, IDF) | title + abstract | every paper |

The payload has the metadata (`title`, `abstract`, `authors`, `venue`, `year`, `source`, `content_hash`), the enrichment fields and their provenance, `embed_model` and `indexed_at`; `year`, `venue`, `methods`, `datasets`, `architectures`, `tasks` have payload indexes (effective on a Qdrant server; embedded mode filters by scan). `index.json` records the embedding model, dimension, sparse model and schema version; indexing with a different model refuses until `--recreate`. A paper with nothing to say for a dimension has no vector under that name, and a search on a dimension nobody has falls back to `abstract` and says so in `notes`.

Models (fastembed, ONNX on CPU, cached under `<data>/models`): dense `BAAI/bge-small-en-v1.5` (`PMR_EMBED_MODEL` to change), sparse `Qdrant/bm25`, reranker `Xenova/ms-marco-MiniLM-L-6-v2` (`PMR_RERANK_MODEL`; the issue's BGE reranker, `BAAI/bge-reranker-base`, works but took about 2 s per candidate on a busy CPU, too slow for interactive search). BGE-M3, the issue's first candidate, is not in fastembed's catalogue; `BAAI/bge-base-en-v1.5` or `Qwen/Qwen3-Embedding-0.6B` are drop-in alternatives. Indexing ran at 5 to 7 papers per second on a busy 8-core laptop with the default model, so 110K papers take about 5 hours and 200K about 10 (resumable). The store took about 180 MB per 10K papers, and embedded mode loads it into memory.

## Search

`query.py` turns a request into a `SearchPlan`: semantic queries each aimed at a dimension, exact constraints (year range, venue; hard filters pushed into every Qdrant search), optional preferences (text after "preferably", lower weight), the terms it found in the terminology dictionary, and a BM25 text with alias spellings added. Example: "recent papers using diffusion models for medical image segmentation, preferably with self-supervised learning" → `method: diffusion models`, `problem: medical image segmentation`, preference `method: self-supervised learning` (weight 0.4), `year >= now-3`. The rules need no model; the chat agent can pass the same parts as tool arguments (`method`, `problem`, `dataset`, `year_from`, `venues`), which win over the rules.

`search.py` runs one dense search per plan query on its named vector plus BM25, fuses them with reciprocal rank fusion (`k=60`, per-source weights), reranks the top `rerank_depth` with the cross-encoder, removes duplicate titles, and optionally applies MMR (`diversity`). Every stage is an option (`Options`): candidates, final count, hybrid on/off, rerank on/off, weights, diversity, single-vector baseline.

Paper-to-paper (`find_similar_papers`): a `paper_id` from a research (`arxiv:…`, `local:…`) is read from the paper library, and the paper and its references are left out; a corpus `paper_id` reuses its stored vectors and is left out; a pasted title/abstract/content is facet-extracted with the rules extractor and used as a query only. It is never inserted. The result lists shared terms and terms only one side has. `cited_titles` removes what a manuscript already cites.

**Terminology** (`terminology.json`, ~120 terms; extend with `<data>/retrieval/terminology.json`): canonical term, aliases, related terms, category (method, architecture, task, dataset, metric). Aliases are spellings of the same concept and go into the query. Related terms are different concepts and are only ever a weak extra query (and only in research mode), so "contrastive learning" never silently becomes "self-supervised learning". Short forms (RL, GAN, mAP) match case-sensitively.

**Output.** Each hit is a structured record: `paper_id, title, abstract, year, venue, authors, url (empty), methods, architectures, datasets, tasks, research_problem, contributions, retrieval_scores {semantic, bm25, rrf, reranker}, retrieval_reason, provenance`. `retrieval_reason` is mechanical (which indexes found the paper at which rank, which dictionary terms it mentions); it is not a statement the paper makes. Enrichment fields are empty when unknown.

## Tools

One implementation (`tools.py`), four surfaces: `POST /api/retrieval/{tool}` (body = arguments; `GET /api/retrieval/status`), the MCP server, the chat agent (`agent/src/tools/research.ts`), and `pi-ml-research corpus ...`. Names carry a `corpus_` prefix because `search_papers` already means "search this research" in the app.

`corpus_search_papers`, `corpus_search_by_method`, `corpus_search_by_problem`, `corpus_search_by_dataset`, `corpus_search_by_architecture`, `corpus_search_by_contribution`, `corpus_find_similar_papers`, `corpus_find_foundational_work` (earliest among the more relevant half; the corpus has no citation counts), `corpus_find_recent_work`, `corpus_compare_methods` (top papers per method, year span, tasks and datasets seen, papers surfacing for several methods).

`mode` only changes defaults. **research**: diverse results (MMR 0.75), related terms as weak queries. **review**: precise, deeper candidates, no related-term expansion. The chat prompt (`prompts/chat/30-literature.md`) tells the agent which tools fit each mode.

## Evaluate

```bash
uv run pi-ml-research corpus eval-make --n 12     # silver benchmark from the indexed papers -> <data>/retrieval/eval/silver.jsonl
uv run pi-ml-research corpus eval-run             # abstract_dense | multi_vector_dense | hybrid | hybrid_rerank
```

Metrics: Recall@10, Recall@50, Precision@10, MRR, nDCG@10, overall and per category (research question, paper similarity, method, method synonym, dataset, architecture, problem, competing methods). The silver benchmark's labels are weak (a paper is relevant if its title or abstract mentions a dictionary term in any spelling; known-item queries use one paper's problem sentence), so it compares configurations against each other and is not an absolute quality number. For that, write 100 to 300 hand-judged queries in the same JSONL format (`{"id", "category", "kind": "search"|"similar", "query", "relevant": [paper_id]}`) and pass `--benchmark`.

One run on a random 3,072-paper subset (93 silver queries, rules enrichment, default models):

| config | recall@10 | recall@50 | precision@10 | MRR | nDCG@10 |
|---|---|---|---|---|---|
| abstract_dense | 0.299 | 0.499 | 0.251 | 0.541 | 0.386 |
| multi_vector_dense | 0.365 | 0.747 | 0.344 | 0.676 | 0.486 |
| hybrid | 0.509 | 0.828 | 0.443 | 0.810 | 0.625 |
| hybrid_rerank | 0.444 | 0.828 | 0.389 | 0.735 | 0.575 |

Read it with care. The labels come from the same dictionary that the rules enrichment and the query expansion use, so it favours multi-vector and keyword matching. The reranker helped the natural-language queries (nDCG@10: research questions 0.83 → 1.00, problems 0.64 → 0.75) and hurt the term-labelled ones and paper similarity (0.22 → 0.09). It stays on for searches, is off by default for `find_similar_papers`, and `rerank: false` turns it off anywhere. Settle it with hand-judged queries.

## Not done yet

- LLM enrichment has been run on 3 papers only (claude-code haiku), not on the whole corpus (cost). Nothing is enriched until you run `corpus enrich`.
- The full corpus has not been indexed; the numbers above are from a subset. The benchmark has 93 weakly labelled queries, not the 100 to 300 judged ones the issue asks for.
- The query analyzer is rule-based; an LLM analyzer is the chat agent itself passing structured arguments.
- LangChain is not used: the app's own LLM backend already gives structured output, retries and provider handling, and the retrieval code needs no chain.
- Embedded Qdrant brute-forces vectors in memory; at 200K papers expect slower queries than a Qdrant server (`PMR_QDRANT_URL`).
