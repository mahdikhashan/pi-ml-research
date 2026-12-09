# arxivsignals MCP server

Today's arXiv papers from [arxivsignals.io](https://arxivsignals.io) (`https://arxivsignals.io/daily.json`),
categorised and searchable, over MCP (stdio). The feed is downloaded again on every tool call.

**Dimensions:** `contribution_type`, `category`, `primary_category`, `tag`, `lab`, `author`, `score_band`,
`releases_code`, `claims_sota`.

**Tools:** `feed_info`, `list_categories(dimension)`, `search_papers(query, filters…)`, `top_papers`,
`papers_by_author`, `get_paper(id)`.

Run it:

```bash
uvx --from "git+https://github.com/mahdikhashan/pi-ml-research#subdirectory=mcps/arxivsignals" arxivsignals-mcp
```

or, in this folder, `uv run arxivsignals-mcp`. `ARXIVSIGNALS_FEED_URL` overrides the feed URL (for tests).

pi-ml-research adds it by default under Settings → MCP servers, next to `neurips-2026`; its tools appear in
the chat as `arxivsignals_*`.
