//! Flat, normalised f32 vector store per field with brute-force cosine top-k.
//! At research scale (≤ ~50k vectors of 384 dims) a flat scan is a few ms and exact.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Default, Serialize, Deserialize)]
pub struct VecField {
    pub dim: usize,
    pub ids: Vec<String>,
    pub data: Vec<f32>,
    #[serde(skip)]
    pub pos: HashMap<String, usize>,
}

impl VecField {
    pub fn rebuild(&mut self) {
        self.pos = self.ids.iter().enumerate().map(|(i, id)| (id.clone(), i)).collect();
    }

    pub fn set(&mut self, id: &str, v: &[f32]) -> Result<(), String> {
        if self.dim == 0 {
            self.dim = v.len();
        }
        if v.len() != self.dim {
            return Err(format!("dimension {} != field dimension {}", v.len(), self.dim));
        }
        let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-12);
        let nv: Vec<f32> = v.iter().map(|x| x / norm).collect();
        match self.pos.get(id) {
            Some(&i) => self.data[i * self.dim..(i + 1) * self.dim].copy_from_slice(&nv),
            None => {
                self.pos.insert(id.to_string(), self.ids.len());
                self.ids.push(id.to_string());
                self.data.extend_from_slice(&nv);
            }
        }
        Ok(())
    }

    pub fn remove(&mut self, id: &str) {
        if let Some(i) = self.pos.remove(id) {
            let last = self.ids.len() - 1;
            if i != last {
                let (d, dim) = (&mut self.data, self.dim);
                for k in 0..dim {
                    d[i * dim + k] = d[last * dim + k];
                }
                self.ids.swap(i, last);
                self.pos.insert(self.ids[i].clone(), i);
            }
            self.ids.pop();
            self.data.truncate(last * self.dim);
        }
    }

    pub fn get(&self, id: &str) -> Option<&[f32]> {
        self.pos.get(id).map(|&i| &self.data[i * self.dim..(i + 1) * self.dim])
    }

    pub fn knn(&self, q: &[f32], k: usize, allow: Option<&HashSet<String>>, exclude: Option<&str>) -> Vec<(String, f32)> {
        if q.len() != self.dim || self.ids.is_empty() {
            return vec![];
        }
        let norm = q.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-12);
        let mut scored: Vec<(usize, f32)> = Vec::with_capacity(self.ids.len());
        for (i, id) in self.ids.iter().enumerate() {
            if exclude == Some(id.as_str()) {
                continue;
            }
            if let Some(a) = allow {
                if !a.contains(id) {
                    continue;
                }
            }
            let row = &self.data[i * self.dim..(i + 1) * self.dim];
            let s: f32 = row.iter().zip(q).map(|(a, b)| a * b).sum::<f32>() / norm;
            scored.push((i, s));
        }
        let k = k.min(scored.len());
        if k == 0 {
            return vec![];
        }
        scored.select_nth_unstable_by(k - 1, |a, b| b.1.partial_cmp(&a.1).unwrap());
        scored.truncate(k);
        scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap());
        scored.into_iter().map(|(i, s)| (self.ids[i].clone(), s)).collect()
    }
}

#[derive(Default, Serialize, Deserialize)]
pub struct VecStore {
    pub fields: HashMap<String, VecField>,
}

impl VecStore {
    pub fn rebuild(&mut self) {
        for f in self.fields.values_mut() {
            f.rebuild();
        }
    }
}
