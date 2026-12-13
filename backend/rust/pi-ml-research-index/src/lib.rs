//! `pi_ml_research_index`: the incremental index behind live updates in the research harness.
//!
//! One `Index` per open research. Python feeds it ledger operations through
//! `apply()`, which returns a JSON delta (added/removed/changed nodes and edges)
//! that the backend broadcasts to the UI. JSON strings are the boundary so the
//! binding stays thin and the same contract can serve other languages later.

mod bm25;
mod graph;
mod vectors;

use graph::{Delta, Edge, GraphStore};
use pyo3::exceptions::{PyIOError, PyValueError};
use pyo3::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Op {
    UpsertNode {
        id: String,
        kind: String,
        #[serde(default)]
        label: String,
        #[serde(default)]
        attrs: serde_json::Value,
    },
    AddEdge { src: String, dst: String, kind: String },
    RemoveEdge { src: String, dst: String, kind: String },
    RemoveNode { id: String },
    RestoreNode { id: String },
    SetText { id: String, text: String },
    RemoveText { id: String },
}

/// Starts every snapshot file: a file written in another layout is refused, not misread.
const MAGIC: &[u8] = b"PMRIDX3\n";

#[derive(Default, Serialize, Deserialize)]
struct State {
    rev: u64,
    graph: GraphStore,
    vectors: vectors::VecStore,
    bm25: bm25::Bm25,
}

#[pyclass(module = "pi_ml_research_index")]
struct Index {
    s: State,
}

fn to_py_err(e: impl std::fmt::Display) -> PyErr {
    PyValueError::new_err(e.to_string())
}

impl Index {
    /// May this id be returned? (`None`-like when nothing is filtered.)
    fn allows(&self, id: &str, only_visible: bool, kind: Option<&str>) -> bool {
        let g = &self.s.graph;
        if let Some(k) = kind {
            if g.get(id).map(|n| n.kind.as_str()) != Some(k) {
                return false;
            }
        }
        !only_visible || g.id_visible(id)
    }
}

#[pymethods]
impl Index {
    #[new]
    fn new() -> Self {
        Index { s: State::default() }
    }

    /// Load a snapshot written by `save`.
    #[staticmethod]
    fn load(path: &str) -> PyResult<Self> {
        let bytes = std::fs::read(path).map_err(|e| PyIOError::new_err(e.to_string()))?;
        let body = bytes.strip_prefix(MAGIC).ok_or_else(|| PyValueError::new_err("snapshot from another version of the index"))?;
        let mut s: State = bincode::deserialize(body).map_err(to_py_err)?;
        s.graph.rebuild();
        s.vectors.rebuild();
        Ok(Index { s })
    }

    fn save(&self, path: &str) -> PyResult<()> {
        let mut bytes = MAGIC.to_vec();
        bincode::serialize_into(&mut bytes, &self.s).map_err(to_py_err)?;
        let tmp = format!("{path}.tmp");
        std::fs::write(&tmp, bytes).map_err(|e| PyIOError::new_err(e.to_string()))?;
        std::fs::rename(&tmp, path).map_err(|e| PyIOError::new_err(e.to_string()))
    }

    #[getter]
    fn rev(&self) -> u64 {
        self.s.rev
    }

    /// Set the revision, e.g. so a rebuilt index (checkout) continues after the one it replaces.
    #[setter]
    fn set_rev(&mut self, rev: u64) {
        self.s.rev = rev;
    }

