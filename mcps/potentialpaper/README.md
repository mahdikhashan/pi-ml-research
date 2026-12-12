# potentialpaper MCP server

Papers, venues, peer reviews and review scores from [potentialpaper.com](https://potentialpaper.com), read live
from its public API ([docs](https://potentialpaper.com/docs)). No token or account.

| Tool | What it gives |
|---|---|
| `get_paper` | title, authors, abstract, links, venues and organisations |
| `get_reviews` | submissions with reviews, scores, meta-review and decision |
| `search_venue_papers` | a venue's submissions by title, status or decision |
| `list_scope_papers` | the papers of a venue, organisation or category |
| `organisation` | an organisation's departments, members and venues |
| `venue_scores`, `score_distribution` | score fields, and where a score sits |
| `recent_changes` | the newest page edits |

Reviews are OpenReview's, CC BY 4.0: each keeps its licence and source link.

## Run

```bash
uvx --from "git+https://github.com/mahdikhashan/pi-ml-research#subdirectory=mcps/potentialpaper" potentialpaper-mcp
```

or, in this folder, `uv run potentialpaper-mcp`. `POTENTIALPAPER_API_URL` overrides the API URL (for tests).

In the app it is listed under Settings → MCP, turned off; switch it on there (or let the chat suggest it). Its
tools appear as `potentialpaper_*`.
