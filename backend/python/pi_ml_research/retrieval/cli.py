"""`pi-ml-research corpus ...`: build, enrich, index, search and evaluate the literature corpus (docs/retrieval.md)."""
from __future__ import annotations

import json
from pathlib import Path

import typer

corpus_app = typer.Typer(add_completion=False, help="Scientific literature retrieval: build, enrich, index, search, evaluate.")


def _say(msg: str) -> None:
    typer.echo(msg, err=True)


def _fail(e: Exception) -> None:
    _say(str(e))
    raise typer.Exit(1)


server_app = typer.Typer(add_completion=False, help="A Qdrant server the app runs itself, for large indexes.")
corpus_app.add_typer(server_app, name="server")


@server_app.command()
def install() -> None:
    """Download Qdrant into <data>/qdrant-server/. From then on retrieval uses it instead of the embedded store."""
    from . import server

    try:
        typer.echo(str(server.install(_say)))
    except RuntimeError as e:
        _fail(e)


@server_app.command("status")
def server_status() -> None:
    """Whether the server is installed and answering."""
    from . import server

    typer.echo(json.dumps({"installed": server.installed(), "version": server.VERSION, "running": server.running(),
                           "url": server.url(), "data": str(server.server_dir())}, indent=1))


@server_app.command()
def restore(snapshot: Path = typer.Argument(..., exists=True, dir_okay=False, help="a .snapshot of the research_papers collection")) -> None:
    """Load an index built elsewhere (for example on a GPU machine) from a Qdrant snapshot."""
    from .store import get_store

    try:
        store = get_store()
        store.restore(snapshot)
        typer.echo(json.dumps(store.status(), indent=1))
    except Exception as e:  # noqa: BLE001 - Qdrant's refusals are its own types; show the reason, not a traceback
        _fail(e)


@corpus_app.command()
def build(source: Path = typer.Argument(..., help="JSON lines with title, abstract (and id, authors, venue, year)")) -> None:
    """Normalise and deduplicate a paper file into <data>/retrieval/processed/papers.parquet."""
    from .corpus import build as run

    typer.echo(json.dumps(run(source).as_dict(), indent=1))


@corpus_app.command()
def enrich(extractor: str = typer.Option("rules", help="rules (no model call) | llm (the enricher role's model)"),
           limit: int = typer.Option(0, help="only the first N pending papers (0 = all)"), redo: bool = False,
           concurrency: int = 4, rpm: float = 60.0, retries: int = 2,
           model: str = typer.Option("", help="llm: provider/model id, default settings.models.enricher")) -> None:
    """Extract problem, methods, datasets, ... per paper into Parquet shards (resumable; independent of indexing)."""
    from . import enrich as en
    from .corpus import load

    papers = load()
    if extractor == "rules":
        rep = en.enrich_rules(papers, limit=limit or None, redo=redo, progress=_say)
    elif extractor == "llm":
        ref = None
        if model:
            from ..settings import ModelRef

            prov, _, mid = model.rpartition("/")
            ref = ModelRef(provider=prov or "claude-code", id=mid)
        rep = en.enrich_llm(papers, model_ref=ref, concurrency=concurrency, rpm=rpm, retries=retries, limit=limit or None, redo=redo, progress=_say)
    else:
        raise typer.BadParameter("extractor must be rules or llm")
    typer.echo(json.dumps(rep.as_dict(), indent=1))


@corpus_app.command()
def index(enrich: str = typer.Option("auto", help="which enrichment to join: auto | rules | llm | none"),
          sample: int = typer.Option(0, help="index a random subset of N papers (0 = all)"), limit: int = typer.Option(0, help="stop after N papers"),
          batch: int = 256, recreate: bool = False) -> None:
    """Embed the papers and upsert them into the Qdrant collection (resumable; skips what is already indexed)."""
    from .store import index_corpus

    rep = index_corpus(enrich=None if enrich == "none" else enrich, sample=sample or None, limit=limit or None, batch=batch, recreate=recreate, progress=_say)
    typer.echo(json.dumps(rep.as_dict(), indent=1))


@corpus_app.command()
def status() -> None:
    """What is indexed, with which models, and how many papers have each vector."""
    from .store import get_store

    typer.echo(json.dumps(get_store().status(), indent=1))


@corpus_app.command()
def search(query: str, k: int = typer.Option(10, "--k", "-k"), mode: str = "research", rerank: bool = True, hybrid: bool = True,
           year_from: int = typer.Option(0), as_json: bool = typer.Option(False, "--json")) -> None:
    """Natural-language search."""
    from .tools import run

    r = run("search_papers", {"query": query, "k": k, "mode": mode, "rerank": rerank, "hybrid": hybrid, "year_from": year_from or None})
    if as_json:
        typer.echo(json.dumps(r, indent=1, ensure_ascii=False))
        return
    typer.echo("plan: " + json.dumps(r["plan"].get("semantic_queries")) + " " + json.dumps(r["plan"].get("filters", {})))
    for p in r["papers"]:
        typer.echo(f"{p.get('year', '----')} {p['retrieval_scores']} {p['title'][:90]}  [{p['paper_id'][:8]}]")
    for n in r["notes"]:
        typer.echo(f"note: {n}", err=True)


@corpus_app.command()
def similar(paper_id: str = typer.Option("", help="an indexed paper"), file: Path | None = typer.Option(None, help="a text file with a title line and an abstract"),
            k: int = typer.Option(10, "--k", "-k")) -> None:
    """Papers related to one paper (indexed, or pasted from a file; the file is never indexed)."""
    from .tools import run

    r = run("find_similar_papers", {"paper_id": paper_id or None, "text": file.read_text() if file else None, "k": k})
    for p in r["papers"]:
        c = p.get("comparison", {})
        typer.echo(f"{p.get('year', '----')} {p['title'][:80]}  shared={c.get('shared_terms')}")


@corpus_app.command("eval-make")
def eval_make(n: int = typer.Option(12, help="queries per category"), seed: int = 0, out: Path = typer.Option(None)) -> None:
    """Build a silver (weakly labelled) benchmark from the indexed papers."""
    from ..paths import data_dir
    from . import evalbench
    from .corpus import load
    from .store import get_store

    ids = set(get_store()._manifest())
    papers = load().filter(__import__("polars").col("paper_id").is_in(list(ids)))
    bench = evalbench.make_silver(papers, n_per_category=n, seed=seed)
    out = out or data_dir() / "retrieval" / "eval" / "silver.jsonl"
    evalbench.save(bench, out)
    typer.echo(f"{len(bench)} queries -> {out}")


@corpus_app.command("eval-run")
def eval_run(benchmark: Path = typer.Option(None), configs: str = typer.Option("", help="comma-separated subset of: abstract_dense, multi_vector_dense, hybrid, hybrid_rerank")) -> None:
    """Compare retrieval configurations on a benchmark."""
    from ..paths import data_dir
    from . import evalbench
    from .search import get_retriever

    path = benchmark or data_dir() / "retrieval" / "eval" / "silver.jsonl"
    bench = evalbench.load(path)
    chosen = {k: v for k, v in evalbench.CONFIGS.items() if not configs or k in configs.split(",")}
    res = evalbench.run(bench, get_retriever(), chosen, progress=_say)
    typer.echo(evalbench.report(res))
    out = path.with_name("last-run.json")
    out.write_text(json.dumps([r.__dict__ for r in res], indent=1))
