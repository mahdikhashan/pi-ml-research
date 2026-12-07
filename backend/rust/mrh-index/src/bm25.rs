//! Incremental BM25 with add and remove. Tokenisation matches the NeurIPS MCP
//! server's store: lowercase alphanumeric runs, a short stopword list, len > 1.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

const STOP: &[&str] = &[
    "a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "does", "for", "from", "how", "in", "into", "is",
    "it", "its", "of", "on", "or", "that", "the", "their", "this", "to", "under", "via", "what", "when", "which",
    "while", "with", "without", "we", "our",
];

pub fn tokenize(text: &str) -> Vec<String> {
    let stop: HashSet<&str> = STOP.iter().copied().collect();
    text.to_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|t| t.len() > 1 && !stop.contains(t))
        .map(String::from)
        .collect()
}

#[derive(Default, Serialize, Deserialize)]
pub struct Bm25 {
    docs: HashMap<String, HashMap<String, u32>>,
    lens: HashMap<String, u32>,
    postings: HashMap<String, HashSet<String>>,
    total_len: u64,
}

impl Bm25 {
    pub fn add(&mut self, id: &str, text: &str) {
        self.remove(id);
        let toks = tokenize(text);
        let mut tf: HashMap<String, u32> = HashMap::new();
        for t in &toks {
            *tf.entry(t.clone()).or_default() += 1;
        }
        for t in tf.keys() {
            self.postings.entry(t.clone()).or_default().insert(id.to_string());
        }
        self.total_len += toks.len() as u64;
        self.lens.insert(id.to_string(), toks.len() as u32);
        self.docs.insert(id.to_string(), tf);
    }

    pub fn remove(&mut self, id: &str) {
        if let Some(tf) = self.docs.remove(id) {
            for t in tf.keys() {
                if let Some(p) = self.postings.get_mut(t) {
                    p.remove(id);
                    if p.is_empty() {
                        self.postings.remove(t);
                    }
                }
            }
            self.total_len -= self.lens.remove(id).unwrap_or(0) as u64;
        }
    }

    pub fn search(&self, query: &str, k: usize, allow: Option<&HashSet<String>>) -> Vec<(String, f32)> {
        let n = self.docs.len() as f32;
        if n == 0.0 {
            return vec![];
        }
        let (k1, b) = (1.5f32, 0.75f32);
        let avg = (self.total_len as f32 / n).max(1.0);
        let mut scores: HashMap<&String, f32> = HashMap::new();
        let mut terms = tokenize(query);
        terms.sort();
        terms.dedup();
        for t in terms {
            let Some(post) = self.postings.get(&t) else { continue };
            let df = post.len() as f32;
            let idf = (1.0 + (n - df + 0.5) / (df + 0.5)).ln();
            for id in post {
                if let Some(a) = allow {
                    if !a.contains(id) {
                        continue;
                    }
                }
                let f = self.docs[id][&t] as f32;
                let len = self.lens[id] as f32;
                let s = idf * f * (k1 + 1.0) / (f + k1 * (1.0 - b + b * len / avg));
                *scores.entry(id).or_default() += s;
            }
        }
        let mut out: Vec<(String, f32)> = scores.into_iter().map(|(id, s)| (id.clone(), s)).collect();
        out.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap().then(a.0.cmp(&b.0)));
        out.truncate(k);
        out
    }
}
