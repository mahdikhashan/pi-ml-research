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

    fn primary(&self, ni: NodeIndex) -> bool {
        let n = self.node_at(ni);
        let user = n.attrs.get("origin").and_then(|v| v.as_str()) == Some("user");
        !n.removed && (n.kind == "paper" || n.kind == "question" || user)
    }

    /// Visible as itself or through a paper (passes 1 and 2 of `visible`).
    fn second(&self, ni: NodeIndex) -> bool {
        if self.primary(ni) {
            return true;
        }
        let n = self.node_at(ni);
        !n.removed && n.kind != "ref" && self.neighbors_any(ni).any(|m| self.node_at(m).kind == "paper" && self.primary(m))
    }

    /// The same answer as `visible().contains(&ni)`, looking only at the node's surroundings.
    pub fn is_visible(&self, ni: NodeIndex) -> bool {
        if self.second(ni) {
            return true;
        }
        let n = self.node_at(ni);
        !n.removed && n.kind == "ref" && self.neighbors_any(ni).any(|m| self.second(m))
    }

    pub fn id_visible(&self, id: &str) -> bool {
        self.idx.get(id).is_some_and(|ni| self.is_visible(*ni))
    }

    /// Edges of one node, as stored.
    fn incident(&self, ni: NodeIndex) -> impl Iterator<Item = (Edge, NodeIndex)> + '_ {
        let out = self.g.edges_directed(ni, Direction::Outgoing).map(move |er| {
            let e = Edge { src: self.node_at(ni).id.clone(), dst: self.node_at(er.target()).id.clone(), kind: er.weight().clone() };
            (e, er.target())
        });
        let inc = self.g.edges_directed(ni, Direction::Incoming).map(move |er| {
            let e = Edge { src: self.node_at(er.source()).id.clone(), dst: self.node_at(ni).id.clone(), kind: er.weight().clone() };
            (e, er.source())
        });
        out.chain(inc)
    }

    /// Ids whose visibility an operation on `id` can change: itself, its neighbours, and the refs hanging
    /// off those (a ref shows through an entity, which shows through a paper).
    pub fn reach(&self, id: &str, into: &mut HashSet<String>) {
        into.insert(id.to_string());
        let Some(&ni) = self.idx.get(id) else { return };
        for m in self.neighbors_any(ni) {
            into.insert(self.node_at(m).id.clone());
            if self.node_at(m).kind != "ref" {
                for r in self.neighbors_any(m) {
                    if self.node_at(r).kind == "ref" {
                        into.insert(self.node_at(r).id.clone());
                    }
                }
            }
        }
    }

    /// What changed, looking only at `candidates` (everything whose visibility could have changed) and the
    /// edges the operations named. `was` holds the candidates that were visible before.
    pub fn local_diff(
        &self,
        candidates: &HashSet<String>,
        was: &HashSet<String>,
        inserted: &HashSet<Edge>,
        dropped: &[Edge],
        changed: &HashSet<String>,
    ) -> Delta {
        let now: HashSet<String> = candidates.iter().filter(|id| self.id_visible(id)).cloned().collect();
        let seen_before = |id: &str| if candidates.contains(id) { was.contains(id) } else { self.id_visible(id) };
        let seen_now = |id: &str| if candidates.contains(id) { now.contains(id) } else { self.id_visible(id) };
        let mut d = Delta::default();
        let mut added: Vec<&String> = now.difference(was).collect();
        added.sort();
        let mut removed: Vec<String> = was.difference(&now).cloned().collect();
        removed.sort();

        let mut ae: HashSet<Edge> = inserted
            .iter()
            .filter(|e| self.edge_set.contains(e) && seen_now(&e.src) && seen_now(&e.dst))
            .cloned()
            .collect();
        for id in &added {
            for (e, other) in self.incident(self.idx[*id]) {
                if seen_now(&self.node_at(other).id) {
                    ae.insert(e);
                }
            }
        }
        let mut re: HashSet<Edge> = dropped.iter().filter(|e| seen_before(&e.src) && seen_before(&e.dst)).cloned().collect();
        for id in &removed {
            for (e, other) in self.incident(self.idx[id]) {
                if !inserted.contains(&e) && seen_before(&self.node_at(other).id) {
                    re.insert(e);
                }
            }
        }
        // an edge dropped and put back in the same batch did not change
        let same: Vec<Edge> = ae.intersection(&re).cloned().collect();
        for e in same {
            ae.remove(&e);
            re.remove(&e);
        }

        d.added_nodes = added.into_iter().filter_map(|id| self.get(id).cloned()).collect();
        d.removed_nodes = removed;
        let mut ch: Vec<&String> = changed.iter().filter(|id| was.contains(*id) && now.contains(*id)).collect();
        ch.sort();
        d.changed_nodes = ch.into_iter().filter_map(|id| self.get(id).cloned()).collect();
        d.added_edges = ae.into_iter().collect();
        d.added_edges.sort();
        d.removed_edges = re.into_iter().collect();
        d.removed_edges.sort();
        d
    }

    /// The most connected methods, datasets and tasks: what a very large graph is summarised by.
    pub fn entities(&self, limit: usize) -> Vec<Node> {
        let mut found: Vec<(usize, NodeIndex)> = self
            .g
            .node_indices()
            .filter(|ni| !matches!(self.node_at(*ni).kind.as_str(), "paper" | "ref" | "question") && self.is_visible(*ni))
            .map(|ni| (self.neighbors_any(ni).count(), ni))
            .collect();
        found.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| self.node_at(a.1).id.cmp(&self.node_at(b.1).id)));
        found.into_iter().take(limit).map(|(_, ni)| self.node_at(ni).clone()).collect()
    }

    /// Clusters of papers: each paper joins its most widely used method. Returns the largest clusters as their
    /// method nodes (with the paper count in `attrs.cluster`), and how strongly their papers cite each other.
    pub fn overview(&self, limit: usize) -> (Vec<Node>, Vec<(Edge, usize)>, usize) {
        let degree: HashMap<NodeIndex, usize> = self
            .g
            .node_indices()
            .filter(|ni| self.node_at(*ni).kind == "method" && !self.node_at(*ni).removed)
            .map(|ni| (ni, self.neighbors_any(ni).count()))
            .collect();
        let mut hub: HashMap<NodeIndex, NodeIndex> = HashMap::new();
        let mut size: HashMap<NodeIndex, usize> = HashMap::new();
        let mut papers = 0;
        for p in self.g.node_indices() {
            if self.node_at(p).kind != "paper" || self.node_at(p).removed {
                continue;
            }
            papers += 1;
            let best = self
                .g
                .neighbors_directed(p, Direction::Outgoing)
                .filter_map(|m| degree.get(&m).map(|d| (*d, m)))
                .max_by(|a, b| a.0.cmp(&b.0).then_with(|| self.node_at(b.1).id.cmp(&self.node_at(a.1).id)));
            if let Some((_, m)) = best {
                hub.insert(p, m);
                *size.entry(m).or_default() += 1;
            }
        }
        let mut top: Vec<(usize, NodeIndex)> = size.into_iter().map(|(m, n)| (n, m)).collect();
        top.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| self.node_at(a.1).id.cmp(&self.node_at(b.1).id)));
        top.truncate(limit);
        let kept: HashSet<NodeIndex> = top.iter().map(|x| x.1).collect();
        let mut weight: HashMap<(NodeIndex, NodeIndex), usize> = HashMap::new();
        for (p, m) in &hub {
            for er in self.g.edges_directed(*p, Direction::Outgoing) {
                if er.weight() == "cites" {
                    if let Some(o) = hub.get(&er.target()) {
                        if o != m && kept.contains(o) && kept.contains(m) {
                            *weight.entry((*m, *o)).or_default() += 1;
                        }
                    }
                }
            }
        }
        let nodes = top
            .iter()
            .map(|(n, m)| {
                let mut node = self.node_at(*m).clone();
                if !node.attrs.is_object() {
                    node.attrs = serde_json::json!({});
                }
                node.attrs["cluster"] = serde_json::json!(n);
                node
            })
            .collect();
        let mut edges: Vec<(Edge, usize)> = weight
            .into_iter()
            .map(|((a, b), w)| (Edge { src: self.node_at(a).id.clone(), dst: self.node_at(b).id.clone(), kind: "related".into() }, w))
            .collect();
        edges.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        edges.truncate(limit * 2);
        (nodes, edges, papers)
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
        limit: usize,
    ) -> (Vec<Node>, Vec<Edge>, bool) {
        let mut full = false;
        let mut seen: HashSet<NodeIndex> = HashSet::new();
        let mut q: VecDeque<(NodeIndex, usize)> = VecDeque::new();
        for s in seeds {
            if let Some(ni) = self.idx.get(s) {
                if self.is_visible(*ni) && seen.insert(*ni) {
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
                if seen.contains(&m) || !self.is_visible(m) {
                    continue;
                }
                if seen.len() >= limit {
                    full = true; // nearest first: what is left out is the furthest from the seeds
                    continue;
                }
                seen.insert(m);
                q.push_back((m, d + 1));
            }
        }
        let (nodes, edges) = self.induced(&seen, kinds);
        (nodes, edges, full)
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
                if !seen.contains(&m) && self.is_visible(m) && seen.insert(m) {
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
