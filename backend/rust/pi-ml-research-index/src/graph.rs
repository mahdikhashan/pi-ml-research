//! Typed research graph with soft removal and delta computation.
//!
//! Nodes are never physically deleted: removal sets a flag so it can be undone
//! (the ledger records `node_removed` / `node_restored`). Visibility is derived:
//! - `paper`, `question`, and nodes the researcher added (`attrs.origin == "user"`, e.g. a method
//!   from a `method_added` step): visible unless removed.
//! - `method`, `dataset`, `task`: visible when not removed and linked to a visible paper.
//! - `ref` (a cited paper outside the research): visible when linked to any other visible node.
//! An edge is visible when both ends are visible.

use petgraph::stable_graph::{NodeIndex, StableDiGraph};
use petgraph::visit::EdgeRef;
use petgraph::Direction;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

/// `attrs` is free-form JSON, which the binary snapshot (bincode) can write but cannot read back, so there it
/// is stored as text. In JSON (what Python sees) it stays an object.
mod json_attrs {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};
    use serde_json::Value;

    pub fn serialize<S: Serializer>(v: &Value, s: S) -> Result<S::Ok, S::Error> {
        if s.is_human_readable() {
            v.serialize(s)
        } else {
            s.serialize_str(&v.to_string())
        }
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Value, D::Error> {
        if d.is_human_readable() {
            Value::deserialize(d)
        } else {
            serde_json::from_str(&String::deserialize(d)?).map_err(serde::de::Error::custom)
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Node {
    pub id: String,
    pub kind: String,
    pub label: String,
    #[serde(default, with = "json_attrs")]
    pub attrs: serde_json::Value,
    #[serde(default)]
    pub removed: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Edge {
    pub src: String,
    pub dst: String,
    pub kind: String,
}

#[derive(Default, Serialize, Deserialize)]
pub struct GraphStore {
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
    #[serde(skip)]
    pub g: StableDiGraph<usize, String>,
    #[serde(skip)]
    pub idx: HashMap<String, NodeIndex>,
    #[serde(skip)]
    pub edge_set: HashSet<Edge>,
}

#[derive(Default, Serialize, Debug)]
pub struct Delta {
    pub rev: u64,
    pub added_nodes: Vec<Node>,
    pub removed_nodes: Vec<String>,
    pub changed_nodes: Vec<Node>,
    pub added_edges: Vec<Edge>,
    pub removed_edges: Vec<Edge>,
}

impl Delta {
    pub fn is_empty(&self) -> bool {
        self.added_nodes.is_empty()
            && self.removed_nodes.is_empty()
            && self.changed_nodes.is_empty()
            && self.added_edges.is_empty()
            && self.removed_edges.is_empty()
    }
}

impl GraphStore {
    /// Rebuild the petgraph and lookup tables from the serialisable vectors.
    pub fn rebuild(&mut self) {
        self.g = StableDiGraph::new();
        self.idx.clear();
        self.edge_set.clear();
        for (i, n) in self.nodes.iter().enumerate() {
            let ni = self.g.add_node(i);
            self.idx.insert(n.id.clone(), ni);
        }
        let edges = std::mem::take(&mut self.edges);
        for e in edges {
            self.insert_edge(e);
        }
    }

    fn node_at(&self, ni: NodeIndex) -> &Node {
        &self.nodes[self.g[ni]]
    }

    pub fn get(&self, id: &str) -> Option<&Node> {
        self.idx.get(id).map(|ni| self.node_at(*ni))
    }

    pub fn upsert_node(&mut self, id: &str, kind: &str, label: &str, attrs: serde_json::Value) {
        if let Some(ni) = self.idx.get(id) {
            let i = self.g[*ni];
            let n = &mut self.nodes[i];
            if kind == "ref" {
                return; // a citation never relabels or demotes a node that already exists
            }
            if n.kind == "ref" {
                // The real paper (or entity) arrives: promote the placeholder.
                n.kind = kind.to_string();
                if !label.is_empty() {
                    n.label = label.to_string();
                }
                if !attrs.is_null() {
                    merge_json(&mut n.attrs, attrs);
                }
                return;
            }
            // Same kind seen again (e.g. a method used by a second paper): keep the first
            // label and description, add only attributes not yet present.
            if n.label.is_empty() || (n.kind == "paper" && kind == "paper" && !label.is_empty()) {
                n.label = label.to_string();
            }
            if !attrs.is_null() {
                merge_missing(&mut n.attrs, attrs, n.kind == "paper");
            }
            return;
        }
        let i = self.nodes.len();
        self.nodes.push(Node { id: id.into(), kind: kind.into(), label: label.into(), attrs, removed: false });
        let ni = self.g.add_node(i);
        self.idx.insert(id.into(), ni);
    }

    fn ensure_node(&mut self, id: &str) {
        if !self.idx.contains_key(id) {
            self.upsert_node(id, "ref", id, serde_json::Value::Null);
        }
    }

    pub fn insert_edge(&mut self, e: Edge) {
        if self.edge_set.contains(&e) {
            return;
        }
        self.ensure_node(&e.src);
        self.ensure_node(&e.dst);
        let (a, b) = (self.idx[&e.src], self.idx[&e.dst]);
        self.g.add_edge(a, b, e.kind.clone());
        self.edge_set.insert(e.clone());
        self.edges.push(e);
    }

    pub fn remove_edge(&mut self, e: &Edge) {
        if !self.edge_set.remove(e) {
            return;
        }
        self.edges.retain(|x| x != e);
        if let (Some(a), Some(b)) = (self.idx.get(&e.src), self.idx.get(&e.dst)) {
            let found = self.g.edges_connecting(*a, *b).find(|er| er.weight() == &e.kind).map(|er| er.id());
            if let Some(eid) = found {
                self.g.remove_edge(eid);
            }
        }
    }

    pub fn set_removed(&mut self, id: &str, removed: bool) -> bool {
        match self.idx.get(id) {
            Some(ni) => {
                let i = self.g[*ni];
                self.nodes[i].removed = removed;
                true
            }
            None => false,
        }
    }

    fn neighbors_any(&self, ni: NodeIndex) -> impl Iterator<Item = NodeIndex> + '_ {
        self.g
            .neighbors_directed(ni, Direction::Outgoing)
            .chain(self.g.neighbors_directed(ni, Direction::Incoming))
    }

    /// Compute the set of visible node ids.
    pub fn visible(&self) -> HashSet<NodeIndex> {
        let mut vis: HashSet<NodeIndex> = HashSet::new();
        // Pass 1: primary nodes.
        for ni in self.g.node_indices() {
            let n = self.node_at(ni);
            let user = n.attrs.get("origin").and_then(|v| v.as_str()) == Some("user");
            if !n.removed && (n.kind == "paper" || n.kind == "question" || user) {
                vis.insert(ni);
            }
        }
        // Pass 2: entities linked to a visible paper.
        let mut second = Vec::new();
        for ni in self.g.node_indices() {
            let n = self.node_at(ni);
            if n.removed || vis.contains(&ni) || n.kind == "ref" {
                continue;
            }
            if self.neighbors_any(ni).any(|m| vis.contains(&m) && self.node_at(m).kind == "paper") {
                second.push(ni);
            }
        }
        vis.extend(second);
        // Pass 3: refs linked to anything visible.
        let mut third = Vec::new();
        for ni in self.g.node_indices() {
            let n = self.node_at(ni);
            if n.removed || n.kind != "ref" {
                continue;
            }
            if self.neighbors_any(ni).any(|m| vis.contains(&m)) {
                third.push(ni);
            }
        }
        vis.extend(third);
        vis
    }

    pub fn visible_edges(&self, vis: &HashSet<NodeIndex>) -> HashSet<Edge> {
        self.edges
            .iter()
            .filter(|e| vis.contains(&self.idx[&e.src]) && vis.contains(&self.idx[&e.dst]))
            .cloned()
            .collect()
    }

    pub fn ids(&self, set: &HashSet<NodeIndex>) -> HashSet<String> {
        set.iter().map(|ni| self.node_at(*ni).id.clone()).collect()
    }

    /// Diff two visibility states into a delta.
    pub fn diff(
        &self,
        before_nodes: &HashSet<String>,
        before_edges: &HashSet<Edge>,
        changed: &HashSet<String>,
    ) -> Delta {
        let vis = self.visible();
        let after_nodes = self.ids(&vis);
        let after_edges = self.visible_edges(&vis);
        let mut d = Delta::default();
        let mut added: Vec<&String> = after_nodes.difference(before_nodes).collect();
        added.sort();
        d.added_nodes = added.into_iter().filter_map(|id| self.get(id).cloned()).collect();
        let mut removed: Vec<String> = before_nodes.difference(&after_nodes).cloned().collect();
        removed.sort();
        d.removed_nodes = removed;
        let mut ch: Vec<&String> = changed
            .iter()
            .filter(|id| before_nodes.contains(*id) && after_nodes.contains(*id))
            .collect();
        ch.sort();
        d.changed_nodes = ch.into_iter().filter_map(|id| self.get(id).cloned()).collect();
        let mut ae: Vec<Edge> = after_edges.difference(before_edges).cloned().collect();
        ae.sort();
        d.added_edges = ae;
        let mut re: Vec<Edge> = before_edges.difference(&after_edges).cloned().collect();
        re.sort();
        d.removed_edges = re;
        d
    }

    /// BFS from seeds over visible nodes. `direction`: "up" follows edges forward
    /// (paper -> method -> origin = ancestors), "down" backward (descendants), "both".
    pub fn subgraph(
        &self,
        seeds: &[String],
        depth: usize,
        direction: &str,
        kinds: Option<&HashSet<String>>,
    ) -> (Vec<Node>, Vec<Edge>) {
        let vis = self.visible();
        let mut seen: HashSet<NodeIndex> = HashSet::new();
        let mut q: VecDeque<(NodeIndex, usize)> = VecDeque::new();
        for s in seeds {
            if let Some(ni) = self.idx.get(s) {
                if vis.contains(ni) && seen.insert(*ni) {
                    q.push_back((*ni, 0));
                }
            }
        }
        let ok = |k: &String| kinds.map_or(true, |ks| ks.contains(k));
        while let Some((ni, d)) = q.pop_front() {
            if d >= depth {
                continue;
            }
            let mut next: Vec<NodeIndex> = Vec::new();
            if direction == "up" || direction == "both" {
                for er in self.g.edges_directed(ni, Direction::Outgoing) {
                    if ok(er.weight()) {
                        next.push(er.target());
                    }
                }
            }
            if direction == "down" || direction == "both" {
                for er in self.g.edges_directed(ni, Direction::Incoming) {
                    if ok(er.weight()) {
                        next.push(er.source());
                    }
                }
            }
            for m in next {
                if vis.contains(&m) && seen.insert(m) {
                    q.push_back((m, d + 1));
                }
            }
        }
        self.induced(&seen, kinds)
    }

    /// Induced subgraph on a node set (visible edges only).
    pub fn induced(&self, set: &HashSet<NodeIndex>, kinds: Option<&HashSet<String>>) -> (Vec<Node>, Vec<Edge>) {
        let mut nodes: Vec<Node> = set.iter().map(|ni| self.node_at(*ni).clone()).collect();
        nodes.sort_by(|a, b| a.id.cmp(&b.id));
        let mut edges: Vec<Edge> = Vec::new();
        for ni in set {
            for er in self.g.edges_directed(*ni, Direction::Outgoing) {
                if set.contains(&er.target()) && kinds.map_or(true, |ks| ks.contains(er.weight())) {
                    edges.push(Edge {
                        src: self.node_at(*ni).id.clone(),
                        dst: self.node_at(er.target()).id.clone(),
                        kind: er.weight().clone(),
                    });
                }
            }
        }
        edges.sort();
        edges.dedup();
        (nodes, edges)
    }

    /// Shortest undirected lineage path between two nodes.
    pub fn path(&self, a: &str, b: &str) -> Option<Vec<String>> {
        let (sa, sb) = (*self.idx.get(a)?, *self.idx.get(b)?);
        let vis = self.visible();
        let mut prev: HashMap<NodeIndex, NodeIndex> = HashMap::new();
        let mut q = VecDeque::from([sa]);
        let mut seen = HashSet::from([sa]);
        while let Some(n) = q.pop_front() {
            if n == sb {
                let mut out = vec![self.node_at(n).id.clone()];
                let mut cur = n;
                while let Some(p) = prev.get(&cur) {
                    out.push(self.node_at(*p).id.clone());
                    cur = *p;
                }
                out.reverse();
                return Some(out);
            }
            for m in self.neighbors_any(n) {
                if vis.contains(&m) && seen.insert(m) {
                    prev.insert(m, n);
                    q.push_back(m);
                }
            }
        }
        None
    }

    /// Row-kind x column-kind co-occurrence over visible papers.
    /// Returns (rows, cols, cells[(r, c, count)], row_totals, col_totals).
    pub fn coverage(
        &self,
        row_kind: &str,
        col_kind: &str,
        restrict: Option<&HashSet<String>>,
    ) -> serde_json::Value {
        let vis = self.visible();
        let mut pair: BTreeMap<(String, String), Vec<String>> = BTreeMap::new();
        let mut row_tot: BTreeMap<String, usize> = BTreeMap::new();
        let mut col_tot: BTreeMap<String, usize> = BTreeMap::new();
        for ni in self.g.node_indices() {
            let p = self.node_at(ni);
            if p.kind != "paper" || !vis.contains(&ni) {
                continue;
            }
            if let Some(r) = restrict {
                if !r.contains(&p.id) {
                    continue;
                }
            }
            let mut rows = Vec::new();
            let mut cols = Vec::new();
            for er in self.g.edges_directed(ni, Direction::Outgoing) {
                let t = self.node_at(er.target());
                if !vis.contains(&er.target()) {
                    continue;
                }
                if t.kind == row_kind {
                    rows.push(t.id.clone());
                }
                if t.kind == col_kind {
                    cols.push(t.id.clone());
                }
            }
            rows.sort();
            rows.dedup();
            cols.sort();
            cols.dedup();
            for r in &rows {
                *row_tot.entry(r.clone()).or_default() += 1;
            }
            for c in &cols {
                *col_tot.entry(c.clone()).or_default() += 1;
            }
            for r in &rows {
                for c in &cols {
                    pair.entry((r.clone(), c.clone())).or_default().push(p.id.clone());
                }
            }
        }
        let label = |id: &String| self.get(id).map(|n| n.label.clone()).unwrap_or_else(|| id.clone());
        let mut rows: Vec<(&String, &usize)> = row_tot.iter().collect();
        rows.sort_by(|a, b| b.1.cmp(a.1).then(a.0.cmp(b.0)));
        let mut cols: Vec<(&String, &usize)> = col_tot.iter().collect();
        cols.sort_by(|a, b| b.1.cmp(a.1).then(a.0.cmp(b.0)));
        let cells: Vec<serde_json::Value> = pair
            .iter()
            .map(|((r, c), ps)| serde_json::json!({"row": r, "col": c, "count": ps.len(), "papers": ps}))
            .collect();
        serde_json::json!({
            "rows": rows.iter().map(|(id, n)| serde_json::json!({"id": id, "label": label(id), "total": n})).collect::<Vec<_>>(),
            "cols": cols.iter().map(|(id, n)| serde_json::json!({"id": id, "label": label(id), "total": n})).collect::<Vec<_>>(),
            "cells": cells,
        })
    }

    pub fn snapshot(&self) -> (Vec<Node>, Vec<Edge>) {
        let vis = self.visible();
        self.induced(&vis, None)
    }
}

fn merge_missing(dst: &mut serde_json::Value, src: serde_json::Value, overwrite: bool) {
    match (dst, src) {
        (serde_json::Value::Object(d), serde_json::Value::Object(s)) => {
            for (k, v) in s {
                if overwrite || !d.contains_key(&k) {
                    d.insert(k, v);
                }
            }
        }
        (d, s) => {
            if d.is_null() {
                *d = s
            }
        }
    }
}

fn merge_json(dst: &mut serde_json::Value, src: serde_json::Value) {
    match (dst, src) {
        (serde_json::Value::Object(d), serde_json::Value::Object(s)) => {
            for (k, v) in s {
                d.insert(k, v);
            }
        }
        (d, s) => *d = s,
    }
}
