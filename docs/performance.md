# Performance: metrics, plan, results

Everything was measured on generated data in a scratch folder, with no model called: chat replies were replayed by
a test server. The scripts named below (`perf/`) are not in the repository yet. Issue #145 tracks this work.

## 1. Metrics and targets

Targets follow the usual interaction limits: 100 ms feels instant, 1 s keeps the flow, 16.7 ms is one frame.

### UI
| Id | Metric | Target |
|---|---|---|
| U1 | Cold start: launch to first paint | < 1 s |
| U2 | Cold start: launch to usable (top bar and chat drawn) | < 3 s |
| U3 | Open a research (switch or reload) to papers ready, by size | < 1 s |
| U4 | Open a chat: render its history, by number of messages | < 500 ms |
| U5 | DOM nodes and JS heap after loading a long chat | < 15 000 nodes, < 300 MB |
| U6 | Streaming a reply: frames per second, by reply length | ≥ 50 |
| U7 | Streaming a reply: share of time blocked by long tasks (> 50 ms) | < 10 % |
| U8 | Typing while a reply streams: key press to paint (p95) | < 100 ms |
| U9 | Open a side-panel page (Papers, Graph, Gaps, Questions), by size | < 500 ms |
| U10 | Scrolling the paper list and the chat: frames per second | ≥ 55 |
| U11 | Open a PDF: first page visible | < 1 s |
| U12 | PDF scroll and zoom: frames per second | ≥ 50 |

### Backend
| Id | Metric | Target |
|---|---|---|
| B1 | Cold start: process to first `/api/health` | < 2 s |
| B2 | Read routes, latency p95, by number of papers | < 100 ms |
| B3 | Payload of the routes loaded when a research opens | < 1 MB each |
| B4 | Throughput and p95 with 16 requests at once | p95 < 500 ms |
| B5 | Adding one paper (merge stage), by number of papers | < 100 ms, flat |
| B6 | PDF page render, first and repeat (p95) | < 300 ms / < 30 ms |
| B7 | PDF words, context, locate, author search (p95) | < 500 ms |
| B8 | Layout analysis: model load, then per page | < 5 s, < 1.5 s |
| B9 | Resident memory after the run | < 1 GB |

## 2. Plan

**Data sizes.** S = 50, M = 500, L = 2000 papers (abstract, 3 methods, 2 datasets, 12 references each). Chats of
20, 100 and 400 messages (Markdown with lists, code, maths and paper ids). A 30-page PDF with sections, figures,
tables and numbered equations. Streamed replies of 2 000, 10 000 and 30 000 characters.

**UI.** `perf/ui.mjs` builds the app, starts it with its own profile against the test server, and drives it over
the DevTools protocol. Timings come from the page (`performance.now`, paint entries, the Long Tasks API,
`requestAnimationFrame` intervals). Streams are replayed at 25 updates per second, each about 40 characters, which
is what a fast model sends. Background throttling is switched off so a covered window measures the same.

**Backend.** `perf/backend.py` starts the server and calls each route 20 times after one warm-up call, then repeats
the slow ones under `cProfile` to name the cause. Ingest cost is measured while the data is generated.

**Reading the results.** Numbers are from a development build of the renderer unless said otherwise, on one
machine, one run each scenario; treat differences under 20 % as noise. Compare runs on the same machine only.

**Not covered.** Model and network time (ingest extraction, chat answers), Windows and Linux, and energy use.

## 3. Results (Apple M1, 8 GB, macOS 15.6, December 2026)

Development build, one run each. S/M/L = 50 / 500 / 2000 papers with chats of 20 / 100 / 400 messages.

