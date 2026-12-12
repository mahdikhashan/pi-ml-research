"""What is on a PDF page, for the interactive viewer: layout regions (figures, tables, formulas, algorithms),
citations with their reference entries, source-code links, research questions, contribution sentences and,
for the paper, its authors and venue.

Layout detection is PaddleOCR's PP-DocLayout_plus-L (Apache-2.0), run as ONNX with onnxruntime, so Paddle
itself is not needed. The model (124 MB) is downloaded on first use. Everything else is read from the PDF's
own text and links with PyMuPDF; nothing is sent to a model provider. Results are cached per PDF and page."""
from __future__ import annotations

import hashlib
import json
import re
import threading
import unicodedata
from pathlib import Path

import numpy as np
import pymupdf

from . import highlights, library
from .paths import data_dir, library_dir
from .research import Workspace

VERSION = 1  # bump to drop cached pages
MODEL_REPO = "PaddlePaddle/PP-DocLayout_plus-L_onnx"
MODEL_REV = "feb74619326f634e0e883218598096a3733ad9f7"
MODEL_SHA256 = "77afb2caa74dd13240d087d2eced91d7fcd2caebd16006a0a66162fc8707ff0e"
MODEL_URL = f"https://huggingface.co/{MODEL_REPO}/resolve/{MODEL_REV}/inference.onnx"
LABELS = ("paragraph_title image text number abstract content figure_title formula table reference doc_title footnote "
          "header algorithm footer seal chart formula_number aside_text reference_content").split()
KINDS = {"image": "figure", "chart": "figure", "table": "table", "formula": "formula", "algorithm": "algorithm"}
MIN_SCORE = 0.5
CODE_HOSTS = re.compile(r"(github\.com|github\.io|gitlab\.com|huggingface\.co|bitbucket\.org|codeberg\.org|zenodo\.org)", re.I)

_session = None
_session_lock = threading.Lock()


# ---- the layout model --------------------------------------------------------------------------------------


def model_path() -> Path:
    return data_dir() / "models" / "paddle-layout" / f"{MODEL_REV[:8]}.onnx"


def model_ready() -> bool:
    return model_path().exists()


def ensure_model() -> Path:
    """Download the layout model once; the file is kept only if it matches the pinned checksum."""
    path = model_path()
    with _session_lock:
        if path.exists():
            return path
        import httpx

        path.parent.mkdir(parents=True, exist_ok=True)
        part = path.with_suffix(".part")
        digest = hashlib.sha256()
        with httpx.stream("GET", MODEL_URL, follow_redirects=True, timeout=600) as r:
            r.raise_for_status()
            with part.open("wb") as out:
                for chunk in r.iter_bytes():
                    digest.update(chunk)
                    out.write(chunk)
        if digest.hexdigest() != MODEL_SHA256:
            part.unlink(missing_ok=True)
            raise RuntimeError("the downloaded layout model does not match its checksum")
        part.replace(path)
    return path


def _layout(rgb: np.ndarray) -> list[tuple[str, float, list[float]]]:
    """(label, score, [x0, y0, x1, y1] as fractions of the page) for each region found."""
    global _session
    path = ensure_model()
    from PIL import Image

    h, w = rgb.shape[:2]
    img = np.asarray(Image.fromarray(rgb).resize((800, 800), Image.BICUBIC), np.float32) / 255.0
    with _session_lock:
        if _session is None:
            import onnxruntime as ort

            _session = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
        feed = {"image": np.ascontiguousarray(img.transpose(2, 0, 1))[None], "im_shape": np.array([[800, 800]], np.float32),
                "scale_factor": np.array([[800 / h, 800 / w]], np.float32)}
        boxes = _session.run(None, {i.name: feed[i.name] for i in _session.get_inputs()})[0]
    out = []
    for cls, score, x0, y0, x1, y1 in boxes:
        if score >= MIN_SCORE and 0 <= int(cls) < len(LABELS):
            out.append((LABELS[int(cls)], float(score), [max(0.0, x0 / w), max(0.0, y0 / h), min(1.0, x1 / w), min(1.0, y1 / h)]))
    return out


# ---- text of the page --------------------------------------------------------------------------------------


def _frac(rect, page) -> list[float]:
    w, h = page.rect.width, page.rect.height
    return [round(rect[0] / w, 5), round(rect[1] / h, 5), round(rect[2] / w, 5), round(rect[3] / h, 5)]


def _sentences(page) -> list[str]:
    out: list[str] = []
    for block in page.get_text("blocks"):
        if block[6] != 0:
            continue
        text = re.sub(r"(\w)-\n(\w)", r"\1\2", block[4]).replace("\n", " ")
        out += [s.strip() for s in re.split(r"(?<=[.!?])\s+(?=[A-Z(•])", text) if len(s.strip()) > 20]
    return out