    /// Apply a JSON list of operations; returns the visibility delta as JSON.
    fn apply(&mut self, ops_json: &str) -> PyResult<String> {
        let ops: Vec<Op> = serde_json::from_str(ops_json).map_err(to_py_err)?;
        let mut candidates: HashSet<String> = HashSet::new();
        let mut changed: HashSet<String> = HashSet::new();
        let mut inserted: HashSet<Edge> = HashSet::new();
        let mut dropped: Vec<Edge> = Vec::new();
        // first, everything whose visibility these operations could change, and what of it shows now
        {
            let g = &self.s.graph;
            for op in &ops {
                match op {
                    Op::UpsertNode { id, kind, .. } => {
                        // a hidden node can start to show (or a cited paper arrive): its surroundings with it
                        match g.get(id) {
                            Some(n) if (n.kind == "ref" && kind != "ref") || !g.id_visible(id) => g.reach(id, &mut candidates),
                            _ => {
                                candidates.insert(id.clone());
                            }
                        }
                    }
                    Op::AddEdge { src, dst, kind } => {
                        let e = Edge { src: src.clone(), dst: dst.clone(), kind: kind.clone() };
                        if !g.edge_set.contains(&e) {
                            for end in [src, dst] {
                                if g.id_visible(end) {
                                    candidates.insert(end.clone());
                                } else {
                                    g.reach(end, &mut candidates);
                                }
                            }
                        }
                    }
                    Op::RemoveEdge { src, dst, .. } => {
                        g.reach(src, &mut candidates);
                        g.reach(dst, &mut candidates);
                    }
                    Op::RemoveNode { id } | Op::RestoreNode { id } => g.reach(id, &mut candidates),
                    Op::SetText { .. } | Op::RemoveText { .. } => {}
                }
            }
        }
        let was: HashSet<String> = candidates.iter().filter(|id| self.s.graph.id_visible(id)).cloned().collect();
        let g = &mut self.s.graph;
        for op in ops {
            match op {
                Op::UpsertNode { id, kind, label, attrs } => {
                    g.upsert_node(&id, &kind, &label, attrs);
                    changed.insert(id);
                }
                Op::AddEdge { src, dst, kind } => {
                    let e = Edge { src, dst, kind };
                    if !g.edge_set.contains(&e) {
                        inserted.insert(e.clone());
                        g.insert_edge(e);
                    }
                }
                Op::RemoveEdge { src, dst, kind } => {
                    let e = Edge { src, dst, kind };
                    if g.edge_set.contains(&e) {
                        dropped.push(e.clone());
                        g.remove_edge(&e);
                    }
                }
                Op::RemoveNode { id } => {
                    g.set_removed(&id, true);
                }
                Op::RestoreNode { id } => {
                    g.set_removed(&id, false);
                    changed.insert(id);
                }
                Op::SetText { id, text } => self.s.bm25.add(&id, &text),
                Op::RemoveText { id } => self.s.bm25.remove(&id),
            }
        }
        let mut d: Delta = g.local_diff(&candidates, &was, &inserted, &dropped, &changed);
        if !d.is_empty() {
            self.s.rev += 1;
        }
        d.rev = self.s.rev;
        serde_json::to_string(&d).map_err(to_py_err)
    }

    fn set_vector(&mut self, field: &str, id: &str, vec: Vec<f32>) -> PyResult<()> {
        self.s.vectors.fields.entry(field.to_string()).or_default().set(id, &vec).map_err(to_py_err)
    }

    fn remove_vector(&mut self, field: &str, id: &str) {
        if let Some(f) = self.s.vectors.fields.get_mut(field) {
            f.remove(id);
        }
    }

    fn get_vector(&self, field: &str, id: &str) -> Option<Vec<f32>> {
        self.s.vectors.fields.get(field)?.get(id).map(|v| v.to_vec())
    }

    /// Cosine top-k for a query vector.
    #[pyo3(signature = (field, vec, k=10, only_visible=true, kind=None, exclude=None))]
    fn knn(
        &self,
        field: &str,
        vec: Vec<f32>,
        k: usize,
        only_visible: bool,
        kind: Option<&str>,
        exclude: Option<&str>,
    ) -> Vec<(String, f32)> {
        let Some(f) = self.s.vectors.fields.get(field) else { return vec![] };
        f.knn(&vec, k, &|id| self.allows(id, only_visible, kind), exclude)
    }

    /// Cosine top-k neighbours of an indexed item.
    #[pyo3(signature = (field, id, k=10, only_visible=true, kind=None))]
    fn knn_id(&self, field: &str, id: &str, k: usize, only_visible: bool, kind: Option<&str>) -> Vec<(String, f32)> {
        let Some(f) = self.s.vectors.fields.get(field) else { return vec![] };
        let Some(q) = f.get(id).map(|v| v.to_vec()) else { return vec![] };
        f.knn(&q, k, &|i| self.allows(i, only_visible, kind), Some(id))
    }

    /// BM25 keyword search.
    #[pyo3(signature = (query, k=20, only_visible=true, kind=None))]
    fn search(&self, query: &str, k: usize, only_visible: bool, kind: Option<&str>) -> Vec<(String, f32)> {
        self.s.bm25.search(query, k, &|id| self.allows(id, only_visible, kind))
    }

