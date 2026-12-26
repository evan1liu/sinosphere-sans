//! Adjacent 2-way & 3-way split-stroke chaining for cross-stroke alignment.

use super::cursive::{box_hit, dist2, eval_polyline, unit_tangents, CrossStrokeMatch, PreparedCand, PreparedCrossTarget, PreparedCrossTargets};
use crate::averaging::types::{
    huber_weight, CROSS_CAND_MAX_PTS, CROSS_CAND_MIN_PTS, CROSS_JOIN_MAX_GAP,
    CROSS_JOIN_MAX_GAP_SUM, CROSS_MAX_PAIR_EVALS, CROSS_MAX_TRIPLE_EVALS, CROSS_SPLIT_MAX_CANDS,
};
use crate::binary::js_round;
use crate::geometry::{resample, stroke_length, Point, Stroke, POINTS};

#[inline]
fn orient_pt(c: &PreparedCand, rev: bool, end: bool) -> Point { if rev != end { c.pts[c.pts.len() - 1] } else { c.pts[0] } }

fn chain_of(sts: &[&PreparedCand], revs: &[bool], step: f64) -> (Stroke, Stroke, Vec<(usize, f64, f64)>) {
    let mut raw = Vec::new();
    for (st, &rev) in sts.iter().zip(revs.iter()) {
        if !rev { raw.extend_from_slice(&st.pts); } else { raw.extend(st.pts.iter().rev().copied()); }
    }
    let cnt = (js_round(stroke_length(&raw) / step) as usize + 1).clamp(CROSS_CAND_MIN_PTS, CROSS_CAND_MAX_PTS);
    let pts = resample(&raw, cnt);
    let tan = unit_tangents(&pts);
    (pts, tan, sts.iter().map(|s| (s.idx, 0.0, 1.0)).collect())
}

