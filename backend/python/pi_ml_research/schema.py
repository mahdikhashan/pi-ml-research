"""Data contracts. Pydantic models are the single source of truth.

Field names follow the NeurIPS 2026 dataset (jalammar.github.io/neurips_2026, as packaged in
mahdikhashan/neurips-2026-mcp-server) and extend it with methods, datasets, lineage and evidence.
`pi-ml-research export-schema` writes JSON Schema to /schema, from which the UI's TS types are generated.
Every record carries `schema_version` and an open `extensions` object, so new fields are additive.
"""
from __future__ import annotations

import copy
from typing import Any, Literal

from pydantic import BaseModel, Field

SCHEMA_VERSION = "0.1"

PaperType = Literal[
    "new_method",
    "dataset",
    "benchmark",
    "evaluation",
    "analysis",
    "survey",
    "theory",
    "system",
    "application",
    "position",
]
MethodRole = Literal["introduced", "used", "extended", "baseline", "compared"]
DatasetRole = Literal["introduced", "train", "eval", "benchmark"]

# Paper -> entity edge kind for each role.
METHOD_ROLE_EDGE = {
    "introduced": "introduces",
    "used": "uses",
    "extended": "extends",
    "baseline": "compares",
    "compared": "compares",
}
DATASET_ROLE_EDGE = {"introduced": "introduces", "train": "evaluates_on", "eval": "evaluates_on", "benchmark": "evaluates_on"}


class Evidence(BaseModel):
    section: str | None = None
    quote: str = Field(description="A short span copied from the paper (<= 30 words).")


class SourceRef(BaseModel):
    """Where a method or dataset comes from."""

    ref: str | None = Field(None, description="Reference label from the provided list, e.g. 'R12'.")
    citation: str | None = Field(None, description="The citation as written in the paper, e.g. 'Vaswani et al., 2017'.")
    title: str | None = None
    year: int | None = None
    ref_id: str | None = Field(None, description="Resolved id: arxiv:<id> or s2:<paperId>. Set by the pipeline.")
    resolved: bool = False


class Method(BaseModel):
    key: str = Field(description="Lowercase hyphenated canonical name, e.g. 'multi-head-attention'.")
    name: str
    aliases: list[str] = Field(default_factory=list)
    role: MethodRole
    description: str = ""
    formalization: str | None = Field(None, description="Optional LaTeX or pseudo-code of the core idea.")
    source: SourceRef | None = None
    evidence: list[Evidence] = Field(default_factory=list)
    extensions: dict[str, Any] = Field(default_factory=dict)


class Dataset(BaseModel):
    key: str
    name: str
    role: DatasetRole
    description: str = ""
    source: SourceRef | None = None
    evidence: list[Evidence] = Field(default_factory=list)
    extensions: dict[str, Any] = Field(default_factory=dict)


class MetricRow(BaseModel):
    method_key: str
    dataset_key: str
    metric: str
    value: str
    is_sota_claim: bool = False


class Note(BaseModel):
    text: str
    evidence: list[Evidence] = Field(default_factory=list)


class Reference(BaseModel):
    ref: str  # R1..Rn
    title: str
    year: int | None = None
    authors: list[str] = Field(default_factory=list)
    arxiv: str | None = None
    s2: str | None = None

    @property
    def ref_id(self) -> str | None:
        if self.arxiv:
            return f"arxiv:{self.arxiv}"
        if self.s2:
            return f"s2:{self.s2}"
        return None


class Provenance(BaseModel):
    backend: str = ""
    model: str = ""
    pipeline_version: str = "0.1"
    extracted_at: str = ""
    input_sha256: str | None = None
    cost_usd: float | None = None


