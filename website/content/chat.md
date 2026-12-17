# Chat and commands

The chat is in the centre of the window. It sees what you have open (the page, your selection, the paper or PDF on screen) and can drive the workspace: select papers, open a lineage, highlight a gap, add or remove papers, and show files. Changes that matter are proposed first and happen only when you approve.

## The message box

| Type | What it does |
|---|---|
| `/` | Opens the list of commands (below). |
| `@` | Mentions a paper by a short name; the chat gets its facts. |
| `#` | Mentions a figure, table, formula or algorithm of the paper on screen, such as `#figure2` or `#formula1`. |
| paste or drop an image | Attaches it, for example a figure or a table. |
| **+** | Add papers or images. |

**Research** and **Review** (the selector under the box) change how the chat works: Research explores and looks for connections, Review is precise and checks claims.

While a reply is being written, **Enter adds your text to it** (steering). The red **Stop** button stops the reply; hold it for a second and a half to force-stop.

## Commands

A command runs a **procedure**: a step-by-step runbook where the chat plans the work, asks you to agree where it matters, and checks each result with a quote and a page.

| Command | Mode | What it does |
|---|---|---|
| `/literature-review` | Research | Agree on the papers, read each, write the related-work section. |
| `/gap-to-opportunity` | Research | Check that empty gap cells are really empty and turn them into opportunities. |
| `/disagreement-check` | Research | Read both sides of contested points. |
| `/method-comparison` | Research | Compare methods on shared datasets, every number with a quote and page. |
| `/review` | Review | Plan the checks for a paper, verify each with a quote, write the review. |
| `/novelty-check` | Review | Closest prior work for each claimed contribution. |
| `/baseline-audit` | Review | Baselines and datasets that similar papers use. |
| `/citation-accuracy` | Review | Do the cited works say what the paper says they do? |
| `/reproduce` | | Set up the reproduction of a paper's results: targets, a baseline with one run command, code and a report. |
| `/implement` | | Write a formula or method as Python and NumPy on a new branch. |
| `/analyse` | | Recompute questions, answers, maps and opportunities. |
| `/gap-analyse` | | Show the gap matrix and check the gaps that matter. |
| `/github-sync` | | Preview, then push this research to a private GitHub repository. |

Steps that need you, such as agreeing a plan, appear as a card under the reply with buttons. When a procedure wants a stronger model to judge code, it asks you first.

## Replies

- **Maths** renders with KaTeX.
- **References** such as "Figure 1", "Table 2", "Eq. 13", "§2.1" and "page 3", and quoted passages, are links. A click opens the paper at that place and makes it blink.
- **Paper names** in a reply are buttons. A paper in your research opens its drawer; any other offers **Add to research**, **Find related papers** and **Open on arXiv**.
- **Tables** get a bar on hover to open, save or download them. See [Files, PDFs and tables](../files/).
- **Thinking** and tool calls appear as collapsible rows in the order they happened.

## Side chat

Select text in a message and choose **Ask in side chat**. It opens a separate conversation about that text, so the main chat stays on topic.

## Models

The chat model is a setting; see [Models and providers](../models/). With **Auto**, the app picks a model for each message and shows which one and why under the reply.
