//! Medoid Selection & Iterative Coherent Sub-Cluster Peeling (`averagingMedoid.ts`).

use crate::averaging::align::{aligned_pair_metrics, line_up_with_order};
use crate::averaging::types::{
    batch_dist_floor_for, batch_max_stroke_for, far_dist_for, is_tight_stroke_match,
    max_stroke_far_for, median, MAX_SUB_CLUSTERS, MEDOID_CAND_CAP, MEDOID_FULL_MAX,
    MEDOID_PEER_CAP, MEDOID_REF_SIM_WEIGHT, MEDOID_SCRIBBLE_WEIGHT, MEDOID_SIM_PEER_CAP,
    SCRIBBLE_TIE_GAP, TIGHT_DIST_TIE_GAP,
};
use crate::geometry::{grid_dot, ink_share_diff, stroke_tangent_stats, Stroke};
use std::collections::{HashMap, HashSet};

pub use super::medoid_select::{has_strong_inter_human_consistency, select_winning_bucket};

#[derive(Clone)]
pub struct ValidBucketItem {
    pub idx: usize,
    pub normalized: Vec<Stroke>,
    pub resampled: Vec<Stroke>,
    pub grid: Option<[f32; 256]>,
    pub stroke_count: usize,
    pub scribble_score: f64,
    pub max_sharp: usize,
    pub is_scribble: bool,
    pub ref_sim: Option<f64>,
    pub region: String,
    pub created_at: Option<String>,
}

#[derive(Clone)]
pub struct AlignedBucketEntry {
    pub item_idx: usize,
    pub item: ValidBucketItem,
    pub unwarped: Vec<Stroke>,
    pub drawn_order_of_canonical: Vec<usize>,
    pub canonical_to_drawn: Vec<usize>,
    pub reversed_flags: Vec<bool>,
    pub cyclic_flags: Vec<bool>,
    pub dist: f64,
    pub max_stroke_dist: f64,
    pub min_cos: f64,
    pub measured_tangent_count: usize,
    pub share_diff: f64,
    pub sim: f64,
}

#[derive(Clone)]
pub struct EvaluatedBucket {
    pub stroke_count: usize,
    pub m: usize,
    pub medoid_idx: usize,
    pub medoid: ValidBucketItem,
    pub aligned_entries: Vec<AlignedBucketEntry>,
    pub median_dist: f64,
    pub mad: f64,
    pub dist_cutoff: f64,
    pub batch_max_stroke: f64,
    pub tight_inliers: Vec<AlignedBucketEntry>,
    pub tight_size: usize,
    pub tight_median_dist: f64,
    pub tight_scribble: f64,
    pub tight_max_sharp: f64,
    pub tight_scribble_count: usize,
    pub tight_ref_sim: Option<f64>,
    pub coherent_support: usize,
}

#[inline]
pub fn bucket_coherent_support(b: &EvaluatedBucket) -> usize { b.coherent_support }

fn stride_indices(total: usize, limit: usize) -> Vec<usize> {
    if total <= limit { return (0..total).collect(); }
    (0..limit).map(|k| (k * (total - 1)) / (limit - 1)).collect()
}

pub fn find_bucket_medoid(bucket: &[ValidBucketItem]) -> usize {
    let m = bucket.len();
    if m < 2 { return 0; }
    let sc = bucket[0].stroke_count;
    let (far_gate, max_stroke_gate) = (far_dist_for(sc), max_stroke_far_for(sc));
    let sim_peers = stride_indices(m, MEDOID_SIM_PEER_CAP);
    let mut med_sims = vec![0.0f64; m];
    for i in 0..m {
        let sims: Vec<f64> = sim_peers.iter().copied().filter(|&j| i != j)
            .map(|j| grid_dot(bucket[i].grid.as_ref(), bucket[j].grid.as_ref())).collect();
        med_sims[i] = median(&sims);
    }
    let all_full = m <= MEDOID_FULL_MAX;
    let peers = if all_full { (0..m).collect() } else { stride_indices(m, MEDOID_PEER_CAP) };
    let cands = if all_full {
        peers.clone()
    } else {
        let mut idxs: Vec<usize> = (0..m).collect();
        idxs.sort_by(|&a, &b| {
            let va = med_sims[a] - 0.00015 * bucket[a].scribble_score;
            let vb = med_sims[b] - 0.00015 * bucket[b].scribble_score;
            vb.total_cmp(&va)
        });
        idxs.truncate(MEDOID_CAND_CAP);
        idxs
    };

    let mut cache: HashMap<usize, (f64, f64, f64, usize, f64, f64)> = HashMap::new();
    let (mut medoid_idx, mut best_score, mut best_sim, mut best_scribble) = (cands[0], f64::INFINITY, -1.0f64, f64::INFINITY);
    for &i in &cands {
        let (mut cost_sum, mut peer_count) = (0.0f64, 0usize);
        for &j in &peers {
            if i == j { continue; }
            let key = if i < j { i * m + j } else { j * m + i };
            let (dist, max_sd, min_cos, meas, share_diff, sim) = *cache.entry(key).or_insert_with(|| {
                let (d, ms, mc, mt, sd) = aligned_pair_metrics(&bucket[i].resampled, &bucket[j].resampled);
                (d, ms, mc, mt, sd, grid_dot(bucket[i].grid.as_ref(), bucket[j].grid.as_ref()))
            });
            cost_sum += if is_tight_stroke_match(dist, max_sd, min_cos, sim, far_gate, max_stroke_gate, meas, share_diff) {
                dist
            } else {
                far_gate * 1.35 + far_gate.min((dist - far_gate).max(0.0) * 0.25 + (max_sd - max_stroke_gate).max(0.0) * 0.15)
            };
            peer_count += 1;
        }
        let mean_cost = if peer_count > 0 { cost_sum / peer_count as f64 } else { 0.0 };
        let score = mean_cost + MEDOID_SCRIBBLE_WEIGHT * bucket[i].scribble_score - bucket[i].ref_sim.map_or(0.0, |r| MEDOID_REF_SIM_WEIGHT * r);
        let better = score < best_score - 1e-6
            || ((score - best_score).abs() <= 1e-6
                && (med_sims[i] > best_sim + 1e-6 || ((med_sims[i] - best_sim).abs() <= 1e-6 && bucket[i].scribble_score < best_scribble)));
        if better { best_score = score; best_sim = med_sims[i]; best_scribble = bucket[i].scribble_score; medoid_idx = i; }
    }
    medoid_idx
}

