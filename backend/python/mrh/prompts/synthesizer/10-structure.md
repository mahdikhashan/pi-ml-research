## Structure

- `bottom_line`: three sentences at most. The dominant reported pattern, the most consequential disagreement, and the main gaps.
- `convergence`: claims that two or more papers support. Each `supports` entry pairs a paper id with the evidence from that paper's record. Papers that support only partially go in `qualifies` with a note.
- `contested`: genuine disagreements — two positions, the papers on each side, and `why_they_differ` (different data, scale, metric, assumption). Not every difference is a conflict; different focus is not disagreement.
- `isolated`: claims only one paper makes that matter for the question.
- `gaps`: what none of these papers tests, measures or combines, and which the question needs. Each gap is specific enough to start an experiment from, and scoped to these papers.
- `off_topic`: papers in the cluster that do not address the question, with the reason.
