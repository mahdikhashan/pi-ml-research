#!/usr/bin/env python3
"""Builds the website into website/_site: the home page and the docs (website/content/*.md, in the order of NAV).

    uv run --with markdown python website/build.py        # then: python3 -m http.server -d website/_site

Every link is relative, so the site works from any folder (GitHub Pages serves a project site under /<repo>/)."""
from __future__ import annotations

import html
import re
import shutil
import sys
from pathlib import Path

import markdown

HERE = Path(__file__).parent
OUT = HERE / "_site"
REPO = "mahdikhashan/pi-ml-research"
NAME = "pi-ml-research"

# (group, slug, title). The first page is the docs home.
NAV = [
    ("Get started", "", "Overview"),
    ("Get started", "install", "Install"),
    ("Research", "papers", "Papers and the Explorer"),
    ("Research", "questions", "Questions, gaps and opportunities"),
    ("Research", "lineage", "Lineage and trajectory"),
    ("Chat", "chat", "Chat and commands"),
    ("Chat", "models", "Models and providers"),
    ("Workspace", "files", "Files, PDFs and tables"),
    ("Workspace", "literature", "Literature search"),
    ("Reference", "cli", "Command line"),
    ("Reference", "privacy", "Your data and privacy"),
    ("Reference", "releases", "Releases and updates"),
]


def href(root: str, slug: str) -> str:
    return f"{root}docs/{slug}/" if slug else f"{root}docs/"


def head(root: str, title: str, desc: str) -> str:
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{html.escape(title)}</title>
<meta name="description" content="{html.escape(desc)}">
<meta name="color-scheme" content="light dark">
<link rel="icon" type="image/png" href="{root}assets/favicon.png">
<link rel="apple-touch-icon" href="{root}assets/apple-touch-icon.png">
<link rel="stylesheet" href="{root}assets/style.css">
<script>try{{var t=localStorage.getItem('theme');if(t)document.documentElement.dataset.theme=t}}catch(e){{}}</script>
</head>
<body>
"""


def topbar(root: str, active: str) -> str:
    def a(name: str, url: str, key: str) -> str:
        return f'<a href="{url}"{" aria-current=page" if key == active else ""}>{name}</a>'

    return f"""<header class="top">
  <a class="brand" href="{root}"><img src="{root}assets/logo.png" alt="" width="28" height="28"><span>{NAME}</span></a>
  <nav aria-label="Primary">
    {a("Docs", href(root, ""), "docs")}
    {a("Releases", f"https://github.com/{REPO}/releases", "releases")}
    <a class="gh" href="https://github.com/{REPO}">GitHub</a>
    <button class="theme" type="button" aria-label="Switch between light and dark">◐</button>
  </nav>
</header>
"""


FOOT = """<script src="{root}assets/site.js" defer></script>
</body>
</html>
"""

DOWNLOAD = """<div class="dl">
  <a class="btn primary" data-dl="mac" href="https://github.com/{repo}/releases/latest">
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M16.4 12.6c0-2.3 1.9-3.4 2-3.5-1.1-1.6-2.8-1.8-3.4-1.8-1.4-.1-2.8.9-3.5.9-.7 0-1.8-.8-3-.8-1.5 0-2.9.9-3.7 2.3-1.6 2.7-.4 6.8 1.1 9 .8 1.1 1.7 2.3 2.8 2.2 1.1 0 1.6-.7 2.9-.7 1.3 0 1.7.7 2.9.7 1.2 0 2-1.1 2.7-2.2.9-1.3 1.2-2.5 1.2-2.6-.1 0-2.9-1.1-3-4.5zM14.2 5.8c.6-.8 1-1.8.9-2.8-.9 0-2 .6-2.6 1.4-.6.7-1.1 1.7-.9 2.7 1 .1 2-.5 2.6-1.3z"/></svg>
    Download for macOS</a>
  <details class="more"><summary>Other platforms</summary>
    <a data-dl="win" href="https://github.com/{repo}/releases/latest">Windows (x64)</a>
    <a data-dl="linux" href="https://github.com/{repo}/releases/latest">Linux (x64, AppImage)</a>
    <a href="https://github.com/{repo}/releases">All releases, including canary builds</a>
  </details>