_QUESTION = re.compile(r"\?$|^\(?RQ\s?\d")
_CONTRIB = re.compile(r"\b(we|this (?:paper|work|study))\b[^.]{0,60}?\b(propose|introduce|present|develop|show|demonstrate|contribute|identify|release|find)s?\b", re.I)


def _marks(page, number: int, references_from: int) -> list[dict]:
    marks: list[dict] = []
    words = highlights._page_words(page)
    have = [t for t, _ in words]

    def locate(sentence: str) -> list[list[float]]:
        want = highlights._tokens(sentence)
        for start in range(len(have) - len(want) + 1):
            if want and have[start : start + len(want)] == want:
                return highlights.line_rects(page, words[start : start + len(want)])
        return []

    if number < references_from:
        contributions = 0
        for s in _sentences(page):
            kind = "question" if _QUESTION.search(s) and len(s) < 400 else None
            if not kind and number <= 3 and contributions < 6 and _CONTRIB.search(s) and len(s) < 500:
                kind = "contribution"
                contributions += 1
            if kind and (rects := locate(s)):
                marks.append({"kind": kind, "text": s[:600], "rects": rects})
    seen: set[tuple] = set()
    for link in page.get_links():
        uri = link.get("uri") or ""
        if CODE_HOSTS.search(uri):
            rect = _frac(link["from"], page)
            seen.add(tuple(rect))
            marks.append({"kind": "code", "url": uri, "text": uri, "rects": [rect]})
    for w in page.get_text("words"):  # a URL written out without a link
        if CODE_HOSTS.search(w[4]):
            rect = _frac(w[:4], page)
            if not any(abs(rect[0] - r[0]) < 0.03 and abs(rect[1] - r[1]) < 0.01 for r in seen):
                url = w[4].strip(".,;()[]{}<>")
                marks.append({"kind": "code", "url": url if url.startswith("http") else f"https://{url}", "text": url, "rects": [rect]})
    return marks


# ---- citations ---------------------------------------------------------------------------------------------


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", unicodedata.normalize("NFKD", s).lower()).strip()


def _lines(page) -> list[tuple[float, float, str]]:
    out = []
    for block in page.get_text("dict")["blocks"]:
        for line in block.get("lines", []):
            text = "".join(span["text"] for span in line["spans"]).strip()
            if text:
                out.append((line["bbox"][1], line["bbox"][0], text))
    return sorted(out, key=lambda t: (t[1] > page.rect.width * 0.5, t[0]))


def _entry_at(lines, x: float, y: float, starts: list[tuple[float, float]]) -> str:
    """The reference entry beginning at a citation link's destination (x, y from the top)."""
    first = next((i for i, (ly, lx, _) in enumerate(lines) if abs(ly - y) < 14 and abs(lx - x) < 45), None)
    if first is None:
        return ""
    got = [lines[first]]
    for ly, lx, text in lines[first + 1 : first + 10]:
        if re.match(r"\[\d+\]", text) or ly - got[-1][0] > 18 or ly < got[-1][0] - 2:
            break
        if any(abs(ly - sy) < 6 and abs(lx - sx) < 8 for sx, sy in starts):
            break
        got.append((ly, lx, text))
    return re.sub(r"(\w)- (\w)", r"\1\2", " ".join(t for _, _, t in got))


def _describe(entry: str, references: list) -> dict:
    """Title, year and arXiv id of a reference entry, preferring what ingest already knows about the paper."""
    body = re.sub(r"^\[\d+\]\s*", "", entry)
    flat = _norm(body)
    for r in references:
        key = _norm(r.title)
        if len(key) > 15 and key in flat:
            return {"title": r.title, "year": r.year, "arxiv": r.arxiv, "entry": body[:600]}
    arxiv = re.search(r"arXiv[: ](\d{4}\.\d{4,5})", body) or re.search(r"abs/(\d{4}\.\d{4,5})", body)
    parts = [p.strip() for p in re.split(r"(?:(?<=[a-z)\]]{2})\.|(?<=\?))\s+(?=[A-Z])", body) if p.strip()]
    title = (parts[1] if len(parts) > 1 else parts[0] if parts else body).rstrip(".")[:250]
    year = re.findall(r"\b(?:19|20)\d\d\b", body)
    return {"title": title, "year": int(year[-1]) if year else None, "arxiv": arxiv.group(1) if arxiv else None, "entry": body[:600]}