struct ClusterEval {
    medoid: ValidBucketItem,
    aligned_entries: Vec<AlignedBucketEntry>,
    median_dist: f64,
    mad: f64,
    dist_cutoff: f64,
    batch_max_stroke: f64,
    tight_inliers: Vec<AlignedBucketEntry>,
    tight_size: usize,
    tight_median_dist: f64,
    tight_scribble: f64,
    tight_max_sharp: f64,
    tight_scribble_count: usize,
    tight_ref_sim: Option<f64>,
}

fn evaluate_cluster_against_medoid(sc: usize, pool: &[ValidBucketItem], medoid_local: usize) -> ClusterEval {
    let (m, medoid) = (pool.len(), &pool[medoid_local]);
    let aligned_entries: Vec<AlignedBucketEntry> = pool.iter().enumerate().map(|(i, item)| {
        if i == medoid_local {
            let k = medoid.resampled.len();
            AlignedBucketEntry {
                item_idx: item.idx, item: item.clone(), unwarped: medoid.resampled.clone(),
                drawn_order_of_canonical: (0..k).collect(), canonical_to_drawn: (0..k).collect(),
                reversed_flags: vec![false; k], cyclic_flags: vec![false; k],
                dist: 0.0, max_stroke_dist: 0.0, min_cos: 1.0, measured_tangent_count: k, share_diff: 0.0, sim: 1.0,
            }
        } else {
            let mat = line_up_with_order(&item.resampled, &medoid.resampled, false, true);
            let (min_cos, meas) = stroke_tangent_stats(&mat.unwarped, &medoid.resampled);
            let share_diff = ink_share_diff(&mat.unwarped, &medoid.resampled);
            AlignedBucketEntry {
                item_idx: item.idx, item: item.clone(), unwarped: mat.unwarped,
                drawn_order_of_canonical: mat.drawn_order_of_canonical, canonical_to_drawn: mat.canonical_to_drawn,
                reversed_flags: mat.reversed_flags, cyclic_flags: mat.cyclic_flags,
                dist: mat.cost_dist, max_stroke_dist: mat.max_stroke_cost, min_cos,
                measured_tangent_count: meas, share_diff, sim: grid_dot(item.grid.as_ref(), medoid.grid.as_ref()),
            }
        }
    }).collect();

    let all_dists: Vec<f64> = aligned_entries.iter().map(|e| e.dist).collect();
    let median_dist = median(&all_dists);
    let mad = median(&all_dists.iter().map(|&d| (d - median_dist).abs()).collect::<Vec<_>>());
    let (far_gate, max_stroke_gate, batch_max_stroke) = (far_dist_for(sc), max_stroke_far_for(sc), batch_max_stroke_for(sc));
    let dist_cutoff = if m >= 4 { batch_dist_floor_for(sc).max(median_dist + 2.0 * mad.max(12.0)) } else { f64::INFINITY };
    let tight_inliers: Vec<AlignedBucketEntry> = aligned_entries.iter().filter(|e| {
        e.dist <= dist_cutoff && is_tight_stroke_match(e.dist, e.max_stroke_dist, e.min_cos, e.sim, far_gate, max_stroke_gate, e.measured_tangent_count, e.share_diff)
    }).cloned().collect();
    let peer_dists: Vec<f64> = tight_inliers.iter().filter(|e| e.item_idx != medoid.idx).map(|e| e.dist).collect();
    let ref_sims: Vec<f64> = tight_inliers.iter().filter_map(|e| e.item.ref_sim).collect();
    ClusterEval {
        medoid: medoid.clone(), aligned_entries, median_dist, mad, dist_cutoff, batch_max_stroke,
        tight_size: tight_inliers.len(),
        tight_median_dist: if !peer_dists.is_empty() { median(&peer_dists) } else { f64::INFINITY },
        tight_scribble: median(&tight_inliers.iter().map(|e| e.item.scribble_score).collect::<Vec<_>>()),
        tight_max_sharp: median(&tight_inliers.iter().map(|e| e.item.max_sharp as f64).collect::<Vec<_>>()),
        tight_scribble_count: tight_inliers.iter().filter(|e| e.item.is_scribble).count(),
        tight_ref_sim: (!ref_sims.is_empty()).then(|| median(&ref_sims)),
        tight_inliers,
    }
}

