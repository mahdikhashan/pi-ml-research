//! Normalised f32 vectors per field with cosine top-k. Small fields are scanned exactly. From `IVF_MIN` vectors
//! on, they are grouped around trained centres (an inverted-file index) and only the nearest groups are scanned.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Below this a full scan takes a few milliseconds and is exact.
const IVF_MIN: usize = 20_000;
const TRAIN_PER_LIST: usize = 32;
const TRAIN_ROUNDS: usize = 6;

/// Eight partial sums, so the compiler can use vector instructions (float addition is not reordered on its own).
#[inline]
fn dot(a: &[f32], b: &[f32]) -> f32 {
    let mut acc = [0f32; 8];
    let (ca, cb) = (a.chunks_exact(8), b.chunks_exact(8));
    let tail: f32 = ca.remainder().iter().zip(cb.remainder()).map(|(x, y)| x * y).sum();
    for (x, y) in ca.zip(cb) {
        for i in 0..8 {
            acc[i] += x[i] * y[i];
        }
    }
    acc.iter().sum::<f32>() + tail
}

fn normalise(v: &[f32]) -> Vec<f32> {
    let norm = dot(v, v).sqrt().max(1e-12);
    v.iter().map(|x| x / norm).collect()
}

#[derive(Default, Serialize, Deserialize)]
pub struct VecField {
    pub dim: usize,
    pub ids: Vec<String>,
    pub data: Vec<f32>,
    /// Group centres, one after another; empty while the field is scanned whole.
    centres: Vec<f32>,
    /// The group of each vector.
    group: Vec<u32>,
    trained_at: usize,
    #[serde(skip)]
    pub pos: HashMap<String, usize>,
    #[serde(skip)]
    lists: Vec<Vec<u32>>,
}

impl VecField {
    pub fn rebuild(&mut self) {
        self.pos = self.ids.iter().enumerate().map(|(i, id)| (id.clone(), i)).collect();
        self.fill_lists();
    }

    fn fill_lists(&mut self) {
        let n = if self.dim == 0 { 0 } else { self.centres.len() / self.dim };
        self.lists = vec![Vec::new(); n];
        for (i, g) in self.group.iter().enumerate() {
            self.lists[*g as usize].push(i as u32);
        }
    }

    fn row(&self, i: usize) -> &[f32] {
        &self.data[i * self.dim..(i + 1) * self.dim]
    }

    fn nearest(centres: &[f32], dim: usize, v: &[f32]) -> u32 {
        let mut best = (0, f32::MIN);
        for (g, c) in centres.chunks_exact(dim).enumerate() {
            let s = dot(c, v);
            if s > best.1 {
                best = (g, s);
            }
        }
        best.0 as u32
    }

    /// Spherical k-means on an evenly spaced sample, then every vector is put in its group.
    fn train(&mut self) {
        let (n, dim) = (self.ids.len(), self.dim);
        let lists = ((n as f64).sqrt() as usize).clamp(16, 4096);
        let sample: Vec<usize> = {
            let want = n.min(lists * TRAIN_PER_LIST);
            (0..want).map(|i| i * n / want).collect()
        };
        let mut centres: Vec<f32> = (0..lists).flat_map(|g| self.row(sample[g * sample.len() / lists]).to_vec()).collect();
        for _ in 0..TRAIN_ROUNDS {
            let mut sum = vec![0f32; lists * dim];
            for &i in &sample {
                let g = Self::nearest(&centres, dim, self.row(i)) as usize;
                for (s, x) in sum[g * dim..(g + 1) * dim].iter_mut().zip(self.row(i)) {
                    *s += x;
                }
            }
            for g in 0..lists {
                let part = &sum[g * dim..(g + 1) * dim];
                if part.iter().any(|x| *x != 0.0) {
                    let c = normalise(part);
                    centres[g * dim..(g + 1) * dim].copy_from_slice(&c);
                }
            }
        }
        self.group = (0..n).map(|i| Self::nearest(&centres, dim, self.row(i))).collect();
        self.centres = centres;
        self.trained_at = n;
        self.fill_lists();
    }