### UI
| Id | S | M | L | Target | |
|---|---|---|---|---|---|
| U1 first paint, three launches | 4.2 s, 2.5 s, 0.9 s | | | < 1 s | miss |
| U2 usable, three launches | **437 s** (first, L), 3.3 s, 1.2 s | | | < 3 s | miss |
| U3/U4 open research with its chat | 0.25 s | 0.89 s | 4.0 s | < 0.5 s chat | miss at L |
| U5 DOM nodes | 1 933 | 11 273 | 44 423 | < 15 000 | miss at L |
| U9 Papers / Questions / Categories | 0.1–0.2 s | 0.2–0.5 s | 1.0–1.2 s | < 0.5 s | miss at L |
| U9 Gaps | 0.3 s | 0.45 s | 2.3 s | < 0.5 s | miss at L |
| U9 Graph | 5.1 s | **103 s** | **window crashed** | < 0.5 s | miss |
| U10 scroll chat and list | 60 fps | – | 60 fps | ≥ 55 | met |
| U11 PDF first page | 0.66 s | | | < 1 s | met |
| U12 PDF scroll / zoom | 60 / **5 fps** | | | ≥ 50 | zoom misses |

Streaming a reply (25 updates a second):

| Chat, reply | fps | blocked | key to paint p95 | shown after (expected) |
|---|---|---|---|---|
| S, 2k | 45 | 0 % | 81 ms | 2.3 s (2) |
| S, 10k | 39 | 4 % | 445 ms | 10.5 s (10) |
| S, 30k | 13 | 36 % | **12 s** | 46 s (30) |
| M, 2k | 8 | 45 % | – | 7 s (2) |
| M, 10k | 8 | 29 % | **23 s** | 35 s (10) |
| L, 2k | 18 | **97 %** | – | 49 s (2) |

### Backend
| Metric | S | M | L | Target | |
|---|---|---|---|---|---|
| B1 process start | 0.4–1.6 s | | | < 2 s | met |
| **First request for a research** | 0.27 s | **25 s** | **439 s** | | miss |
| B2 `papers` p95 | 6 ms | 64 ms | 512 ms | < 100 ms | miss at L |
| B2 `graph` p95 | 3 ms | 21 ms | 205 ms | < 100 ms | miss at L |
| B2 other read routes p95 | ≤ 2 ms | ≤ 11 ms | ≤ 89 ms | | met |
| B3 `papers` / `graph` size | 46 / 92 KB | 468 / 828 KB | 1.9 / 3.3 MB | < 1 MB | miss at L |
| B4 16 at once, p95 (req/s) | 61 ms (57) | 1.1 s (23) | 5.2 s (6) | < 500 ms | miss |
| B5 adding one paper | 6 ms | 62 ms | 266 ms (2000 papers: 5 min) | flat | miss |
| B6 page render first / repeat | 36–122 / 11 ms | | | | met |
| B7 words / locate p95 | 28 / 465 ms | | | < 500 ms | met |
| B7 context first, author search p50 | 3.2 s, 1.06 s | | | < 500 ms | miss |
| B8 layout model load / per page p95 | 1.9 s / 1.6 s | | | 5 / 1.5 s | about met |
| B9 memory | the reading after the run (78 MB) is not reliable under memory pressure | | | | not measured |

### The index alone at 200 000 papers (`perf/scale.py`)
| Papers | build | memory | similar papers | text search | neighbourhood | whole graph | save | file |
|---|---|---|---|---|---|---|---|---|
| 2 000 | 0.1 s | 80 MB | 1 ms | 0.4 ms | 0.6 ms (28 KB) | 35 ms (1.8 MB) | 27 ms | 10 MB |
| 20 000 | 1.2 s | 382 MB | 16 ms | 7 ms | 3 ms (40 KB) | 0.4 s (18 MB) | 0.27 s | 105 MB |
| 200 000 | 198 s | ≥ 1.2 GB | 481 ms | 113 ms | 39 ms (43 KB) | **9.5 s (190 MB)** | **5.2 s** | **1.06 GB** |

## 4. Causes

Shown by measurement:
1. **The saved index never loads.** `Index.load` fails (`Bincode does not support … deserialize_any`: node
   attributes are `serde_json::Value`), `_open_index` swallows the error, and every start rebuilds.
2. **The rebuild is quadratic.** `_paper_ops` reads every other paper from disk to find who cites this one. At 500
   papers, 29.5 of 31 s is that reading. Caching the records alone: 31 s → 0.7 s, and 439 s → 10.6 s at L.
