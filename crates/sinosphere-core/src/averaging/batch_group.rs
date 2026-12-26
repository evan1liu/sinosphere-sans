//! V9 Canonical Group Builder with Periodic Seam Reconciliation & Uniform Arc-Length Resampling.

use crate::averaging::dtw::warp;
use crate::averaging::groups::simplify_sum_to_strokes;
use crate::averaging::medoid::{bucket_coherent_support, AlignedBucketEntry, EvaluatedBucket};
use crate::averaging::models::{OrderVariantRecord, StrokeGroup};
use crate::averaging::order::{default_regions, order_key_from_array, parse_order_key};
use crate::averaging::types::{
    huber_weight, is_valid_order_region, BATCH_OUTLIER_DIST_FLOOR, BATCH_OUTLIER_MAX_STROKE,
    MAX_GROUP_WEIGHT, MIN_SHAPE_SIM_BATCH, MIN_SHAPE_SIM_LIVE, MIN_STROKE_TANGENT_COS,
    OUTLIER_SKIP_FAR, OUTLIER_SKIP_MAX_STROKE_FAR, SMALL_RECOVERY_HIGH_COS,
    SMALL_RECOVERY_MAX_SCRIBBLE, SMALL_RECOVERY_MAX_SHARE_DIFF, SMALL_RECOVERY_MIN_COS,
    SMALL_RECOVERY_SIM,
};
use crate::binary::{js_round, round3, round4, tenth};
use crate::geometry::{resample, Point, Stroke, POINTS};
use std::collections::HashSet;

pub(crate) struct CanonicalInlier {
    pub entry: AlignedBucketEntry,
    pub aligned: Vec<Stroke>,
    pub weight: f64,
}

pub(crate) struct BuiltCanonicalGroup {
    pub group: StrokeGroup,
    pub raw_sum: Vec<Stroke>,
    pub raw_n: f64,
    pub is_cyclic_canonical: Vec<bool>,
    pub canonical_inliers: Vec<CanonicalInlier>,
    pub canonical_perm: Vec<usize>,
    pub inv_perm: Vec<usize>,
    pub mean_strokes: Vec<Stroke>,
}

fn reconcile_periodic_seam(line: &[Point]) -> Stroke {
    let n = line.len();
    if n < 3 { return line.to_vec(); }
    let (dx, dy, inv) = (line[0][0] - line[n - 1][0], line[0][1] - line[n - 1][1], 1.0 / (n - 1) as f64);
    let mut out: Stroke = (0..n).map(|i| {
        let f = (i as f64) * inv - 0.5;
        [line[i][0] + dx * f, line[i][1] + dy * f]
    }).collect();
    out[n - 1] = out[0];
    out
}