    /// BFS subgraph from seeds. direction: up (ancestors) | down (descendants) | both.
    #[pyo3(signature = (seeds, depth=2, direction="both", kinds=None, limit=1500))]
    fn subgraph(&self, seeds: Vec<String>, depth: usize, direction: &str, kinds: Option<Vec<String>>, limit: usize) -> PyResult<String> {
        let ks: Option<HashSet<String>> = kinds.map(|v| v.into_iter().collect());
        let (nodes, edges, truncated) = self.s.graph.subgraph(&seeds, depth, direction, ks.as_ref(), limit);
        serde_json::to_string(&serde_json::json!({"rev": self.s.rev, "nodes": nodes, "edges": edges, "truncated": truncated})).map_err(to_py_err)
    }

    /// Shortest lineage path between two nodes (ids), or None.
    fn path(&self, a: &str, b: &str) -> Option<Vec<String>> {
        self.s.graph.path(a, b)
    }

    /// Co-occurrence matrix (e.g. method x dataset) over visible papers, as JSON.
    #[pyo3(signature = (row_kind="method", col_kind="dataset", papers=None))]
    fn coverage(&self, row_kind: &str, col_kind: &str, papers: Option<Vec<String>>) -> PyResult<String> {
        let r: Option<HashSet<String>> = papers.map(|v| v.into_iter().collect());
        serde_json::to_string(&self.s.graph.coverage(row_kind, col_kind, r.as_ref())).map_err(to_py_err)
    }

    /// Every visible node and edge, as JSON.
    fn snapshot(&self) -> PyResult<String> {
        let (nodes, edges) = self.s.graph.snapshot();
        serde_json::to_string(&serde_json::json!({"rev": self.s.rev, "nodes": nodes, "edges": edges})).map_err(to_py_err)
    }

    /// The most connected entities, for a graph too large to send.
    fn entities(&self, limit: usize) -> PyResult<String> {
        serde_json::to_string(&self.s.graph.entities(limit)).map_err(to_py_err)
    }

    /// Clusters of papers by method, with the citations between them.
    fn overview(&self, limit: usize) -> PyResult<String> {
        let (nodes, edges, papers) = self.s.graph.overview(limit);
        let edges: Vec<serde_json::Value> =
            edges.into_iter().map(|(e, w)| serde_json::json!({"src": e.src, "dst": e.dst, "kind": e.kind, "weight": w})).collect();
        serde_json::to_string(&serde_json::json!({"rev": self.s.rev, "nodes": nodes, "edges": edges, "papers": papers})).map_err(to_py_err)
    }

    /// (nodes, edges) held, visible or not.
    fn size(&self) -> (usize, usize) {
        (self.s.graph.nodes.len(), self.s.graph.edges.len())
    }

    fn get_node(&self, id: &str) -> PyResult<Option<String>> {
        match self.s.graph.get(id) {
            Some(n) => Ok(Some(serde_json::to_string(n).map_err(to_py_err)?)),
            None => Ok(None),
        }
    }

    /// Ids of nodes, optionally filtered by kind and visibility.
    #[pyo3(signature = (kind=None, only_visible=true))]
    fn node_ids(&self, kind: Option<&str>, only_visible: bool) -> Vec<String> {
        let mut v: Vec<String> = self.s.graph.idx.keys().filter(|id| self.allows(id, only_visible, kind)).cloned().collect();
        v.sort();
        v
    }

    fn is_visible(&self, id: &str) -> bool {
        match self.s.graph.idx.get(id) {
            Some(ni) => self.s.graph.is_visible(*ni),
            None => false,
        }
    }

    fn stats(&self) -> PyResult<String> {
        let g = &self.s.graph;
        let vis = g.visible();
        let mut by_kind = std::collections::BTreeMap::<String, usize>::new();
        for ni in &vis {
            *by_kind.entry(g.nodes[g.g[*ni]].kind.clone()).or_default() += 1;
        }
        let vf: std::collections::BTreeMap<&String, usize> =
            self.s.vectors.fields.iter().map(|(k, f)| (k, f.ids.len())).collect();
        serde_json::to_string(&serde_json::json!({
            "rev": self.s.rev, "nodes": g.nodes.len(), "edges": g.edges.len(),
            "visible": by_kind, "vectors": vf
        }))
        .map_err(to_py_err)
    }
}

#[pymodule]
fn pi_ml_research_index(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_class::<Index>()?;
    m.add("__version__", env!("CARGO_PKG_VERSION"))?;
    Ok(())
}