fn cmp_primary_clusters(a: &(usize, ClusterEval), b: &(usize, ClusterEval)) -> std::cmp::Ordering {
    if b.1.tight_size != a.1.tight_size { return b.1.tight_size.cmp(&a.1.tight_size); }
    if (a.1.tight_scribble - b.1.tight_scribble).abs() > SCRIBBLE_TIE_GAP { return a.1.tight_scribble.total_cmp(&b.1.tight_scribble); }
    if a.1.tight_median_dist.is_finite() && b.1.tight_median_dist.is_finite() && (a.1.tight_median_dist - b.1.tight_median_dist).abs() > TIGHT_DIST_TIE_GAP {
        return a.1.tight_median_dist.total_cmp(&b.1.tight_median_dist);
    }
    if let (Some(ra), Some(rb)) = (a.1.tight_ref_sim, b.1.tight_ref_sim) { if (ra - rb).abs() > 0.08 { return rb.total_cmp(&ra); } }
    if a.1.tight_median_dist != b.1.tight_median_dist { return a.1.tight_median_dist.total_cmp(&b.1.tight_median_dist); }
    if a.1.tight_scribble != b.1.tight_scribble { return a.1.tight_scribble.total_cmp(&b.1.tight_scribble); }
    a.0.cmp(&b.0)
}

pub fn evaluate_candidate_bucket(stroke_count: usize, items: &[ValidBucketItem]) -> EvaluatedBucket {
    let m = items.len();
    let first_medoid_idx = find_bucket_medoid(items);
    let mut peeled: Vec<(usize, ClusterEval)> = vec![(0, evaluate_cluster_against_medoid(stroke_count, items, first_medoid_idx))];
    if peeled[0].1.tight_size >= 2 {
        let mut remaining: Vec<ValidBucketItem> = items.to_vec();
        for round in 1..MAX_SUB_CLUSTERS {
            let matched: HashSet<usize> = peeled.last().unwrap().1.tight_inliers.iter().map(|e| e.item_idx).collect();
            remaining.retain(|it| !matched.contains(&it.idx) && !it.is_scribble);
            if remaining.len() < 2 { break; }
            let sub_eval = evaluate_cluster_against_medoid(stroke_count, &remaining, find_bucket_medoid(&remaining));
            if sub_eval.tight_size < 2 { break; }
            peeled.push((round, sub_eval));
        }
    }
    let peeled_support: usize = peeled.iter().map(|(_, c)| c.tight_size).sum();
    let best_pos = (0..peeled.len()).min_by(|&i, &j| cmp_primary_clusters(&peeled[i], &peeled[j])).unwrap();
    let (primary_order, primary_medoid_item_idx) = (peeled[best_pos].0, peeled[best_pos].1.medoid.idx);
    let primary_global_idx = if primary_order == 0 { first_medoid_idx } else { items.iter().position(|it| it.idx == primary_medoid_item_idx).unwrap_or(0) };
    let primary = if primary_order == 0 { peeled.swap_remove(0).1 } else { evaluate_cluster_against_medoid(stroke_count, items, primary_global_idx) };
    EvaluatedBucket {
        stroke_count, m, medoid_idx: primary_global_idx, medoid: primary.medoid, aligned_entries: primary.aligned_entries,
        median_dist: primary.median_dist, mad: primary.mad, dist_cutoff: primary.dist_cutoff, batch_max_stroke: primary.batch_max_stroke,
        tight_size: primary.tight_size, tight_median_dist: primary.tight_median_dist, tight_scribble: primary.tight_scribble,
        tight_max_sharp: primary.tight_max_sharp, tight_scribble_count: primary.tight_scribble_count, tight_ref_sim: primary.tight_ref_sim,
        coherent_support: m.min(primary.tight_size.max(peeled_support)), tight_inliers: primary.tight_inliers,
    }
}
