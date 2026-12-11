# Prompts

Prompts are Markdown fragments in `backend/python/pi_ml_research/prompts/`, composed per agent:

```
system.md                       what the harness is for (shared base)
<agent>/NN-name.md              the agent's own doctrine, sorted by filename
shared/NN-name.md               voice, accuracy contract, ids and citations, formatting
```

`compose(agent)` = base → agent fragments → shared fragments, each trimmed, joined with `\n\n---\n\n`. Filenames must match `^\d+-[\w.-]+\.md$`.

Agents: `extractor`, `auditor`, `namer`, `synthesizer`, `verifier`, `strategist`, `chat`, plus the chat's two mode directories `chat-review` and `chat-research`.

**Chat modes.** `compose("chat", mode)` = base → `chat/` (shared by both modes) → `chat-<mode>/` → shared. `chat-review/` is the guided review (probe, evidence, plan, teach, ground, hand-off; ideas from [learnharness](https://learnharness.ai), text written here); `chat-research/` holds the gap-finding doctrine and what building on the research means. The mode comes from `chat_mode` in the UI context; the default is `research`.

**Overrides**: Settings (⚙︎) → Agent → System prompts edits a copy under `<data>/prompts/<same path>`. An override applies only while its switch is on (`settings.json → prompts[path]`), so you can keep an edit and flip back to compare. Composition is read fresh for every call.

**Writing fragments**: put doctrine for one agent in its directory; use `shared/` only for rules every agent must follow. Keep tool names and field names identical to the schemas (`pi_ml_research/schema.py`) and MCP tools (`pi_ml_research/mcp_server.py`). Structure follows learnharness's approach (base purpose, then doctrine, then shared appendix); the text is this project's own.
