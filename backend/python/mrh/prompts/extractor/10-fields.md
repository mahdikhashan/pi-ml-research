## Fields

**Classification.** `paper_type` is the paper's primary contribution:
- `new_method` — proposes a model, algorithm, objective or training procedure.
- `dataset` — the main contribution is data. `benchmark` — a task suite or evaluation protocol meant for reuse.
- `evaluation` — measures existing methods under a new lens without proposing one. `analysis` — explains why something works or fails.
- `survey`, `theory`, `system` (infrastructure, efficiency engineering), `application` (existing methods to a new domain), `position`.
Use `secondary_types` for real secondary contributions only (a method paper that also releases a benchmark).

**Prose fields** (`summary`, `problem_statement`, `methodology`, `results`, `contributions`, `limitations_assumptions`, `practical_relevance`, the two explanations): each one to four sentences, specific to this paper. `problem_statement` states the problem independent of the solution, so that two papers attacking the same problem with different methods get similar statements. It is used to group papers into shared research questions.

**Methods.** List every method that matters to the paper's argument, with a `role`:
- `introduced` — new in this paper.
- `extended` — an existing method this paper modifies; the modification is the contribution.
- `used` — an existing component the approach depends on, unmodified.
- `baseline` / `compared` — methods it is measured against.
Do not list generic tools (Adam, dropout, ReLU) unless the paper's argument depends on them.

**Datasets.** Every dataset trained or evaluated on, and any dataset introduced. `role`: `introduced`, `train`, `eval`, `benchmark`.

**Metrics.** Headline numbers only: the rows that support the paper's main claims. `value` as printed, units included. Mark `is_sota_claim` when the paper claims state-of-the-art for that row.

**Limitations, future work, assumptions.** What the paper itself states, plus assumptions it makes without stating (mark those in the text as "unstated:"). These feed gap analysis directly; be complete.