class Paper(BaseModel):
    schema_version: str = SCHEMA_VERSION
    id: str
    title: str
    authors: list[str] = Field(default_factory=list)
    year: int | None = None
    venue: str | None = None
    abstract: str | None = None
    urls: dict[str, str] = Field(default_factory=dict)
    origin: Literal["extracted", "corpus"] = "extracted"
    corpus: str | None = None

    # NeurIPS 2026 per-paper fields
    paper_type: str = "new_method"
    secondary_types: list[str] = Field(default_factory=list)
    research_area: list[str] = Field(default_factory=list)
    tasks: list[str] = Field(default_factory=list)
    keywords: list[str] = Field(default_factory=list)
    summary: str | None = None
    explain_to_a_5_year_old: str | None = None
    explain_to_a_technical_audience: str | None = None
    problem_statement: str | None = None
    methodology: str | None = None
    results: str | None = None
    contributions: str | None = None
    limitations_assumptions: str | None = None
    practical_relevance: str | None = None
    category: str | None = None
    category_id: int | None = None
    group: str | None = None
    group_id: int | None = None
    question_ids: list[str] = Field(default_factory=list)
    map_x: float | None = None
    map_y: float | None = None
    maps: dict[str, list[float]] = Field(default_factory=dict)

    # Extensions for gap finding and lineage
    methods: list[Method] = Field(default_factory=list)
    datasets: list[Dataset] = Field(default_factory=list)
    metrics: list[MetricRow] = Field(default_factory=list)
    limitations: list[Note] = Field(default_factory=list)
    future_work: list[Note] = Field(default_factory=list)
    assumptions: list[Note] = Field(default_factory=list)
    references: list[Reference] = Field(default_factory=list)
    provenance: Provenance = Field(default_factory=Provenance)
    extensions: dict[str, Any] = Field(default_factory=dict)


class Extraction(BaseModel):
    """What the extractor agent returns for one paper (validated against this schema by the pi service and again in Python)."""

    paper_type: PaperType
    secondary_types: list[PaperType] = Field(default_factory=list)
    research_area: list[str] = Field(description="1-3 broad areas, e.g. 'nlp', 'computer-vision', 'time-series'.")
    tasks: list[str] = Field(description="ML tasks addressed, lowercase hyphenated, e.g. 'machine-translation'.")
    keywords: list[str]
    summary: str
    explain_to_a_5_year_old: str
    explain_to_a_technical_audience: str
    problem_statement: str
    methodology: str
    results: str
    contributions: str
    limitations_assumptions: str | None = None
    practical_relevance: str | None = None
    methods: list[Method]
    datasets: list[Dataset]
    metrics: list[MetricRow] = Field(default_factory=list)
    limitations: list[Note] = Field(default_factory=list)
    future_work: list[Note] = Field(default_factory=list)
    assumptions: list[Note] = Field(default_factory=list)


# --- research questions and checked answers (NeurIPS shape) -------------------------------


class Question(BaseModel):
    schema_version: str = SCHEMA_VERSION
    id: str
    question: str
    label: str
    category: str | None = None
    category_id: int | None = None
    group: str | None = None
    group_id: int | None = None
    n_papers: int = 0
    rank: int = 0
    answered: bool = False
    status: str | None = None
    bottom_line: str | None = None
    approaches: list[str] = Field(default_factory=list)
    paper_ids: list[str] = Field(default_factory=list)
    map_x: float | None = None
    map_y: float | None = None
    # "user": asked by the researcher (a question_asked step); never touched by analysis clustering.
    origin: Literal["analysis", "corpus", "user"] = "analysis"
    extensions: dict[str, Any] = Field(default_factory=dict)


class Support(BaseModel):
    paper: str
    evidence: str


class Qualify(BaseModel):
    paper: str
    note: str
    flag: Literal["partial", "disputed"] = "partial"


class Convergence(BaseModel):
    claim: str
    supports: list[Support]
    qualifies: list[Qualify] = Field(default_factory=list)
    n_supporting: int = 0


class Side(BaseModel):
    position: str
    papers: list[str]


class Contested(BaseModel):
    topic: str
    kind: str = "conflict"
    side_a: Side
    side_b: Side
    why_they_differ: str


class Isolated(BaseModel):
    claim: str
    papers: list[Support]


class OffTopic(BaseModel):
    paper: str
    reason: str


class AnswerBody(BaseModel):
    bottom_line: str
    convergence: list[Convergence] = Field(default_factory=list)
    contested: list[Contested] = Field(default_factory=list)
    isolated: list[Isolated] = Field(default_factory=list)
    gaps: list[str] = Field(default_factory=list)
    off_topic: list[OffTopic] = Field(default_factory=list)
    verification: dict[str, Any] = Field(default_factory=dict)


class Answer(BaseModel):
    question_id: str
    status: str = "unverified"
    answer: AnswerBody


class VerdictItem(BaseModel):
    loc: str = Field(description="Location, e.g. 'conv.0.s.1' (convergence 0, support 1) or 'gap.2'.")
    paper: str | None = None
    statement: str
    verdict: Literal["supported", "partial", "disputed", "rejected"]
    reason: str


class Verification(BaseModel):
    items: list[VerdictItem]
    bottom_line_ok: bool
    status: Literal["verified", "partially_verified", "no_consensus"]