pub(crate) fn build_canonical_group_from_bucket(bucket: &EvaluatedBucket) -> BuiltCanonicalGroup {
    let (m, sc, medoid) = (bucket.m, bucket.stroke_count, &bucket.medoid);
    let mut selected = bucket.tight_inliers.clone();
    if selected.len() == 1 && m >= 2 {
        if m >= 4 {
            let kept: Vec<AlignedBucketEntry> = bucket.aligned_entries.iter().filter(|e| {
                e.sim >= MIN_SHAPE_SIM_BATCH && e.dist <= bucket.dist_cutoff
                    && e.max_stroke_dist <= bucket.batch_max_stroke && e.min_cos >= MIN_STROKE_TANGENT_COS
            }).cloned().collect();
            if kept.len() >= 2 { selected = kept; }
        } else if medoid.scribble_score <= SMALL_RECOVERY_MAX_SCRIBBLE && medoid.max_sharp <= 1 {
            let kept: Vec<AlignedBucketEntry> = bucket.aligned_entries.iter().filter(|e| {
                if e.item_idx == medoid.idx { return true; }
                if e.dist > BATCH_OUTLIER_DIST_FLOOR || e.max_stroke_dist > BATCH_OUTLIER_MAX_STROKE
                    || e.item.scribble_score > SMALL_RECOVERY_MAX_SCRIBBLE || e.item.max_sharp > 1
                {
                    return false;
                }
                let dense = e.sim >= SMALL_RECOVERY_SIM && e.min_cos >= SMALL_RECOVERY_MIN_COS;
                let structural = e.sim >= MIN_SHAPE_SIM_LIVE && e.measured_tangent_count >= 1
                    && e.min_cos >= SMALL_RECOVERY_HIGH_COS && e.share_diff <= SMALL_RECOVERY_MAX_SHARE_DIFF;
                dense || structural
            }).cloned().collect();
            if kept.len() >= 2 { selected = kept; }
        }
    }

    let raw_weights: Vec<f64> = selected.iter().map(|e| if selected.len() <= 2 { 1.0 } else { huber_weight(e.dist) }).collect();
    let total_raw_w = { let s: f64 = raw_weights.iter().sum(); if s == 0.0 { 1.0 } else { s } };
    let cyclic_old: Vec<bool> = (0..sc).map(|s| {
        let cyc_w: f64 = selected.iter().enumerate().filter(|(_, e)| e.cyclic_flags[s]).map(|(i, _)| raw_weights[i]).sum();
        cyc_w >= total_raw_w * 0.15
    }).collect();

    let warp_targets: Vec<Stroke> = medoid.resampled.iter().enumerate().map(|(s, line)| {
        if !cyclic_old[s] { return line.clone(); }
        let mut periodic = resample(&reconcile_periodic_seam(line), POINTS);
        periodic[POINTS - 1] = periodic[0];
        periodic
    }).collect();

    let inliers: Vec<CanonicalInlier> = selected.into_iter().enumerate().map(|(i, e)| {
        let aligned = if e.item_idx == medoid.idx {
            warp_targets.clone()
        } else {
            e.unwarped.iter().enumerate().map(|(s, line)| warp(line, &warp_targets[s])).collect()
        };
        CanonicalInlier { entry: e, aligned, weight: raw_weights[i] }
    }).collect();

    // Insertion-ordered order tally (matches JS Map insertion order on ties)
    let mut order_tallies: Vec<(String, usize)> = Vec::new();
    for e in &inliers {
        let k = order_key_from_array(&e.entry.drawn_order_of_canonical);
        if let Some((_, cnt)) = order_tallies.iter_mut().find(|(tk, _)| tk == &k) { *cnt += 1; } else { order_tallies.push((k, 1)); }
    }
    order_tallies.sort_by(|a, b| b.1.cmp(&a.1));
    let canonical_perm = parse_order_key(&order_tallies[0].0);
    let mut inv_perm = vec![0usize; sc];
    for (new_idx, &old_idx) in canonical_perm.iter().enumerate() { inv_perm[old_idx] = new_idx; }

    let mut canonical_inliers: Vec<CanonicalInlier> = inliers.into_iter().map(|ci| {
        let aligned = canonical_perm.iter().map(|&o| ci.aligned[o].clone()).collect();
        let mut entry = ci.entry;
        entry.canonical_to_drawn = canonical_perm.iter().map(|&o| entry.canonical_to_drawn[o]).collect();
        entry.reversed_flags = canonical_perm.iter().map(|&o| entry.reversed_flags[o]).collect();
        entry.cyclic_flags = canonical_perm.iter().map(|&o| entry.cyclic_flags[o]).collect();
        entry.drawn_order_of_canonical = entry.drawn_order_of_canonical.iter().map(|&o| inv_perm[o]).collect();
        CanonicalInlier { entry, aligned, weight: ci.weight }
    }).collect();

    let mut is_cyclic_canonical = vec![false; sc];
    for (s, is_cyc_slot) in is_cyclic_canonical.iter_mut().enumerate() {
        let (mut fwd_w, mut rev_w, mut cyc_w) = (0.0, 0.0, 0.0);
        for e in &canonical_inliers {
            if e.entry.reversed_flags[s] { rev_w += e.weight; } else { fwd_w += e.weight; }
            if e.entry.cyclic_flags[s] { cyc_w += e.weight; }
        }
        if rev_w > fwd_w { for e in &mut canonical_inliers { e.aligned[s].reverse(); } }
        let total_w = if fwd_w + rev_w == 0.0 { 1.0 } else { fwd_w + rev_w };
        if cyc_w >= total_w * 0.15 {
            *is_cyc_slot = true;
            for e in &mut canonical_inliers { e.aligned[s] = reconcile_periodic_seam(&e.aligned[s]); }
            let ring_len = POINTS - 1;
            let ref_loop: Vec<Point> = (0..ring_len).map(|p| {
                let (mut sx, mut sy) = (0.0, 0.0);
                for e in &canonical_inliers { sx += e.aligned[s][p][0] * e.weight; sy += e.aligned[s][p][1] * e.weight; }
                [sx / total_w, sy / total_w]
            }).collect();
            let (mut sum_cos, mut sum_sin) = (0.0, 0.0);
            for e in &canonical_inliers {
                let raw_start = e.entry.item.resampled[e.entry.canonical_to_drawn[s]][0];
                let (mut best_p, mut best_d2) = (0usize, f64::INFINITY);
                for (p, rp) in ref_loop.iter().enumerate() {
                    let (dx, dy) = (rp[0] - raw_start[0], rp[1] - raw_start[1]);
                    let d2 = dx * dx + dy * dy;
                    if d2 < best_d2 { best_d2 = d2; best_p = p; }
                }
                let angle = (2.0 * std::f64::consts::PI * best_p as f64) / ring_len as f64;
                sum_cos += e.weight * angle.cos();
                sum_sin += e.weight * angle.sin();
            }
            if sum_cos.hypot(sum_sin) > total_w * 0.1 {
                let frac = (sum_sin.atan2(sum_cos) / (2.0 * std::f64::consts::PI) + 1.0) % 1.0;
                let shift = (js_round(frac * ring_len as f64) as usize) % ring_len;
                if shift > 0 {
                    for e in &mut canonical_inliers {
                        let ring = &e.aligned[s][..ring_len];
                        let mut rot = Vec::with_capacity(POINTS);
                        rot.extend_from_slice(&ring[shift..]);
                        rot.extend_from_slice(&ring[..shift]);
                        rot.push(rot[0]);
                        e.aligned[s] = rot;
                    }
                }
            }
        }
    }

    let mut final_sum: Vec<Stroke> = vec![vec![[0.0, 0.0]; POINTS]; sc];
    let mut final_n = 0.0;
    for entry in &canonical_inliers {
        let w = entry.weight;
        for (sum_line, aligned_line) in final_sum.iter_mut().zip(entry.aligned.iter()) {
            for (sum_pt, aligned_pt) in sum_line.iter_mut().zip(aligned_line.iter()) {
                sum_pt[0] += aligned_pt[0] * w;
                sum_pt[1] += aligned_pt[1] * w;
            }
        }
        final_n = round4(final_n + w);
    }

    if final_n > 0.0 {
        for s in 0..sc {
            if !is_cyclic_canonical[s] { continue; }
            let mean_line: Stroke = final_sum[s].iter().map(|&[x, y]| [x / final_n, y / final_n]).collect();
            let mut uniform = resample(&mean_line, POINTS);
            uniform[POINTS - 1] = uniform[0];
            for p in 0..POINTS { final_sum[s][p] = [uniform[p][0] * final_n, uniform[p][1] * final_n]; }
        }
    }

    let mut stored_n = final_n;
    let mut stored_sum: Vec<Stroke> = final_sum.iter().map(|l| l.iter().map(|&[x, y]| [tenth(x), tenth(y)]).collect()).collect();
    if stored_n > MAX_GROUP_WEIGHT {
        let scale = MAX_GROUP_WEIGHT / stored_n;
        for l in &mut stored_sum { for p in l { p[0] = tenth(p[0] * scale); p[1] = tenth(p[1] * scale); } }
        stored_n = MAX_GROUP_WEIGHT;
    }

    let mean_strokes = simplify_sum_to_strokes(&stored_sum, stored_n);
    let group = StrokeGroup {
        n: stored_n,
        count: Some(canonical_inliers.len().max(bucket_coherent_support(bucket)) as f64),
        sum: stored_sum,
    };
    BuiltCanonicalGroup {
        group, raw_sum: final_sum, raw_n: final_n, is_cyclic_canonical,
        canonical_inliers, canonical_perm, inv_perm, mean_strokes,
    }
}