pub(crate) fn collect_split_matches(
    s: usize,
    t: &PreparedCrossTarget,
    cands: &[PreparedCand],
    best_single: f64,
    prep: &PreparedCrossTargets,
    margin: f64,
    all: &mut Vec<CrossStrokeMatch>,
) {
    let (far_gate, max_pt_gate, step) = (prep.far_gate, prep.max_point_gate, prep.target_step);
    let near_sq = 155.0f64.max(far_gate * 1.65).powi(2);
    let proj = |p: Point| -> usize {
        let (mut bi, mut bd) = (0usize, f64::INFINITY);
        for (i, &qp) in t.query.iter().enumerate() { let d = dist2(p[0], p[1], qp[0], qp[1]); if d < bd { bd = d; bi = i; } }
        bi
    };
    let mut near: Vec<(&PreparedCand, f64, usize, usize)> = cands.iter().filter(|c| box_hit(c.box_, t.box_, margin)).filter_map(|c| {
        let st = (c.pts.len() / 8).max(1);
        let (mut nc, mut tot, mut ds, mut j) = (0usize, 0usize, 0.0f64, 0usize);
        while j < c.pts.len() {
            let mut bd = f64::INFINITY;
            for &qp in &t.query { let d = dist2(c.pts[j][0], c.pts[j][1], qp[0], qp[1]); if d < bd { bd = d; } }
            if bd <= near_sq { nc += 1; } ds += bd.sqrt(); tot += 1; j += st;
        }
        (tot > 0 && (nc as f64) / (tot as f64) >= 0.5).then(|| (c, ds / tot as f64, proj(c.pts[0]), proj(c.pts[c.pts.len() - 1])))
    }).collect();
    near.sort_by(|a, b| a.1.total_cmp(&b.1).then_with(|| a.0.idx.cmp(&b.0.idx)));
    near.truncate(CROSS_SPLIT_MAX_CANDS);

    let sp_of = |n: &(&PreparedCand, f64, usize, usize), r: bool| if r { n.3 } else { n.2 };
    let ep_of = |n: &(&PreparedCand, f64, usize, usize), r: bool| if r { n.2 } else { n.3 };
    let mut best_pair = best_single;
    let mut pairs: Vec<(usize, usize, bool, bool, f64, f64)> = Vec::new();
    for i in 0..near.len() {
        for j in 0..near.len() {
            if i == j { continue; }
            for r_a in [false, true] {
                if ep_of(&near[i], r_a) + 2 < sp_of(&near[i], r_a) { continue; }
                let (pa0, pa1) = (orient_pt(near[i].0, r_a, false), orient_pt(near[i].0, r_a, true));
                for r_b in [false, true] {
                    if ep_of(&near[j], r_b) + 2 < sp_of(&near[j], r_b) || sp_of(&near[j], r_b) + 2 < sp_of(&near[i], r_a) { continue; }
                    let pb0 = orient_pt(near[j].0, r_b, false);
                    let gap = dist2(pa1[0], pa1[1], pb0[0], pb0[1]).sqrt();
                    if gap > CROSS_JOIN_MAX_GAP { continue; }
                    let pb1 = orient_pt(near[j].0, r_b, true);
                    let sc2 = gap + (near[i].0.len + near[j].0.len - t.len).abs() * 0.35
                        + dist2(pa0[0], pa0[1], t.full[0][0], t.full[0][1]).sqrt() * 0.35
                        + dist2(pb1[0], pb1[1], t.full[POINTS - 1][0], t.full[POINTS - 1][1]).sqrt() * 0.35;
                    pairs.push((i, j, r_a, r_b, gap, sc2));
                }
            }
        }
    }
    pairs.sort_by(|a, b| a.5.total_cmp(&b.5));
    for &(i, j, r_a, r_b, gap, _) in pairs.iter().take(CROSS_MAX_PAIR_EVALS) {
        let (pts, tan, claims) = chain_of(&[near[i].0, near[j].0], &[r_a, r_b], step);
        if let Some((aligned, dist, max_point_dist, _, _, _)) = eval_polyline(t, &pts, &tan, false, far_gate, max_pt_gate) {
            if dist < best_pair { best_pair = dist; }
            all.push(CrossStrokeMatch { canonical_idx: s, aligned, dist, max_point_dist, weight: huber_weight(dist), claims, rank_score: dist + gap * 0.08 });
        }
    }
    if near.len() >= 3 && t.len >= 380.0 && best_pair > far_gate * 0.9 {
        let mut trips: Vec<(usize, usize, usize, bool, bool, bool, f64, f64)> = Vec::new();
        for i in 0..near.len() {
            for r_a in [false, true] {
                if ep_of(&near[i], r_a) + 2 < sp_of(&near[i], r_a) { continue; }
                let ea = orient_pt(near[i].0, r_a, true);
                for j in 0..near.len() {
                    if j == i { continue; }
                    for r_b in [false, true] {
                        if ep_of(&near[j], r_b) + 2 < sp_of(&near[j], r_b) || sp_of(&near[j], r_b) + 2 < sp_of(&near[i], r_a) { continue; }
                        let pb0 = orient_pt(near[j].0, r_b, false);
                        let g1 = dist2(ea[0], ea[1], pb0[0], pb0[1]).sqrt();
                        if g1 > CROSS_JOIN_MAX_GAP { continue; }
                        let eb = orient_pt(near[j].0, r_b, true);
                        for k in 0..near.len() {
                            if k == i || k == j { continue; }
                            for r_c in [false, true] {
                                if ep_of(&near[k], r_c) + 2 < sp_of(&near[k], r_c) || sp_of(&near[k], r_c) + 2 < sp_of(&near[j], r_b) { continue; }
                                let pc0 = orient_pt(near[k].0, r_c, false);
                                let g2 = dist2(eb[0], eb[1], pc0[0], pc0[1]).sqrt();
                                if g2 <= CROSS_JOIN_MAX_GAP && g1 + g2 <= CROSS_JOIN_MAX_GAP_SUM {
                                    let sc3 = g1 + g2 + (near[i].0.len + near[j].0.len + near[k].0.len - t.len).abs() * 0.35;
                                    trips.push((i, j, k, r_a, r_b, r_c, g1 + g2, sc3));
                                }
                            }
                        }
                    }
                }
            }
        }
        trips.sort_by(|a, b| a.7.total_cmp(&b.7));
        for &(i, j, k, r_a, r_b, r_c, g, _) in trips.iter().take(CROSS_MAX_TRIPLE_EVALS) {
            let (pts, tan, claims) = chain_of(&[near[i].0, near[j].0, near[k].0], &[r_a, r_b, r_c], step);
            if let Some((aligned, dist, max_point_dist, _, _, _)) = eval_polyline(t, &pts, &tan, false, far_gate, max_pt_gate) {
                all.push(CrossStrokeMatch { canonical_idx: s, aligned, dist, max_point_dist, weight: huber_weight(dist), claims, rank_score: dist + g * 0.08 });
            }
        }
    }
}