</div>
<p class="fine" data-dl-note>Apple silicon. The build is not signed: <a href="{docs}install/">how to open it the first time</a>.</p>
"""


def render_md(text: str) -> tuple[str, list[tuple[int, str, str]]]:
    md = markdown.Markdown(extensions=["fenced_code", "tables", "toc", "sane_lists"], extension_configs={"toc": {"permalink": False}})
    body = md.convert(text)
    heads = [(t["level"], t["id"], t["name"]) for t in md.toc_tokens for t in [t, *t.get("children", [])] if t["level"] in (2, 3)]
    return body, heads


def doc_page(i: int, root: str) -> str:
    group, slug, title = NAV[i]
    src = HERE / "content" / f"{slug or 'index'}.md"
    body, heads = render_md(src.read_text(encoding="utf-8"))
    body = re.sub(r"^<h1[^>]*>.*?</h1>\s*", "", body, count=1, flags=re.S)
    body = body.replace("<p>{{download}}</p>", DOWNLOAD.format(repo=REPO, docs=root + "docs/"))
    side, last = [], None
    for g, s, t in NAV:
        if g != last:
            side.append(f'<p class="grp">{g}</p>')
            last = g
        side.append(f'<a href="{href(root, s)}"{" aria-current=page" if s == slug else ""}>{html.escape(t)}</a>')
    prev = NAV[i - 1] if i else None
    nxt = NAV[i + 1] if i + 1 < len(NAV) else None
    pager = "".join([
        f'<a class="prev" href="{href(root, prev[1])}"><small>Previous</small>{html.escape(prev[2])}</a>' if prev else "<span></span>",
        f'<a class="next" href="{href(root, nxt[1])}"><small>Next</small>{html.escape(nxt[2])}</a>' if nxt else "<span></span>",
    ])
    toc = "".join(f'<a class="l{lv}" href="#{i_}">{html.escape(n)}</a>' for lv, i_, n in heads)
    first = re.search(r"<p>(.*?)</p>", body, flags=re.S)
    desc = re.sub(r"<[^>]+>", "", first.group(1)) if first else title
    return (
        head(root, f"{title} · {NAME} docs", desc[:200])
        + topbar(root, "docs")
        + f"""<div class="docs">
  <aside class="side" aria-label="Documentation"><button class="side-toggle" type="button" aria-expanded="false">Menu</button><nav>{''.join(side)}</nav></aside>
  <main class="doc"><h1>{html.escape(title)}</h1>
{body}
    <div class="pager">{pager}</div>
  </main>
  <aside class="toc" aria-label="On this page">{('<p class="grp">On this page</p>' + toc) if toc else ''}</aside>