def _citations(doc, page, references: list) -> list[dict]:
    links = [l for l in page.get_links() if str(l.get("nameddest") or "").startswith("cite.") and l.get("page", -1) >= 0]
    if not links:
        return []
    starts: dict[int, list[tuple[float, float]]] = {}
    for pg in doc:  # where every cited entry begins, so one entry does not run into the next
        for l in pg.get_links():
            if str(l.get("nameddest") or "").startswith("cite.") and l.get("page", -1) >= 0:
                starts.setdefault(l["page"], []).append((l["to"].x, doc[l["page"]].rect.height - l["to"].y))
    cache: dict[int, list] = {}
    out = []
    for l in links:
        target = l["page"]
        if target not in cache:
            cache[target] = _lines(doc[target])
        x, y = l["to"].x, doc[target].rect.height - l["to"].y
        entry = _entry_at(cache[target], x, y, [s for s in starts.get(target, []) if abs(s[1] - y) > 6])
        if entry:
            out.append({"key": l["nameddest"][5:], "rects": [_frac(l["from"], page)], **_describe(entry, references)})
    return out


def _references_from(doc) -> int:
    """The first page of the reference list (so questions there are not marked); beyond the end if none."""
    for n, page in enumerate(doc, 1):
        if re.search(r"^\s*(\d+\.?\s*)?(References|Bibliography)\s*$", page.get_text(), re.M):
            return n + 1  # the page holding the heading still has body text
    return doc.page_count + 1


# ---- one page ----------------------------------------------------------------------------------------------


def _cache_file(path: Path, number: int) -> Path:
    d = library_dir() / "analysis" / path.stem
    d.mkdir(parents=True, exist_ok=True)
    return d / f"v{VERSION}-page-{number}.json"