3. **No record cache.** `GET papers` at L reads and validates 2000 files on every request.
4. **Every message is re-parsed on every streamed chunk.** With only the message text memoised (tried, then
   removed): M 2k went from 8 to 40 fps and 45 % to 0 % blocked; S 10k from 39 to 60 fps.
5. **The growing reply is also re-parsed whole**, so cost rises with its length: S 30k is still 25 fps and 5.7 s
   key delay after 4.

Read from the code, not yet confirmed by an experiment:
6. `save_state` writes the whole state and index after every added paper.
7. Graph: `dagre.layout` runs on the UI thread and React Flow creates a DOM node for every paper.
8. No list virtualisation (chat, paper list); components subscribe to the whole store.
9. One Python process: request throughput does not rise with concurrency.
10. The app shows the boot screen until the first research has loaded completely.
11. PDF zoom redraws every page and word box per wheel step; author search reads every library record.

## 5. What to change

In order of value for effort. **1 and 2 are done** (section 6); the rest are open.

| # | Change | Kind | Expected effect |
|---|---|---|---|
| 1 | Keep a reverse-citation map; cache paper records (invalidate on write) | cache | minutes → seconds or less; faster `papers` |
| 2 | Save the index in a format that loads (MessagePack, or bincode without `Value`); report a failed load | fix | no rebuild at start |
| 3 | Memoise messages, parse a streaming reply block by block, select from the store instead of taking all of it | rewrite (small) | streaming at frame rate |
| 4 | Show the window first; open the research in the background | flow | usable in about 1 s |
| 5 | Save state and index debounced, not per paper | flow | ingest cost flat |
| 6 | Graph: return the neighbourhood or clusters, never everything; WebGL drawing, layout in a worker | other tool, flow | no crash |
| 7 | Virtualise the chat and paper list; page `papers` | tool, flow | bounded DOM and payload |

### For 200 000 papers
Fixes 1–3 are not enough: the whole graph is 190 MB and takes 9.5 s, and saving rewrites 1 GB.
- **Records and graph in SQLite** (already used for jobs): indexed reads, incremental writes, paging, FTS5 search.
- **Vectors in an approximate-neighbour index** (usearch or hnswlib, or sqlite-vec) instead of scanning all of them.
- **The API never returns the whole graph.** A neighbourhood is 43 KB in 39 ms at 200 000, so build the screens on that
  plus precomputed clusters for the overview.
- **Keep Python and Rust.** Nothing measured calls for a new backend language; the costs come from the algorithms,
  storage and payloads. Revisit a separate server process only if several users need one graph.

## 6. After fixes 1 and 2 (same machine and data)

| | M before | M after | L before | L after |
|---|---|---|---|---|
| First open, index rebuilt | 25 s | 0.4 s | 439 s | 1.0 s |
| Open after a restart (saved index loads) | 25 s | 0.03 s | 439 s | 0.16 s |
| `papers`, repeat | 52 ms | 28 ms | 282 ms | 109 ms |
| Adding one paper | 62 ms | 191 ms (first after start) | 266 ms | 118 ms |

Checked: the graph (nodes and edges) equals the one the old code builds at S and M; a saved index loads with the same
graph, similar papers and text search; a changed record or a damaged file leads to a rebuild; citations are linked in
both directions for newly added papers. Adding a paper still writes the whole state and index (cause 6).

In the app (start-up and opening only; streaming, pages and PDF were not repeated):

| | S | M | L |
|---|---|---|---|
| Start to usable, first launch (L opens first) | | | 437 s → 8.2 s |
| Start to usable, later launches | | | 1.2–3.3 s → 1.6–1.8 s |
| Open research with its chat | 0.25 s | 0.65 s | 4.3 s (unchanged: chat drawing) |

## 7. Storage, search and graph for large researches

The paper JSON files stay the source of truth. New: `library/catalog.sqlite` (citations, FTS5 full-text search),
a per-research change journal, an approximate vector index, bounded graph responses and a cluster overview.