</div>
"""
        + FOOT.format(root=root)
    )


def home() -> str:
    root = "./"
    cards = [
        ("Read papers in full", "Add arXiv ids, links, PDFs or titles. Each paper becomes a record: problem, methods, datasets, results, limits.", "papers/"),
        ("Questions with checked answers", "Papers on the same problem are grouped. Each question gets an answer where a second model checks every claim.", "questions/"),
        ("Gaps and opportunities", "A method × dataset matrix shows what nobody tried. Opportunities are ranked and carry their evidence.", "questions/"),
        ("Lineage", "Trace which paper introduced a method, what builds on it, and how papers cite each other.", "lineage/"),
        ("History like git", "Branches, forks and merges for lines of inquiry. Every change is a step you can preview, compare and check out.", "lineage/"),
        ("A chat that drives the app", "It sees what you have open, selects papers, opens lineages, highlights gaps and runs procedures like a literature review.", "chat/"),
        ("Files, PDFs and tables", "Read PDFs with highlights, browse the code the agent writes, and open or save the tables in its answers.", "files/"),
        ("Search 200,000 papers", "Index a conference corpus once and search it by method, problem or dataset, on your computer.", "literature/"),
    ]
    grid = "".join(f'<a class="card" href="{root}docs/{u}"><h3>{html.escape(t)}</h3><p>{html.escape(d)}</p></a>' for t, d, u in cards)
    steps = [
        ("Install", "Download the app, sign in to Claude Code or add another model provider."),
        ("Add papers", "Create a research and drop in papers, or load a corpus such as NeurIPS 2026."),
        ("Analyse", "One click groups the papers, answers the questions and ranks opportunities."),
        ("Ask", "Chat with the workspace: compare methods, check novelty, review a paper, reproduce a result."),
    ]
    steps_html = "".join(f"<li><b>{html.escape(t)}</b><span>{html.escape(d)}</span></li>" for t, d in steps)
    return (
        head(root, f"{NAME}: find research gaps in machine-learning papers", "A desktop app that reads machine-learning papers in full and finds the gaps and opportunities between them. Local first.")
        + topbar(root, "home")
        + f"""<main>
<section class="hero">
  <img class="mark" src="{root}assets/logo.png" alt="{NAME} logo" width="88" height="88">
  <h1>Find the gaps between machine-learning papers</h1>
  <p class="lede">{NAME} reads papers in full, links methods to the papers they come from, and shows what nobody has tried. It runs on your computer, with the coding agent you already use.</p>
  {DOWNLOAD.format(repo=REPO, docs=root + "docs/")}
  <figure class="shot"><picture><source srcset="{root}assets/shot-dark.jpg" media="(prefers-color-scheme: dark)"><img src="{root}assets/shot-light.jpg" alt="The app: a chat with a table on the left, the Files panel with code on the right" width="800" height="520"></picture></figure>
</section>
<section class="band"><div class="wrap">
  <h2>What it does</h2>
  <div class="grid">{grid}</div>
</div></section>
<section class="wrap how">
  <h2>How it works</h2>
  <ol class="steps">{steps_html}</ol>
  <p><a class="btn" href="{root}docs/">Read the docs</a></p>
</section>
<section class="band"><div class="wrap local">
  <h2>Your research stays yours</h2>
  <p>Papers, conversations and results are files on your machine. The backend listens on 127.0.0.1 only. API keys are kept in the system keychain. The code is open source under the Apache 2.0 licence.</p>
  <p><a href="{root}docs/privacy/">What is stored and what is sent</a> · <a href="https://github.com/{REPO}">Source on GitHub</a></p>
</div></section>
</main>
<footer class="foot"><span>{NAME}</span><span><a href="https://github.com/{REPO}">GitHub</a> · <a href="https://github.com/{REPO}/releases">Releases</a> · <a href="https://github.com/{REPO}/blob/dev/LICENSE">Apache 2.0</a></span></footer>
"""
        + FOOT.format(root=root)
    )


def main() -> int:
    if OUT.exists():
        shutil.rmtree(OUT)
    (OUT / "docs").mkdir(parents=True)
    shutil.copytree(HERE / "assets", OUT / "assets")
    (OUT / "index.html").write_text(home(), encoding="utf-8")
    (OUT / ".nojekyll").write_text("")
    missing = [s for _, s, _ in NAV if not (HERE / "content" / f"{s or 'index'}.md").exists()]
    if missing:
        print("missing content:", ", ".join(missing), file=sys.stderr)
        return 1
    for i, (_, slug, _) in enumerate(NAV):
        folder = OUT / "docs" / slug if slug else OUT / "docs"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "index.html").write_text(doc_page(i, "../" * (2 if slug else 1)), encoding="utf-8")
    print(f"built {len(NAV) + 1} pages in {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
