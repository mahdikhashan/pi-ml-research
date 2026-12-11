# openpapers MCP servers

One MCP server (stdio) for each of the 22 venues that [OpenPapers](https://github.com/zhangleiniu/OpenPapers) covers.
Each is its own command, so a venue can be switched on or off by itself:

```bash
uvx --from "git+https://github.com/mahdikhashan/pi-ml-research#subdirectory=mcps/openpapers" openpapers-icml
```

or, in this folder, `uv run openpapers-icml`. Commands: `openpapers-<venue>` for `neurips`, `icml`, `iclr`, `aaai`, `cvpr`,
`colt`, `uai`, `jmlr`, `aistats`, `ijcai`, `acl`, `emnlp`, `naacl`, `iccv`, `eccv`, `tacl`, `eacl`, `coling`, `colm`, `corl`,
`aamas`, `ecai`.

pi-ml-research lists all 22 under Settings → MCP servers, **turned off** (22 servers at once would put about 130 tools in front
of the model). Turn on the venues you want; their tools appear in the chat as `openpapers_<venue>_*`.

## What every paper has

`id` (`<venue>:<year>:<source id>`), `title`, `authors`, `abstract`, `venue`, `year`, `doi` (`null` when the source has none),
`url` (the paper page) and `pdf_url`.

## Tools

| Tool | |
|---|---|
| `venue_info` | the venue, its years, where the data comes from, limits |
| `list_years` | the years OpenPapers covers (plus years found in local data) |
| `search_papers(query, year?, from_year?, to_year?, author?, limit)` | all words must match title, authors or abstract; without a year the latest year is searched; at most 8 years per call |
| `papers_by_author(author, …)` | papers with a matching author name |
| `list_papers(year?, offset, limit)` | one year in the source's order |
| `get_paper(id)` | one paper in full, with the whole abstract |

Abstracts in lists and search results are cut at 600 characters.

## Where the data comes from

OpenPapers itself publishes no data (it is the scrapers; mustcite.com has no API and asks AI crawlers to stay away), so each
server reads the venue's own open source, live, and keeps a week-long copy of each year in the cache folder
(`~/Library/Caches/openpapers-mcp`, or `OPENPAPERS_CACHE`).

| Venues | Source | Abstract |
|---|---|---|
| ACL, EMNLP, NAACL, EACL, COLING, TACL | ACL Anthology XML (GitHub) | yes (absent in the Anthology for some old years) |
| ICML, COLT, UAI, AISTATS, CoRL | PMLR `bibliography.bib` | yes |
| NeurIPS, CVPR, ICCV, JMLR, ECCV, IJCAI | the proceedings pages | read from each paper's page, for the papers a call returns |
| AAMAS | IFAAMAS contents page | none published |
| ICLR, COLM | OpenReview API, with your login | yes |
| AAAI, ECAI | not reachable by scripts | only from local data |

**Local data, for all 22.** Set `OPENPAPERS_DATA` (or OpenPapers' own `SCRAPER_DATA_ROOT`) to an OpenPapers output folder. A
server reads `metadata/<venue>/<venue>_<year>.json` from it before going to the network, which is the only way to get AAAI
and ECAI, and to fill gaps such as AAMAS abstracts.

**OpenReview (ICLR, COLM).** OpenReview answers anonymous scripts with a bot challenge, so these two need your own account:
`OPENREVIEW_USERNAME` and `OPENREVIEW_PASSWORD` in the server's environment. The password is only sent to
`api2.openreview.net` to log in. In pi-ml-research, remove the server in Settings → MCP servers and add it again with these
variables in *Environment*. *This path has not been tested with a real login.*

## Limits

- This package never tries to get around a bot challenge. A source that shows one (AAAI's OJS site, OpenReview without a login,
  DBLP) reports it, and the server says to use local data.
- Tracks: ACL-family servers keep the main program (long, short, industry, TACL's volumes) and leave out workshops, tutorials,
  demos and student research; IJCAI keeps the "Main Track" section when the proceedings name one; AAMAS keeps research papers.
  OpenPapers decides some of these with an LLM, so counts can differ.
- UAI 2015 and 2016 are on auai.org, not PMLR, so they need local data. NeurIPS years not yet on papers.nips.cc are not served.
- Years are what OpenPapers lists; a year that the source has not published yet returns an error saying so.

## Check it

```bash
uv run openpapers-check            # the newest year of every venue: papers, missing fields, a sample title
uv run openpapers-check icml acl   # only these
```
