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

VERSION = 3  # bump to drop cached pages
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

            options = ort.SessionOptions()
            # The default takes every performance core for as long as the paper is being read, and the whole app
            # stutters (#186). Half of them keeps the window smooth; a page takes longer in the background.
            options.intra_op_num_threads = 2
            options.add_session_config_entry("session.intra_op.allow_spinning", "0")
            _session = ort.InferenceSession(str(path), sess_options=options, providers=["CPUExecutionProvider"])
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

_AFFILIATION = re.compile(r"(?i)@|https?:|\b(universit|institu|school|academy|laborator|labs?\b|department|dept|college|cent(?:er|re)|research|"
                          r"scienc|intelligence|technolog|engineering|comput|inc\b|corporation|company|group|team|faculty)")
_PERSON = re.compile(r"^(?:[^\W\d_][\w'’.-]*)(?: (?:[^\W\d_][\w'’.-]*|van|von|de|del|der|da|di|le|la|bin)){1,4}$")


def _read_authors(page) -> list[str]:
    """Names between the title and the abstract on the first page: the lines set in the same font as the first
    one that reads as a person's name. Superscript markers and affiliation lines are left out."""
    lines = [ln for b in page.get_text("dict")["blocks"] for ln in b.get("lines", []) if abs(ln["dir"][1]) < 0.1]
    if not lines:
        return []
    title_size = max(sp["size"] for ln in lines for sp in ln["spans"] if sp["text"].strip())
    top = max(ln["bbox"][3] for ln in lines if any(sp["size"] >= title_size - 0.5 for sp in ln["spans"]))
    end = next((ln["bbox"][1] for ln in lines if re.match(r"(?i)\s*a ?bstract\b", "".join(sp["text"] for sp in ln["spans"]))),
               page.rect.height * 0.45)
    names: list[str] = []
    style = None
    for ln in sorted(lines, key=lambda x: (round(x["bbox"][1]), x["bbox"][0])):
        if not top - 1 <= ln["bbox"][1] < end:
            continue
        spans = [sp for sp in ln["spans"] if sp["text"].strip()]
        if not spans or _AFFILIATION.search("".join(sp["text"] for sp in ln["spans"])):
            continue
        size = max(sp["size"] for sp in spans)
        body = [sp for sp in spans if sp["size"] >= size - 1]
        font = (body[0]["font"], round(size))
        if style not in (None, font):
            continue
        # superscript markers separate one name from the next, as commas and "and" do
        text = "".join(sp["text"] if sp in body or not sp["text"].strip() else "|" for sp in ln["spans"])
        for part in re.split(r"[|,;*†‡§¶∗⋆♠♣♢♡]|\d|\band\b|&|\s{2,}", text):
            name = " ".join(part.split()).strip(" .-")
            if _PERSON.match(name) and not re.search(r"\w{3,}\. ", name) and name[0].isupper() and name.split()[-1][0].isupper() and name not in names:
                names.append(name)
                style = font
    return names[:40]


def _split_names(entries: list[str]) -> list[str]:
    """Some records keep every author in one entry ("Ann Lee, Bo Tang"); "Lee, Ann" is one person and stays."""
    out: list[str] = []
    for entry in entries:
        parts = [p.strip(" .-*†‡0123456789") for p in re.split(r",|;|&|\band\b", entry)]
        parts = [p for p in parts if p]
        out.extend(parts if len(parts) > 1 and all(_PERSON.match(p) for p in parts) else [entry])
    return list(dict.fromkeys(out))


def authors_of(paper_id: str) -> list[str]:
    """The record's authors, else the ones printed on the PDF (a locally added paper may have none recorded)."""
    paper = library.get_paper(paper_id)
    if paper and paper.authors:
        return _split_names(paper.authors)
    try:
        with highlights._lock, pymupdf.open(highlights.pdf_path(paper_id)) as doc:
            return _read_authors(doc[0])
    except (highlights.NoPdf, FileNotFoundError, KeyError, ValueError):
        return []



def analyse_page(paper_id: str, number: int) -> dict:
    path = highlights.pdf_path(paper_id)
    cache = _cache_file(path, number)
    if cache.exists():
        return json.loads(cache.read_text(encoding="utf-8"))
    paper = library.get_paper(paper_id)
    names = authors_of(paper_id) if number == 1 else []  # before the lock below: it takes it too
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
        if number == 1:
            for name in names:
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