pub(crate) fn collect_alt_order_variants(
    bucket: &EvaluatedBucket,
    built: &BuiltCanonicalGroup,
    fallback_now: &str,
) -> Vec<(String, OrderVariantRecord)> {
    let inlier_ids: HashSet<usize> = built.canonical_inliers.iter().map(|e| e.entry.item_idx).collect();
    let mut tallies: Vec<(String, OrderVariantRecord)> = Vec::new();
    for e in &bucket.aligned_entries {
        let ok = inlier_ids.contains(&e.item_idx)
            || (!e.item.is_scribble && e.sim >= MIN_SHAPE_SIM_LIVE && e.dist <= OUTLIER_SKIP_FAR && e.max_stroke_dist <= OUTLIER_SKIP_MAX_STROKE_FAR);
        if !ok { continue; }
        let mapped: Vec<usize> = e.drawn_order_of_canonical.iter().map(|&o| built.inv_perm[o]).collect();
        let key = order_key_from_array(&mapped);
        let ts = e.item.created_at.as_deref().unwrap_or(fallback_now);
        let reg_key = if is_valid_order_region(&e.item.region) { e.item.region.as_str() } else { "other" };
        if let Some((_, rec)) = tallies.iter_mut().find(|(k, _)| k == &key) {
            rec.count += 1;
            rec.weight = round3(rec.weight + 1.0);
            *rec.regions.entry(reg_key.to_string()).or_insert(0) += 1;
            if rec.first_seen_at.as_deref().is_none_or(|cur| ts < cur) { rec.first_seen_at = Some(ts.to_string()); }
            if rec.last_seen_at.as_deref().is_none_or(|cur| ts > cur) { rec.last_seen_at = Some(ts.to_string()); }
        } else {
            let mut regions = default_regions();
            *regions.entry(reg_key.to_string()).or_insert(0) += 1;
            tallies.push((key, OrderVariantRecord {
                count: 1, weight: 1.0, regions,
                first_seen_at: Some(ts.to_string()), last_seen_at: Some(ts.to_string()),
                key: None, stroke_count: None,
            }));
        }
    }
    tallies.sort_by(|a, b| b.1.count.cmp(&a.1.count).then_with(|| b.1.weight.total_cmp(&a.1.weight)));
    tallies
}
