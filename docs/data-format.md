# Data format

Records are JSON (one file per paper in the library) and JSONL (views), with the field names of the NeurIPS 2026 dataset, extended. Pydantic models in `backend/python/pi_ml_research/schema.py` are the source of truth; `pi-ml-research export-schema` writes `schema/*.schema.json`; `npm run types` turns those into TypeScript.

**Extensibility rules**: every record has `schema_version` and an open `extensions` object. New fields are optional. Breaking changes bump `schema_version`.

## Paper

NeurIPS fields: `id, title, authors, paper_type, keywords, summary, explain_to_a_5_year_old, explain_to_a_technical_audience, problem_statement, methodology, results, contributions, limitations_assumptions, practical_relevance, category, group, question_ids, map_x, map_y`.

Extensions:

| field | meaning |
|---|---|
| `secondary_types`, `research_area`, `tasks` | classification beyond `paper_type` |
| `maps.{topic,problem,method}` | 2-D positions per map |
| `methods[]` | `key, name, aliases, role (introduced/used/extended/baseline/compared), description, formalization, source {ref, citation, title, year, ref_id, resolved}, evidence[{section, quote}]` |
| `datasets[]` | `key, name, role (introduced/train/eval/benchmark), source, evidence` |
| `metrics[]` | headline rows: `method_key, dataset_key, metric, value, is_sota_claim` |
| `limitations[], future_work[], assumptions[]` | `{text, evidence}` |
| `references[]` | `R1..Rn` with `title, year, authors, arxiv, s2` (Semantic Scholar) |
| `provenance` | backend, model, extracted_at, input hash, cost |

Ids: `arxiv:<id>`, `s2:<paperId>`, `local:<sha>`, NeurIPS corpus `p<poster>`. Graph node ids: papers by id; `m:<key>` methods; `d:<key>` datasets; `t:<key>` tasks; `q:<id>` questions; cited-but-absent papers as `ref` nodes with their paper id.

## Question / Answer

Same shape as NeurIPS 2026 `questions.jsonl` / `answers.jsonl`: `answer.{bottom_line, convergence[{claim, supports[{paper, evidence}], qualifies[{paper, note, flag}], n_supporting}], contested[{topic, side_a, side_b, why_they_differ}], isolated, gaps, off_topic, verification}`, `status ∈ verified | partially_verified | no_consensus`. Analysis questions have ids `aq<n>`; corpus questions `nq<n>`; the researcher's own questions (`origin: "user"`, from a `question_asked` step) `uq-<slug>`.

## Step, Branch, Annotation (trajectory)

See [architecture.md](architecture.md#trajectory).

| record | fields |
|---|---|
| `Step` (a ledger line) | `id` (`s_<12 hex>`), `parents[]`, `branch`, `kind` (= event `type`), `title`, `author`, `at`, `payload` (the event's own fields), `refs {papers, methods, questions, opportunities}` (node ids), `status` (`verified` / `disputed` / null). API responses add `stats {likes, comments}`. |
| `Branch` | `name` (`main`, `q/<slug>`, `m/<key>`, any name without spaces), `kind` (main / question / method / branch), `title`, `head`, `base`, `created_at`, `ahead`, `behind` (vs main), `merged_into`, `stats` |
| `Annotation` | `id` (`a_<12 hex>`), `target {type: branch / step / question / opportunity, id}`, `kind` (comment / like), `text`, `author`, `at` |

`Research.forked_from = {research, step, name}` is set on a forked research. `Settings.user_name` (default `"you"`) is the author of the researcher's steps and annotations.

## Opportunity

`title, kind (combine/transfer/fix_limitation/new_benchmark/formalize/resolve_conflict), rationale, from, supporting_evidence[{paper, evidence}], related_methods, related_datasets, novelty_check`.

## Edges

`introduces, uses, extends, compares` (paper → method), `originates_in` (method/dataset → paper), `evaluates_on` (paper → dataset), `addresses` (paper → task), `cites` (paper → paper, both in the research), `asks` (paper → question). A researcher's own method (`m:<key>`, `attrs.origin: "user"`) has `extends` (basis method) or `cites` (basis citation) edges to the papers and methods it builds on. `similar_to` (paper ↔ paper) is computed on demand, never stored.

## Files

```
<data>/library/papers/<id>.json   p/<id>.md   emb/<id>.npz   pdf/<sha>.pdf   text/<sha>.txt
<data>/researches/<slug>/research.json ledger.jsonl state.json analysis.json opportunities.jsonl
                         branches.json HEAD forks.json annotations.jsonl
                         index/index.bin  chat/*.json  attachments/*  views/*.jsonl  q/*.md  llms.txt
<data>/corpora/neurips-2026/{papers,questions,answers}.jsonl hierarchy.json embeddings.npz
<data>/prompts/   (overrides)   settings.json
```

Ledger events: `research_created, paper_added, node_removed, node_restored, entity_linked, corpus_loaded, analysis_completed, opportunity_saved`, and with trajectories `question_asked {question_id, question, label, paper_ids}`, `method_added {key, name, description, formalization, builds_on, basis}`, `dataset_added {key, name, description, used_by}`, `eval_added {key, name, description, metric, datasets, evaluates}`, `branch_created {name, from}`, `merge {source, target, source_head}`, `fork {research, step, name, state}`, `note {text}`.

Older ledger lines are flat events (`{"at", "type", ...fields}`) and are read as steps on `main`. New lines are whole steps with the event's fields under `payload`:

```json
{"id": "s_3f9a1c2b7d10", "parents": ["s_..."], "branch": "q/pre-ln", "author": "you", "at": "…", "type": "question_asked",
 "kind": "question_asked", "title": "Asked: …", "refs": {"papers": [], "methods": [], "questions": ["q:uq-pre-ln"], "opportunities": []},
 "payload": {"question_id": "uq-pre-ln", "question": "…", "label": "…", "paper_ids": []}, "status": null}
```

`state.json` also holds `user_questions` (Question records) and `methods` (key → `{key, name, description, formalization, builds_on, basis}`) of the checked-out tip. `branches.json`: name → `{name, kind, title, base, created_at, merged_into}`; `HEAD`: the checked-out branch; `forks.json`: `[{research, name, step, at}]`; `annotations.jsonl`: `{"op": "add", ...Annotation}` or `{"op": "delete", "id", "at"}`.