# ---- what was already read, and its parts by name ---------------------------------------------------------


def cached_pages(paper_id: str) -> dict[int, dict]:
    """The pages already read, so the viewer (and "#name" in the chat) has them again without reading the paper."""
    path = highlights.pdf_path(paper_id)
    out = {}
    for n in range(1, len(highlights.pages(paper_id)) + 1):
        cache = _cache_file(path, n)
        if cache.exists():
            out[n] = json.loads(cache.read_text(encoding="utf-8"))
    return out


_CAPTION_NUMBER = re.compile(r"\s*(?:fig(?:ure|\.)?|table|algorithm)\s*([A-Z]?\.?\d+)", re.I)
_EQUATION_NUMBER = re.compile(r"\(([1-9]\d{0,2}(?:\.\d{1,2})?)\)")


def _equation_number(words, rect) -> str | None:
    """The "(n)" printed beside a formula: a word on the formula's own lines, in its right half or further right but
    not in the next column."""
    middle, edge = (rect[0] + rect[2]) / 2, 0.52 if rect[2] <= 0.5 else 1.0
    found = [m.group(1) for x0, y0, x1, y1, w in words
             if (m := _EQUATION_NUMBER.fullmatch(w)) and rect[1] <= (y0 + y1) / 2 <= rect[3] and x0 >= middle and x1 <= edge]
    return found[-1] if found else None


def items(paper_id: str) -> list[dict]:
    """Figures, tables, formulas and algorithms of the pages read so far, each with a name to refer to it by:
    its printed number ("figure3", "table2", "formula4"), else its page and place ("formula-p5-2")."""
    pages = cached_pages(paper_id)
    if not pages:
        return []
    path = highlights.pdf_path(paper_id)
    out, taken = [], {}
    with highlights._lock, pymupdf.open(path) as doc:
        for n, data in sorted(pages.items()):
            page = doc[n - 1]
            w, h = page.rect.width, page.rect.height
            words = [(x[0] / w, x[1] / h, x[2] / w, x[3] / h, x[4]) for x in page.get_text("words")]
            seen: dict[str, int] = {}
            for r in data["regions"]:
                kind = r["kind"]
                seen[kind] = seen.get(kind, 0) + 1
                if kind == "formula":
                    number = _equation_number(words, r["rect"])
                else:
                    m = _CAPTION_NUMBER.match(r["caption"] or "")
                    number = m.group(1).replace(".", "").lower() if m else None
                name = f"{kind}{number.replace('.', '-')}" if number else f"{kind}-p{n}-{seen[kind]}"
                if taken.get(name) == n:  # the panels of one figure share its caption
                    continue
                if name in taken:  # numbering that starts again, as in an appendix
                    name = f"{name}-p{n}"
                    if name in taken:
                        continue
                taken[name] = n
                out.append({"name": name, "kind": kind, "page": n, "caption": r["caption"], "text": r["text"], "rect": r["rect"]})
    return out


_PART_REF = re.compile(r"(?<![\w#])#((?:figure|fig|table|formula|equation|eq|algorithm)(?:-p\d+-\d+|\d+(?:-\d+)*(?:-p\d+)?))\b", re.I)
_ALIASES = {"fig": "figure", "eq": "formula", "equation": "formula"}


def refs(text: str, papers: list[str], others: list[str]) -> list[dict]:
    """The paper parts a message names with "#name". Looked for in `papers` (mentioned or open) in order, else in
    `others`, where a name can match several papers. A name nothing has been read for comes back unresolved."""
    wanted = list(dict.fromkeys(m.group(1).lower() for m in _PART_REF.finditer(text)))
    if not wanted:
        return []
    cache: dict[str, dict[str, dict]] = {}

    def of(paper_id: str) -> dict[str, dict]:
        if paper_id not in cache:
            try:
                cache[paper_id] = {i["name"]: i for i in items(paper_id)}
            except (highlights.NoPdf, FileNotFoundError, KeyError, ValueError):
                cache[paper_id] = {}
        return cache[paper_id]

    out = []
    for word in wanted:
        head = re.match(r"[a-z]+", word).group()
        name = _ALIASES.get(head, head) + word[len(head):]
        found = next(([(p, of(p)[name])] for p in papers if name in of(p)), None)
        if found is None:
            found = [(p, of(p)[name]) for p in others if name in of(p)][:3]
        for paper_id, item in found:
            out.append({"ref": f"#{word}", "paper_id": paper_id, "page": item["page"], "kind": item["kind"],
                        "caption": item["caption"], "text": item["text"][:800]})
        if not found:
            out.append({"ref": f"#{word}", "unresolved": "not among the pages read with the magic button; use read_pdf_layout"})
    return out