| | Before | After |
|---|---|---|
| Index at 200 000: build | 198 s | 19 s |
| Index at 200 000: similar papers | 481 ms | 62 ms |
| Index at 200 000: neighbourhood | 39 ms | 7 ms |
| Index at 200 000: add one paper (index only) | not measured (compared the whole graph) | 2 ms |
| Index at 200 000: whole graph / cluster overview | 9.5 s, 190 MB | 0.47 s, 14 KB |
| Saving after one paper | whole index (1 GB at 200 000) | a few journal rows; the snapshot every ~nodes/20 rows |
| 2000 papers: add one paper | 266 ms | 18 ms |
| Graph page at 500 / 2000 papers | 103 s / crash | 0.7 s / 1.3 s |
| Full-text search, 200 000 records (catalog) | – | 15 ms rare word, 1.7 s when nearly all match |

Checked: 18 000 random operation batches give the same deltas, visibility and neighbourhoods as the old index; at 50
and 500 papers the graph, neighbourhood and search results are unchanged; after a restart, snapshot plus journal equal
the state before it; approximate search found 100 % of the exact top 10 on 60 000 clustered vectors (real embeddings
were not tested).

Still open for 200 000 papers: a research was not opened end to end at that size; `state.json`, the ledger and the
view files are still handled whole; the graph is served from the in-memory index (SQLite holds the catalog and the
journal); the paper list loads 5 000 rows; chat rendering is unchanged.

## 8. Responsiveness: typing, tabs, views, map (issues #150, #151)

Same machine. S/M/L/XL = 50 / 500 / 2 000 / 20 000 papers; chats of 20 / 100 / 400 / 400 messages. Key press and
click times run from the input to the next painted frame. Map: 40 wheel steps and a drag, sent as real input.

| | S before → after | M | L | XL (20 000) after |
|---|---|---|---|---|
| Key press to screen, p50 | 31 → 7 ms | 132 → 12 ms | 776 → 12 ms | 11 ms |
| Side-panel tab click, median | 57 → 10 ms | 171 → 18 ms | 842 → 21 ms | 35 ms |
| Timeline ↔ Conversation | 91 → 17 ms | 397 → 32 ms | 3 309 → 43 ms | 33 ms |
| Map zoom and pan: longest freeze | 0 → 0 | 197 ms → 0 | 901 ms → 0 | 1 922 ms (on main) → 0 |
| Open a research with its chat | 0.25 → 0.32 s | 0.67 → 0.35 s | 3.6 → 0.56 s | 7.0 → 1.27 s |

Causes and changes:
1. **Twelve components subscribed to the whole store**, so every update anywhere (each key press, each streamed
   chunk, a tab click) re-rendered all of them, the chat with every message included. Each now selects only the
   fields it reads (`useShallow`); the context label, which depends on much of the store, is its own small component.
2. **Each key press was a store update.** The composer keeps what is typed and saves it to the store after a pause,
   on send, and when it goes away.
3. **Every message re-rendered and re-parsed its Markdown** on any change. Messages are memoised and read only their
   own place in the thread; Markdown is parsed again only when its text changes.
4. **Switching Timeline ↔ Conversation rebuilt the conversation.** Both stay mounted; the hidden one keeps its scroll.
5. **The whole conversation was drawn at once.** The chat draws the newest 40 messages (at most 120 items) and adds
   earlier ones as you scroll up; off-screen messages skip layout (`content-visibility`).
6. **The map reported its visible area on every frame**, so the paper list refiltered and redrew each frame. The map
   is now a single 2D canvas (`lib/mapCanvas.ts`, design after learnharness's knowledge graph, our own code): dots
   and citation lines are built once per data change, groups glow from a small blurred bitmap, names fade in with
   zoom without overlapping, the camera never touches React state, and the area is reported once the map is still.

Open: `deck.gl` is no longer used but still a dependency; a chat whose messages are all older than its timeline
steps shows steps first (seen only in generated data).
