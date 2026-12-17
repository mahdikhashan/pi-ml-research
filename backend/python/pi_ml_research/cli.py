"""`pi-ml-research` command line (alias `mrh`): serve the backend, run the MCP server, and drive pipelines headless."""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import typer

app = typer.Typer(add_completion=False, help="Sakuya: find research gaps in machine-learning papers")

from .retrieval.cli import corpus_app  # noqa: E402

app.add_typer(corpus_app, name="corpus")


@app.command()
def serve(port: int = 8765, host: str = "127.0.0.1") -> None:
    """Run the HTTP/WebSocket backend used by the UI."""
    import uvicorn

    from . import telemetry

    telemetry.init()  # before the app is imported, so the FastAPI integration sees it

    from .api import app as api
    from .chat import runner
    from .jobs import jobs

    url = f"http://{host}:{port}"
    runner.api_url = jobs.api_url = url
    print(f"PMR_READY {url}", flush=True)
    uvicorn.run(api, host=host, port=port, log_level="warning", timeout_graceful_shutdown=3)


@app.command()
def mcp() -> None:
    """Run the `pi-ml-research` MCP server on stdio (needs PMR_API and PMR_RESEARCH)."""
    from .mcp_server import main

    main()


@app.command("export-schema")
def export_schema(out: Path = Path(__file__).resolve().parents[3] / "schema") -> None:
    """Write JSON Schema for every record type."""
    from .schema import EXPORTED

    out.mkdir(parents=True, exist_ok=True)
    for name, model in EXPORTED.items():
        (out / f"{name}.schema.json").write_text(json.dumps(model.model_json_schema(by_alias=True), indent=2) + "\n")
        typer.echo(f"wrote {out / f'{name}.schema.json'}")


@app.command()
def researches() -> None:
    """List researches."""
    from .research import list_researches

    for r in list_researches():
        typer.echo(f"{r['slug']:32} {r['origin']:12} {r['n_papers']:5} papers  {r['name']}")


@app.command()
def create(name: str, origin: str = "empty") -> None:
    """Create a research (origin: empty | whole_graph)."""
    from .research import Workspace

    ws = Workspace.create(name, origin)
    typer.echo(ws.slug)


@app.command()
def add(research: str, inputs: list[str]) -> None:
    """Ingest papers (arXiv ids/URLs, PDF paths or titles) into a research, in this process."""
    from .pipeline.ingest import ingest
    from .research import get_workspace

    ws = get_workspace(research)
    for raw in inputs:
        t0 = time.time()
        pid = ingest(ws, raw, progress=lambda step, d=None: typer.echo(f"  [{step}] {json.dumps(d) if d else ''}"))
        typer.echo(f"{pid} ({time.time() - t0:.0f}s)")


@app.command()
def analyze(research: str) -> None:
    """Run the analysis pipeline (questions, maps, checked answers, opportunities)."""
    from .pipeline.analyze import analyze as run
    from .research import get_workspace

    ws = get_workspace(research)
    run(ws, progress=lambda step, d=None: typer.echo(f"  [{step}] {json.dumps(d) if d else ''}"))
    ws.write_views()
    for q in ws.question_rows():
        typer.echo(f"{q['id']:6} {q['status'] or '':20} {q['label']}")


@app.command()
def lineage(research: str, node: str, depth: int = 3, direction: str = "up") -> None:
    """Print a lineage subgraph."""
    from .research import LINEAGE_KINDS, get_workspace

    ws = get_workspace(research)
    g = json.loads(ws.index.subgraph([node], depth, direction, LINEAGE_KINDS))
    labels = {n["id"]: n["label"] for n in g["nodes"]}
    for e in g["edges"]:
        typer.echo(f"{labels.get(e['src'], e['src'])[:50]:50} -{e['kind']}-> {labels.get(e['dst'], e['dst'])[:50]}")


@app.command()
def gaps(research: str) -> None:
    """Print the method x dataset coverage matrix."""
    from .research import get_workspace

    cov = json.loads(get_workspace(research).index.coverage("method", "dataset", None))
    filled = {(c["row"], c["col"]): c["count"] for c in cov["cells"]}
    cols = cov["cols"][:12]
    typer.echo(" " * 28 + " ".join(c["id"][2:][:8].rjust(8) for c in cols))
    for r in cov["rows"][:30]:
        typer.echo(r["id"][2:][:28].ljust(28) + " ".join(str(filled.get((r["id"], c["id"]), "·")).rjust(8) for c in cols))


if __name__ == "__main__":
    app() if len(sys.argv) > 1 else app(["--help"])