# ---- the paper ---------------------------------------------------------------------------------------------

_PROCEEDINGS = {"Machine Learning": "ICML", "Learning Representations": "ICLR", "Neural Information Processing Systems": "NeurIPS"}
_VENUES = r"NeurIPS|ICML|ICLR|CVPR|ICCV|ECCV|AAAI|IJCAI|NAACL|EMNLP|ACL|COLING|COLM|KDD|SIGIR|COLT|AISTATS|UAI"


def venue(paper_id: str) -> dict:
    """Where the paper appeared, and how that is known. Falls back to "arXiv preprint"; never guesses a conference."""
    paper = library.get_paper(paper_id)
    if paper and paper.venue:
        return {"name": paper.venue, "source": "the paper's record"}
    path = highlights.pdf_path(paper_id)
    with highlights._lock, pymupdf.open(path) as doc:
        first = doc[0].get_text()
    flat = " ".join(first.split())
    if m := re.search(r"Proceedings of the .{0,40}?Conference on (%s)(.{0,120})" % "|".join(_PROCEEDINGS), flat):
        year = re.search(r"\b20\d\d\b", m.group(2))
        return {"name": f"{_PROCEEDINGS[m.group(1)]} {year.group() if year else ''}".strip(), "source": "printed on the first page"}
    for rx in (r"(?:Published|Accepted) (?:as a [\w ]+? )?(?:paper )?(?:at|to|in) ((?:%s)\b[^\n.,]{0,12})" % _VENUES,
               r"(Proceedings of the [^.]{5,110}?(?:Conference|Symposium|Meeting|Workshop)[^.,(]{0,60})",
               r"\b((?:%s)\s?(?:20\d\d|’\d\d|'\d\d))\b" % _VENUES,
               r"((?:Transactions on|Journal of) [A-Z][^\n.,]{3,60})"):
        if m := re.search(rx, flat if rx.startswith("(Proceedings") else first):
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
    return {"title": paper.title if paper else paper_id, "authors": authors_of(paper_id), "venue": venue(paper_id),
            "model_ready": model_ready(), "pages": len(highlights.pages(paper_id))}


def _same(a: str, b: str) -> bool:
    return _norm(a) == _norm(b)


def author(ws: Workspace, name: str) -> dict:
    """An author's papers: in this research (with co-authors, for the graph), in other researches' library, and in
    the literature corpus. Matching is by name only, so two people with one name are not told apart."""
    mine, others = [], []
    held: set[str] = set()  # titles already listed from the library
    visible = set(ws.visible_papers())
    for pid in library.all_library_ids():
        p = library.get_paper(pid)
        names = authors_of(pid) if p else []
        if any(_same(name, a) for a in names):
            try:
                highlights.pdf_path(pid)
                has_pdf = True
            except highlights.NoPdf:
                has_pdf = False
            row = {"id": pid, "title": p.title, "year": p.year, "venue": p.venue, "has_pdf": has_pdf,
                   "abstract": (p.abstract or p.summary or "")[:900]}
            held.add(p.title.lower())
            (mine if pid in visible else others).append(row | ({"authors": names} if pid in visible else {}))
    corpus: list[dict] = []
    try:
        import polars as pl

        from .retrieval.config import processed_path

        if processed_path().exists():
            corpus = (pl.scan_parquet(processed_path()).filter(pl.col("authors").list.contains(name))
                      .select(pl.col("paper_id").alias("id"), "title", "year", "venue", pl.col("abstract").str.slice(0, 900))
                      .sort("year", descending=True).head(50).collect().to_dicts())
            corpus = [r for r in corpus if r["title"].lower() not in held]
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
            "year": paper.year, "abstract": (paper.abstract or paper.summary or "")[:900] or None,
            "methods": [f"{m.key} ({m.role})" for m in paper.methods[:15]] or None,
            "datasets": [d.key for d in paper.datasets[:10]] or None,
            "cites": [r.title + (f" [arxiv:{r.arxiv}]" if r.arxiv else "") for r in paper.references[:30]] or None,
            "n_references": len(paper.references) or None,
        }.items() if v})
    if names := authors_of(paper_id):
        out["authors"] = names[:20]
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