    pub fn set(&mut self, id: &str, v: &[f32]) -> Result<(), String> {
        if self.dim == 0 {
            self.dim = v.len();
        }
        if v.len() != self.dim {
            return Err(format!("dimension {} != field dimension {}", v.len(), self.dim));
        }
        let nv = normalise(v);
        let i = match self.pos.get(id) {
            Some(&i) => {
                self.data[i * self.dim..(i + 1) * self.dim].copy_from_slice(&nv);
                i
            }
            None => {
                let i = self.ids.len();
                self.pos.insert(id.to_string(), i);
                self.ids.push(id.to_string());
                self.data.extend_from_slice(&nv);
                i
            }
        };
        if !self.centres.is_empty() {
            let g = Self::nearest(&self.centres, self.dim, &nv);
            if i < self.group.len() {
                let old = self.group[i] as usize;
                self.lists[old].retain(|x| *x != i as u32);
                self.group[i] = g;
            } else {
                self.group.push(g);
            }
            self.lists[g as usize].push(i as u32);
        }
        if self.ids.len() >= IVF_MIN && self.ids.len() >= 2 * self.trained_at {
            self.train();
        }
        Ok(())
    }

    pub fn remove(&mut self, id: &str) {
        let Some(i) = self.pos.remove(id) else { return };
        let last = self.ids.len() - 1;
        if !self.centres.is_empty() {
            self.lists[self.group[i] as usize].retain(|x| *x != i as u32);
            if i != last {
                for x in &mut self.lists[self.group[last] as usize] {
                    if *x == last as u32 {
                        *x = i as u32;
                    }
                }
                self.group[i] = self.group[last];
            }
            self.group.pop();
        }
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

    pub fn get(&self, id: &str) -> Option<&[f32]> {
        self.pos.get(id).map(|&i| self.row(i))
    }

    /// Top-k by cosine among the ids `allow` accepts.
    pub fn knn(&self, q: &[f32], k: usize, allow: &dyn Fn(&str) -> bool, exclude: Option<&str>) -> Vec<(String, f32)> {
        if q.len() != self.dim || self.ids.is_empty() || k == 0 {
            return vec![];
        }
        let q = normalise(q);
        let mut scored: Vec<(usize, f32)> = Vec::new();
        let mut consider = |i: usize, scored: &mut Vec<(usize, f32)>| {
            let id = self.ids[i].as_str();
            if exclude != Some(id) {
                let s = dot(self.row(i), &q);
                scored.push((i, s));
            }
        };
        let better = |a: &(usize, f32), b: &(usize, f32)| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal);
        if self.centres.is_empty() {
            for i in 0..self.ids.len() {
                consider(i, &mut scored);
            }
        } else {
            // nearest groups first; a tenth of them, and more if the filter leaves too few
            let mut order: Vec<(usize, f32)> = self.centres.chunks_exact(self.dim).enumerate().map(|(g, c)| (g, dot(c, &q))).collect();
            order.sort_by(better);
            let first = (order.len() / 10).max(8);
            for (n, (g, _)) in order.iter().enumerate() {
                if n >= first && scored.len() >= k * 4 {
                    break;
                }
                for &i in &self.lists[*g] {
                    consider(i as usize, &mut scored);
                }
            }
        }
        // the filter is asked only for the best ones, which keeps a costly filter cheap
        scored.sort_by(better);
        let pick = |scored: &[(usize, f32)]| -> Vec<(String, f32)> {
            scored.iter().filter(|(i, _)| allow(&self.ids[*i])).take(k).map(|(i, s)| (self.ids[*i].clone(), *s)).collect()
        };
        let mut out = pick(&scored);
        // a narrow filter can leave too few among the groups scanned: then look at everything
        if out.len() < k && !self.centres.is_empty() {
            let mut all: Vec<(usize, f32)> =
                (0..self.ids.len()).filter(|i| exclude != Some(self.ids[*i].as_str())).map(|i| (i, dot(self.row(i), &q))).collect();
            all.sort_by(better);
            out = pick(&all);
        }
        out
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
