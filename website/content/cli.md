# Command line

Everything in the app is also available as a command, from a source checkout:

```bash
cd backend/python
uv run pi-ml-research --help
```

| Command | What it does |
|---|---|
| `researches` | List researches. |
| `create "<name>"` | Create a research (`--origin empty` or `whole_graph`); prints its slug. |
| `add <slug> <papers…>` | Add papers by arXiv id, URL, PDF path or title. |
| `analyze <slug>` | Run the analysis: questions, maps, checked answers and opportunities. |
| `lineage <slug> <paper>` | Print the lineage around a paper. |
| `gaps <slug>` | Print the method × dataset coverage matrix. |
| `serve` | Run the backend the app talks to (127.0.0.1 only). |
| `mcp` | Run the app's tools as an MCP server on stdio. |
| `export-schema` | Write JSON Schema for every record type. |
| `corpus …` | Build, enrich, index, search and evaluate a literature corpus. |
| `corpus server …` | Install and manage the app's Qdrant server, and restore snapshots. |

Example:

```bash
uv run pi-ml-research create "Transformers"                  # prints the slug
uv run pi-ml-research add transformers 1706.03762 1810.04805
uv run pi-ml-research analyze transformers
uv run pi-ml-research gaps transformers
```

## Where data lives

| System | Folder |
|---|---|
| macOS | `~/Library/Application Support/pi-ml-research` |
| Windows | `%APPDATA%\pi-ml-research` |
| Linux | `~/.local/share/pi-ml-research` |

Set `PMR_DATA_DIR` to use another folder.