# --- opportunities ------------------------------------------------------------------------


class Opportunity(BaseModel):
    schema_version: str = SCHEMA_VERSION
    id: str = ""
    title: str
    kind: Literal["combine", "transfer", "fix_limitation", "new_benchmark", "formalize", "resolve_conflict"]
    rationale: str
    from_: dict[str, Any] = Field(default_factory=dict, alias="from")
    supporting_evidence: list[Support] = Field(default_factory=list)
    related_methods: list[str] = Field(default_factory=list)
    related_datasets: list[str] = Field(default_factory=list)
    novelty_check: str | None = None
    created_at: str = ""
    extensions: dict[str, Any] = Field(default_factory=dict)

    model_config = {"populate_by_name": True}


class OpportunityList(BaseModel):
    opportunities: list[Opportunity]


class Research(BaseModel):
    schema_version: str = SCHEMA_VERSION
    slug: str
    name: str
    origin: Literal["whole_graph", "data", "empty"]
    data_source: str | None = None
    created_at: str
    description: str = ""
    # Set when the research was forked from another one: {research, step, name}.
    forked_from: dict[str, Any] | None = None
    extensions: dict[str, Any] = Field(default_factory=dict)


# --- trajectory (research history as a commit DAG) -----------------------------------------


class StepRefs(BaseModel):
    papers: list[str] = Field(default_factory=list)
    methods: list[str] = Field(default_factory=list)
    questions: list[str] = Field(default_factory=list)
    opportunities: list[str] = Field(default_factory=list)


class AnnotationStats(BaseModel):
    likes: int = 0
    comments: int = 0


class Step(BaseModel):
    """One ledger event seen as a commit. Events written before trajectories existed get a
    deterministic id and a linear parent on `main` when they are read."""

    id: str
    parents: list[str] = Field(default_factory=list)
    branch: str = "main"
    kind: str = Field(description="The event type: research_created, paper_added, node_removed, node_restored, "
                      "entity_linked, analysis_completed, opportunity_saved, corpus_loaded, question_asked, "
                      "method_added, dataset_added, eval_added, branch_created, merge, fork, note, code_written, code_removed.")
    title: str = ""
    author: str = "you"
    at: str = ""
    payload: dict[str, Any] = Field(default_factory=dict, description="The original event fields.")
    refs: StepRefs = Field(default_factory=StepRefs)
    stats: AnnotationStats = Field(default_factory=AnnotationStats)
    status: Literal["verified", "disputed"] | None = None
    extensions: dict[str, Any] = Field(default_factory=dict)


class Branch(BaseModel):
    name: str
    kind: Literal["main", "question", "method", "dataset", "eval", "branch"] = "branch"
    title: str = ""
    head: str | None = None
    base: str | None = None
    created_at: str = ""
    ahead: int = 0
    behind: int = 0
    merged_into: str | None = None
    archived: bool = False  # soft-deleted: hidden from the branch list, restorable; its steps stay in the history
    stats: AnnotationStats = Field(default_factory=AnnotationStats)
    extensions: dict[str, Any] = Field(default_factory=dict)


class AnnotationTarget(BaseModel):
    type: Literal["branch", "step", "question", "opportunity"]
    id: str


class Annotation(BaseModel):
    """A comment or a like on a branch, step, question or opportunity. Does not change research state."""

    id: str
    target: AnnotationTarget
    kind: Literal["comment", "like"]
    text: str | None = None
    author: str = "you"
    at: str = ""
    extensions: dict[str, Any] = Field(default_factory=dict)


# --- JSON Schema helpers ---------------------------------------------------------------------


def inline_schema(model: type[BaseModel]) -> dict:
    """JSON Schema with $refs inlined and titles dropped: compact and portable for LLM tools."""
    schema = model.model_json_schema(by_alias=True)
    defs = schema.pop("$defs", {})

    def walk(node: Any) -> Any:
        if isinstance(node, dict):
            if "$ref" in node:
                name = node["$ref"].split("/")[-1]
                return walk(copy.deepcopy(defs[name]))
            return {k: walk(v) for k, v in node.items() if k != "title"}
        if isinstance(node, list):
            return [walk(x) for x in node]
        return node

    return walk(schema)


EXPORTED = {
    "paper": Paper,
    "question": Question,
    "answer": Answer,
    "opportunity": Opportunity,
    "research": Research,
    "extraction": Extraction,
    "step": Step,
    "branch": Branch,
    "annotation": Annotation,
}
