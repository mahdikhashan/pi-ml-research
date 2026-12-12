"""Scientific literature retrieval engine (issue #98): a local, persistent index over a large paper corpus
(~200K titles + abstracts), searched by research question, method, problem, dataset, architecture,
contribution, or by a pasted paper. See docs/retrieval.md.

    corpus.py          load, normalize and deduplicate paper records  -> Parquet
    terminology.py     canonical scientific terms, aliases, related terms, query expansion
    enrich.py          structured extraction (LLM or rules) -> Parquet, independent of indexing
    representations.py the per-paper texts that become named vectors
    store.py           Qdrant collection `research_papers` (named dense vectors + BM25 sparse vector)
    query.py           natural language -> structured search plan
    search.py          hybrid retrieval: multi-vector + BM25 -> RRF -> filters -> rerank -> dedupe/MMR
    tools.py           the agent-facing tools, shared by the HTTP API, the MCP server and the CLI
    evalbench.py       benchmark, metrics and configuration comparison
"""