# ---- finding what a reply refers to ------------------------------------------------------------------------

_KIND_WORDS = {"figure": r"(?:Figure|FIGURE|Fig\.)", "table": r"(?:Table|TABLE)", "algorithm": r"(?:Algorithm|ALGORITHM)"}


def _union(rects: list) -> list[float]:
    return [min(r[0] for r in rects), min(r[1] for r in rects), max(r[2] for r in rects), max(r[3] for r in rects)]


def _caption_at(page, kind: str, ref: str):
    number = re.escape(ref)
    end = r"(?![\w.]?\d)" if kind == "algorithm" else r"\s*(?:\([a-z]\)\s*)?[.:|]"
    for block in page.get_text("blocks"):
        if re.match(rf"\s*{_KIND_WORDS[kind]}\s*{number}{end}", block[4]):
            return _frac(block[:4], page)
    return None


def _equation_at(page, ref: str):
    """Where "(ref)" stands as an equation number (alone at the right of its line, not a mention in a sentence)."""
    words = page.get_text("words")
    width = page.rect.width
    for w in words:
        if w[4] != f"({ref})" or w[0] < width * 0.3:
            continue
        band = [o for o in words if o is not w and min(o[3], w[3]) - max(o[1], w[1]) > (w[3] - w[1]) * 0.4]
        if any(-2 < w[0] - o[2] < 10 for o in band) or any(-2 < o[0] - w[2] < 30 for o in band):
            continue
        two_columns = sum(b[0] > width * 0.5 and b[2] - b[0] < width * 0.45 and len(b[4]) > 100
                          for b in page.get_text("blocks")) > 0
        left = (width * 0.52 if w[0] > width * 0.5 else width * 0.08) if two_columns else width * 0.15
        return _frac((left, w[1] - 14, w[2] + 2, w[3] + 14), page)
    return None


def locate(paper_id: str, kind: str, ref: str) -> dict:
    """{page, rects} of a figure, table, algorithm, equation, section or page by its number, or of a quoted
    passage. Rects are fractions of the page; a page reference has none."""
    ref = ref.strip()
    if kind == "quote":
        number, rects = highlights.find_quote(paper_id, ref)
        return {"page": number, "rects": rects}
    path = highlights.pdf_path(paper_id)
    found = None
    with highlights._lock, pymupdf.open(path) as doc:
        if kind == "page":
            if ref.isdigit() and 1 <= int(ref) <= doc.page_count:
                return {"page": int(ref), "rects": []}
        else:
            last = _references_from(doc)
            for number, page in enumerate(doc, 1):
                if kind in _KIND_WORDS:
                    rect = _caption_at(page, kind, ref)
                elif kind == "equation":
                    rect = _equation_at(page, ref)
                elif kind == "section" and number <= last:
                    rect = next((_frac(b[:4], page) for b in page.get_text("blocks")
                                 if len(b[4]) < 100 and re.match(rf"{re.escape(ref)}\.?\s+[A-Z]", " ".join(b[4].split()))), None)
                else:
                    rect = None
                if rect:
                    found = number, rect
                    break
    if not found:
        raise ValueError(f"{kind} {ref} was not found in this PDF")
    number, rect = found
    # widen to the figure, table or equation itself, as the layout model sees it (when the model is there)
    if kind in ("figure", "table", "algorithm", "equation") and model_ready():
        regions = analyse_page(paper_id, number)["regions"]
        if kind == "equation":
            near = [r["rect"] for r in regions if r["kind"] == "formula"
                    and min(r["rect"][3], rect[3]) > max(r["rect"][1], rect[1])
                    and min(r["rect"][2], rect[2]) > max(r["rect"][0], rect[0])]
            if near:  # the number's line, grown to the whole formula
                rect = _union([*near, [rect[2] - 0.04, rect[1] + 0.01, rect[2], rect[3] - 0.01]])
        else:
            pattern = rf"\s*{_KIND_WORDS[kind]}\s*{re.escape(ref)}(?!\d)"
            near = [r["rect"] for r in regions if r["kind"] == kind and re.match(pattern, r["caption"] or "")]
            if near:
                rect = _union([rect, *near])
    return {"page": number, "rects": [rect]}