def analyse_page(paper_id: str, number: int) -> dict:
    path = highlights.pdf_path(paper_id)
    cache = _cache_file(path, number)
    if cache.exists():
        return json.loads(cache.read_text(encoding="utf-8"))
    paper = library.get_paper(paper_id)
    with highlights._lock, pymupdf.open(path) as doc:
        if not 1 <= number <= doc.page_count:
            raise ValueError(f"page {number} of {doc.page_count}")
        page = doc[number - 1]
        pm = page.get_pixmap(matrix=pymupdf.Matrix(2, 2))
        rgb = np.frombuffer(pm.samples, np.uint8).reshape(pm.height, pm.width, pm.n)[:, :, :3].copy()
        regions_found = None
        out = {"page": number, "marks": [], "citations": [], "authors": [], "regions": [], "notes": []}
        for key, read, what in (("marks", lambda: _marks(page, number, _references_from(doc)), "text highlights"),
                                ("citations", lambda: _citations(doc, page, paper.references if paper else []), "citations")):
            try:  # an odd PDF loses one feature on one page, not the whole page
                out[key] = read()
            except Exception as e:  # noqa: BLE001
                out["notes"].append(f"{what} could not be read on page {number}: {str(e)[:160]}")
        if number == 1 and paper:
            for name in paper.authors:
                if hits := page.search_for(name):
                    out["authors"].append({"name": name, "rects": [_frac(hits[0], page)]})
    try:
        regions_found = _layout(rgb)
    except Exception as e:  # noqa: BLE001 - without the model the text features still work
        out["notes"].append(f"figures, tables and formulas were not detected: {str(e)[:160]}")
    if regions_found is not None:
        captions = [r for label, _, r in regions_found if label == "figure_title"]
        with highlights._lock, pymupdf.open(path) as doc:
            page = doc[number - 1]
            w, h = page.rect.width, page.rect.height

            def text_in(r) -> str:
                return " ".join(page.get_textbox(pymupdf.Rect(r[0] * w, r[1] * h, r[2] * w, r[3] * h)).split())[:600]

            counts: dict[str, int] = {}
            for label, score, r in sorted(regions_found, key=lambda t: (t[2][1], t[2][0])):
                kind = KINDS.get(label)
                if not kind:
                    continue
                counts[kind] = counts.get(kind, 0) + 1
                near = sorted((c for c in captions if min(r[2], c[2]) > max(r[0], c[0])), key=lambda c: min(abs(c[1] - r[3]), abs(r[1] - c[3])))
                caption = text_in(near[0]) if near and kind in ("figure", "table", "algorithm") and min(abs(near[0][1] - r[3]), abs(r[1] - near[0][3])) < 0.08 else ""
                out["regions"].append({"id": f"p{number}-{kind}-{counts[kind]}", "kind": kind, "rect": [round(float(v), 5) for v in r],
                                       "score": round(score, 3), "caption": caption, "text": text_in(r) if kind != "figure" else ""})
        # a "question" or "we show" inside a figure or table is an example or a label, not the paper speaking
        def inside(rect) -> bool:
            x, y = (rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2
            return any(g["rect"][0] <= x <= g["rect"][2] and g["rect"][1] <= y <= g["rect"][3] for g in out["regions"] if g["kind"] in ("figure", "table", "algorithm"))

        out["marks"] = [m for m in out["marks"] if m["kind"] == "code" or not inside(m["rects"][0])]
        if not out["notes"]:  # a page with something missing is read again next time
            cache.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")  # only a complete page is cached
    return out


# ---- the paper ---------------------------------------------------------------------------------------------

_VENUES = r"NeurIPS|ICML|ICLR|CVPR|ICCV|ECCV|AAAI|IJCAI|NAACL|EMNLP|ACL|COLING|COLM|KDD|SIGIR|COLT|AISTATS|UAI"


def venue(paper_id: str) -> dict:
    """Where the paper appeared, and how that is known. Falls back to "arXiv preprint"; never guesses a conference."""
    paper = library.get_paper(paper_id)
    if paper and paper.venue:
        return {"name": paper.venue, "source": "the paper's record"}
    path = highlights.pdf_path(paper_id)
    with highlights._lock, pymupdf.open(path) as doc:
        first = doc[0].get_text()
    for rx in (r"(?:Published|Accepted) (?:as a [\w ]+? )?(?:paper )?(?:at|to|in) ((?:%s)\b[^\n.,]{0,12})" % _VENUES,
               r"(Proceedings of the [^\n]{5,110}?(?:Conference|Symposium|Meeting|Workshop)[^\n]{0,60})",
               r"\b((?:%s)\s?(?:20\d\d|’\d\d|'\d\d))\b" % _VENUES,
               r"((?:Transactions on|Journal of) [A-Z][^\n.,]{3,60})"):
        if m := re.search(rx, first):
            return {"name": " ".join(m.group(1).split()), "source": "printed on the first page"}
    if paper:
        try:
            import polars as pl

            from .retrieval.config import processed_path

            if processed_path().exists():
                rows = (pl.scan_parquet(processed_path()).filter(pl.col("title").str.to_lowercase() == paper.title.lower())
                        .select("venue", "year").collect().to_dicts())
                if rows and rows[0]["venue"]:
                    return {"name": f"{rows[0]['venue'].upper()} {rows[0]['year'] or ''}".strip(), "source": "the literature corpus, by title"}
        except Exception:  # noqa: BLE001 - no corpus: fall through
            pass
    return {"name": "arXiv preprint" if paper_id.startswith("arxiv:") else "", "source": "no venue found"}


def info(paper_id: str) -> dict:
    paper = library.get_paper(paper_id)
    return {"title": paper.title if paper else paper_id, "authors": paper.authors if paper else [], "venue": venue(paper_id),
            "model_ready": model_ready(), "pages": len(highlights.pages(paper_id))}


def _same(a: str, b: str) -> bool:
    return _norm(a) == _norm(b)


def author(ws: Workspace, name: str) -> dict:
    """An author's papers: in this research (with co-authors, for the graph), in other researches' library, and in
    the literature corpus. Matching is by name only, so two people with one name are not told apart."""
    mine, others = [], []
    visible = set(ws.visible_papers())
    for pid in library.all_library_ids():
        p = library.get_paper(pid)
        if p and any(_same(name, a) for a in p.authors):
            row = {"id": pid, "title": p.title, "year": p.year}
            (mine if pid in visible else others).append(row | ({"authors": p.authors} if pid in visible else {}))
    corpus: list[dict] = []
    try:
        import polars as pl

        from .retrieval.config import processed_path

        if processed_path().exists():
            corpus = (pl.scan_parquet(processed_path()).filter(pl.col("authors").list.contains(name))
                      .select(pl.col("paper_id").alias("id"), "title", "year").sort("year", descending=True).head(50).collect().to_dicts())
    except Exception:  # noqa: BLE001
        corpus = []
    return {"name": name, "in_research": mine, "elsewhere": others, "corpus": corpus}


def crop(paper_id: str, number: int, rect: list[float]) -> bytes:
    """A region of a page as PNG (for attaching a figure, table or formula to the chat)."""
    path = highlights.pdf_path(paper_id)
    with highlights._lock, pymupdf.open(path) as doc:
        if not 1 <= number <= doc.page_count:
            raise ValueError(f"page {number} of {doc.page_count}")
        page = doc[number - 1]
        w, h = page.rect.width, page.rect.height
        x0, y0, x1, y1 = (min(1.0, max(0.0, float(v))) for v in rect)
        if x1 - x0 < 0.01 or y1 - y0 < 0.005:
            raise ValueError("that region is too small")
        clip = pymupdf.Rect(x0 * w - 4, y0 * h - 4, x1 * w + 4, y1 * h + 4) & page.rect
        return page.get_pixmap(matrix=pymupdf.Matrix(2.5, 2.5), clip=clip).tobytes("png")


# ---- the paper as chat context -----------------------------------------------------------------------------

_HEADING = re.compile(r"^(?:\d{1,2}(?:\.\d{1,2})*\.?|[A-Z](?:\.\d{1,2})+)\s+[A-Z][^\n]{2,70}$")
_CAPTION = re.compile(r"^(Figure|Fig\.|Table|Algorithm)\s*(\d+)\s*[.:|]\s*(.+)", re.S)


def context(paper_id: str) -> dict:
    """What the chat should know about an open paper: its record and the structure read from the PDF (sections,
    figure and table captions, code links, contributions, questions, the works it cites). No model is involved;
    anything not found is simply absent."""
    paper = library.get_paper(paper_id)
    path = highlights.pdf_path(paper_id)
    analysed = len(list((library_dir() / "analysis" / path.stem).glob(f"v{VERSION}-page-*.json")))
    cache = library_dir() / "analysis" / path.stem / f"v{VERSION}-context-{analysed}.json"
    if cache.exists():
        return json.loads(cache.read_text(encoding="utf-8"))
    sections: list[str] = []
    captions: dict[str, str] = {}
    code: list[str] = []
    contributions: list[str] = []
    questions: list[str] = []
    with highlights._lock, pymupdf.open(path) as doc:
        n_pages = doc.page_count
        references_from = _references_from(doc)
        for number, page in enumerate(doc, 1):
            for block in page.get_text("blocks"):
                text = " ".join(block[4].split())
                if m := _CAPTION.match(text):
                    kind = "Figure" if m[1].startswith("Fig") else m[1]
                    captions.setdefault(f"{kind} {m[2]}", f"(p. {number}) {m[3][:180]}")
                elif number < references_from:
                    for line in block[4].splitlines() if len(block[4]) < 200 else []:
                        head = " ".join(line.split())
                        if _HEADING.match(head) and len(sections) < 40:
                            sections.append(f"{head} (p. {number})")
                    joined = " ".join(block[4].replace("\n", " ").split())
                    if re.fullmatch(r"\d{1,2}(?:\.\d{1,2})*\.? [A-Z][^.]{2,70}", joined) and len(sections) < 40:
                        sections.append(f"{joined} (p. {number})")  # a heading split over two lines
            if number <= 6 or number == n_pages:
                for mark in _marks(page, number, references_from):
                    bucket = {"code": code, "contribution": contributions, "question": questions}[mark["kind"]]
                    if mark["kind"] == "question" and (number > 3 or re.match(r"^\(?[QA]\s?:", mark["text"])):
                        continue  # past the introduction a question is mostly an example in a figure or prompt
                    value = mark.get("url") if mark["kind"] == "code" else mark["text"][:300]
                    if value and value not in bucket and len(bucket) < 6:
                        bucket.append(value)
    out: dict = {"id": paper_id, "title": paper.title if paper else paper_id, "pages": n_pages}
    if paper:
        out.update({k: v for k, v in {
            "authors": paper.authors[:20], "year": paper.year, "abstract": (paper.abstract or paper.summary or "")[:900] or None,
            "methods": [f"{m.key} ({m.role})" for m in paper.methods[:15]] or None,
            "datasets": [d.key for d in paper.datasets[:10]] or None,
            "cites": [r.title + (f" [arxiv:{r.arxiv}]" if r.arxiv else "") for r in paper.references[:30]] or None,
            "n_references": len(paper.references) or None,
        }.items() if v})
    where = venue(paper_id)
    if where["name"]:
        out["venue"] = where["name"]
    out.update({k: v for k, v in {"sections": list(dict.fromkeys(sections)), "figures_and_tables": captions,
                                  "code": code, "contributions": contributions, "research_questions": questions}.items() if v})
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    return out


def words(paper_id: str, number: int) -> list[list]:
    """[x0, y0, x1, y1, word] (fractions of the page) in reading order, for a selectable text layer."""
    path = highlights.pdf_path(paper_id)
    with highlights._lock, pymupdf.open(path) as doc:
        if not 1 <= number <= doc.page_count:
            raise ValueError(f"page {number} of {doc.page_count}")
        page = doc[number - 1]
        return [[*_frac(w[:4], page), w[4]] for w in page.get_text("words")]
