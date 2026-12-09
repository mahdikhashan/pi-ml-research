# Pipelines

Both are LangGraph `StateGraph`s. Their model steps call the pi service (`Complete`): each call runs as a **pi-subagents** child agent for its role (extractor, auditor, namer, synthesizer, verifier, strategist), with the role's provider and model from Settings → Agent. Everything else (fetching, clustering, embeddings, layout, merging) stays in Python. Progress and each model call (role, model, time, cost) go to the job list and the UI.

## ingest_paper (`pi_ml_research/pipeline/ingest.py`)

```mermaid
flowchart LR
  start((start)) --> fetch
  fetch -- "new paper" --> extract
  fetch -- "already in the library (cached)" --> audit
  extract["extract<br/><i>extractor</i> subagent"] --> resolve_lineage
  resolve_lineage --> embed
  embed --> audit
  audit --> merge
  merge --> done((end))
```

1. **fetch** — arXiv id/URL (metadata from the arXiv API, PDF, text via PyMuPDF), PDF path (title → Semantic Scholar match), `s2:` id, or a title. The reference list comes from Semantic Scholar (`R1..Rn` with arXiv/S2 ids) or, failing that, the printed bibliography.
2. **extract** — the *extractor* agent (one pi subagent call with the extraction schema). It is the only stage that sees the paper. Input: metadata, the research's existing method/dataset keys (so it reuses names), the labelled reference list, the full text.
3. **resolve_lineage** — `source.ref` → reference → `ref_id` (arXiv or S2). Unlabelled sources: title match (bounded). No LLM.
4. **embed** — fastembed `bge-small-en-v1.5` vectors for the paper, problem, methodology, each method and dataset. Saved with the record in the library.
5. **audit** — identity. Each new method/dataset is compared with the research's entities (Rust vector top-k). ≥ `entity_link_auto` links; < `entity_link_floor` creates; in between, the *auditor* agent decides (it never sees the paper).
```mermaid
flowchart LR
  e["new method / dataset"] --> knn["Rust vector top-k<br/>vs the research's entities"]
  knn --> s{similarity}
  s -- "≥ entity_link_auto" --> link["link to the existing entity"]
  s -- "< entity_link_floor" --> create["create a new entity"]
  s -- "in between" --> auditor["<i>auditor</i> agent decides<br/>(never sees the paper)"]
  auditor --> link
  auditor --> create
```

6. **merge** — deterministic: ledger append, Rust index update, live delta, map placement (similarity-weighted neighbours) and category guess.

## analyze_research (`pi_ml_research/pipeline/analyze.py`)

```mermaid
flowchart LR
  start((start)) --> questions
  questions["questions<br/>clustering, no LLM"] --> name["name<br/><i>namer</i>"]
  name --> maps["maps<br/>UMAP / PCA · K-means"]
  maps --> answer["answer<br/><i>synthesizer</i>"]
  answer --> verify["verify<br/><i>verifier</i>"]
  verify --> opportunities["opportunities<br/><i>strategist</i>"]
  opportunities --> done((end))
```

1. **questions** — agglomerative clustering (cosine, `question_distance_threshold`) of problem-statement embeddings; clusters of ≥ `min_papers_per_question` become questions. With NeurIPS 2026 loaded, extracted papers are also matched to its 882 questions.
2. **name** — *namer*: question, label, approaches.
3. **maps** — UMAP (PCA under 15 papers) for topic/problem/method; K-means categories named by the *namer* (corpus researches keep NeurIPS categories).
4. **answer** — *synthesizer* drafts convergence / contested / isolated / gaps / off_topic from compact paper records.
5. **verify** — *verifier* (a different model) checks each claim; a planted control claim tests the verifier. Disputed supports are demoted to `qualifies`; status `verified | partially_verified | no_consensus`.
6. **opportunities** — *strategist* turns gaps, conflicts, coverage holes and limitations into ranked opportunities.

Analysis runs on **Analyse**, from the chat (`run_analysis`), or automatically a few seconds after a batch of papers finishes (`settings.extensions.auto_analyze`, default on). Runs never overlap: analysis has one worker, and ingests run in a separate pool (`ingest_concurrency` workers).

```mermaid
flowchart LR
  ui["Analyse button"] --> q
  chat["chat: run_analysis"] --> q
  batch["last ingest of a batch done"] --> auto{"auto_analyze on<br/>and ≥ 2 papers?"}
  auto -- yes --> timer["wait 8 s<br/>(restarts if more papers finish)"] --> q
  auto -- no --> skip["no analysis"]
  q["analysis worker (1 at a time)"] --> run["analyze_research"]
```
