//! Stroke-Count-Agnostic Continuous Cursive & Split-Stroke Alignment (`averagingCursive.ts`).

use crate::averaging::align::point_gap;
use crate::averaging::cursive_split::collect_split_matches;
use crate::averaging::dtw::warp;
use crate::averaging::types::{
    far_dist_for, huber_weight, median, CROSS_CAND_MAX_PTS, CROSS_CAND_MIN_PTS,
    CROSS_LEFT_WEIGHT, CROSS_MAX_INK_RATIO, CROSS_MAX_LEN_RATIO, CROSS_MAX_POINT_FLOOR,
    CROSS_MAX_POINT_MULT, CROSS_MIN_COVERAGE, CROSS_MIN_INK_RATIO, CROSS_MIN_LEN_RATIO,
    CROSS_MIN_TANGENT_COS, CROSS_OVERLAP_MAX, CROSS_QUERY_PTS, CROSS_REV_OPEN_BIAS,
    CROSS_SINGLE_STROKE_MAX_PTS, CROSS_TAN_WEIGHT, CROSS_UP_PENALTY,
};
use crate::binary::js_round;
use crate::geometry::{resample, stroke_length, stroke_tangent_stats, Point, Stroke, POINTS};

pub(crate) type BBox = [f64; 4];

pub struct PreparedCrossTarget {
    pub full: Stroke, pub query: Stroke, pub tan: Stroke,
    pub len: f64, pub(crate) box_: BBox, pub is_cyclic: bool,
}
pub struct PreparedCrossTargets {
    pub targets: Vec<PreparedCrossTarget>, pub total_ink: f64,
    pub target_step: f64, pub far_gate: f64, pub max_point_gate: f64,
}
pub(crate) struct PreparedCand {
    pub idx: usize, pub pts: Stroke, pub tan: Stroke,
    pub len: f64, pub box_: BBox, pub open_ratio: f64,
}
#[derive(Clone)]
pub struct CrossStrokeMatch {
    pub canonical_idx: usize, pub aligned: Stroke, pub dist: f64, pub max_point_dist: f64,
    pub weight: f64, pub claims: Vec<(usize, f64, f64)>, pub rank_score: f64,
}
pub struct CrossDrawingAlignment {
    pub accepted: bool, pub matched_count: usize, pub mean_dist: f64,
    pub matches: Vec<Option<CrossStrokeMatch>>,
}

#[inline]
pub(crate) fn dist2(ax: f64, ay: f64, bx: f64, by: f64) -> f64 { let (dx, dy) = (ax - bx, ay - by); dx * dx + dy * dy }
#[inline]
pub(crate) fn box_hit(a: BBox, b: BBox, m: f64) -> bool { a[0] - m <= b[2] && a[2] + m >= b[0] && a[1] - m <= b[3] && a[3] + m >= b[1] }

fn bbox_of(pts: &[Point]) -> BBox {
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for &[x, y] in pts { if x < x0 { x0 = x; } if x > x1 { x1 = x; } if y < y0 { y0 = y; } if y > y1 { y1 = y; } }
    [x0, y0, x1, y1]
}

pub(crate) fn unit_tangents(pts: &[Point]) -> Stroke {
    let n = pts.len();
    (0..n).map(|i| {
        let (a, b) = (pts[i.saturating_sub(1)], pts[(i + 1).min(n - 1)]);
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let l = (dx * dx + dy * dy).sqrt();
        if l > 1e-6 { [dx / l, dy / l] } else { [0.0, 0.0] }
    }).collect()
}

pub fn reconcile_periodic_seam_cross(line: &[Point]) -> Stroke {
    let n = line.len();
    if n < 3 { return line.to_vec(); }
    let (dx, dy, inv) = (line[0][0] - line[n - 1][0], line[0][1] - line[n - 1][1], 1.0 / (n - 1) as f64);
    let mut out: Stroke = (0..n).map(|i| [line[i][0] + dx * ((i as f64) * inv - 0.5), line[i][1] + dy * ((i as f64) * inv - 0.5)]).collect();
    out[n - 1] = out[0];
    out
}

pub fn prepare_cross_targets(canonical_strokes: &[Stroke], is_cyclic_flags: Option<&[bool]>) -> PreparedCrossTargets {
    let (mut lens, mut total_ink) = (Vec::with_capacity(canonical_strokes.len()), 0.0);
    let targets: Vec<PreparedCrossTarget> = canonical_strokes.iter().enumerate().map(|(s, stroke)| {
        let full = if stroke.len() == POINTS { stroke.clone() } else { resample(stroke, POINTS) };
        let len = stroke_length(&full);
        lens.push(len);
        total_ink += len.max(26.0);
        let gap = if full.len() >= 2 { dist2(full[0][0], full[0][1], full[full.len() - 1][0], full[full.len() - 1][1]).sqrt() } else { 0.0 };
        let query = resample(&full, CROSS_QUERY_PTS);
        let is_cyclic = is_cyclic_flags.and_then(|f| f.get(s).copied()).unwrap_or(false)
            || (len >= 120.0 && (if len > 1.0 { gap / len } else { 1.0 }) < 0.2);
        PreparedCrossTarget { tan: unit_tangents(&query), box_: bbox_of(&full), full, query, len, is_cyclic }
    }).collect();
    let m = median(&lens);
    let med_len = (if m == 0.0 { 320.0 } else { m }).clamp(120.0, 600.0);
    let far_gate = far_dist_for(canonical_strokes.len());
    PreparedCrossTargets {
        targets, total_ink, target_step: 18.0f64.max(med_len / (CROSS_QUERY_PTS - 1) as f64),
        far_gate, max_point_gate: CROSS_MAX_POINT_FLOOR.max(far_gate * CROSS_MAX_POINT_MULT),
    }
}

fn anchors_near_cand(t: &PreparedCrossTarget, c_pts: &[Point], lim_sq: f64) -> bool {
    let step = if c_pts.len() > 48 { 2 } else { 1 };
    for a in [t.full[0], t.full[POINTS >> 1], t.full[POINTS - 1]] {
        let (mut ok, mut j) = (false, 0);
        while j < c_pts.len() { if dist2(a[0], a[1], c_pts[j][0], c_pts[j][1]) <= lim_sq { ok = true; break; } j += step; }
        if !ok && step > 1 && dist2(a[0], a[1], c_pts[c_pts.len() - 1][0], c_pts[c_pts.len() - 1][1]) <= lim_sq { ok = true; }
        if !ok { return false; }
    }
    true
}

fn run_subseq_dtw(q_pts: &[Point], q_tan: &[Point], use_tan: bool, c_pts: &[Point], c_tan: &[Point], rev: bool, rev_bias: f64) -> (usize, usize, f64) {
    let (q, m) = (q_pts.len(), c_pts.len());
    let (mut dp, mut from) = (vec![0.0f64; q * m], vec![0u8; q * m]);
    let (tan_scale, tan_sign) = (if use_tan { CROSS_TAN_WEIGHT } else { 0.0 }, if rev { -1.0 } else { 1.0 });
    for i in 0..q {
        let ([qx, qy], [qtx, qty], row) = (q_pts[i], q_tan[i], i * m);
        for j in 0..m {
            let cj = if rev { m - 1 - j } else { j };
            let (dx, dy) = (qx - c_pts[cj][0], qy - c_pts[cj][1]);
            let mut c = (dx * dx + dy * dy).sqrt() + rev_bias;
            if tan_scale > 0.0 { c += tan_scale * (1.0 - ((qtx * c_tan[cj][0] + qty * c_tan[cj][1]) * tan_sign).max(0.0)); }
            if i == 0 { dp[j] = c; from[j] = 0; }
            else if j == 0 { dp[row] = dp[row - m] + c * CROSS_UP_PENALTY; from[row] = 1; }
            else {
                let prev = row - m;
                let (d0, d1, d2) = (dp[prev + j - 1] + c, dp[prev + j] + c * CROSS_UP_PENALTY, dp[row + j - 1] + c * CROSS_LEFT_WEIGHT);
                if d0 <= d1 && d0 <= d2 { dp[row + j] = d0; from[row + j] = 0; }
                else if d1 <= d2 { dp[row + j] = d1; from[row + j] = 1; }
                else { dp[row + j] = d2; from[row + j] = 2; }
            }
        }
    }
    let last = (q - 1) * m;
    let (mut j_end, mut best_cost) = (0usize, dp[last]);
    for j in 1..m { if dp[last + j] < best_cost { best_cost = dp[last + j]; j_end = j; } }
    let (mut i, mut j) = (q - 1, j_end);
    while i > 0 { match from[i * m + j] { 0 => { i -= 1; j -= 1; } 1 => { i -= 1; } _ => { j -= 1; } } }
    (j, j_end, best_cost)
}

fn proj_seg(p: Point, a: Point, b: Point) -> (Point, f64, f64) {
    let (vx, vy) = (b[0] - a[0], b[1] - a[1]);
    let l2 = vx * vx + vy * vy;
    let t = if l2 > 1e-9 { (((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l2).clamp(0.0, 1.0) } else { 0.0 };
    let (qx, qy) = (a[0] + vx * t, a[1] + vy * t);
    ([qx, qy], dist2(p[0], p[1], qx, qy), t)
}

pub(crate) fn eval_polyline(t: &PreparedCrossTarget, c_pts: &[Point], c_tan: &[Point], allow_rev: bool, far_gate: f64, max_pt_gate: f64) -> Option<(Stroke, f64, f64, f64, f64, bool)> {
    let (use_tan, rev_bias) = (t.len >= 95.0, if t.is_cyclic { 0.0 } else { CROSS_REV_OPEN_BIAS });
    let (mut js, mut je, best_c) = run_subseq_dtw(&t.query, &t.tan, use_tan, c_pts, c_tan, false, 0.0);
    let mut rev = false;
    if allow_rev {
        let (rjs, rje, rc) = run_subseq_dtw(&t.query, &t.tan, use_tan, c_pts, c_tan, true, rev_bias);
        if rc < best_c { js = rjs; je = rje; rev = true; }
    }
    let m = c_pts.len();
    let at = |k: usize| c_pts[if rev { m - 1 - k } else { k }];
    let (sub, frac_s, frac_e) = if js == je {
        let p = at(js); (vec![p, p], js as f64, je as f64)
    } else {
        let (mut s_pt, mut in_s, mut fs, mut bd) = (at(js), js + 1, js as f64, f64::INFINITY);
        if js > 0 { let (pt, d2, prt) = proj_seg(t.full[0], at(js - 1), at(js)); bd = d2; s_pt = pt; fs = (js - 1) as f64 + prt; in_s = js; }
        let (pt2, d2, prt2) = proj_seg(t.full[0], at(js), at(js + 1));
        if d2 < bd { s_pt = pt2; fs = js as f64 + prt2; in_s = js + 1; }
        let (pt3, bd3, prt3) = proj_seg(t.full[POINTS - 1], at(je - 1), at(je));
        let (mut e_pt, mut in_e, mut fe, bd_e) = (pt3, je - 1, (je - 1) as f64 + prt3, bd3);
        if je + 1 < m { let (pt4, d4, prt4) = proj_seg(t.full[POINTS - 1], at(je), at(je + 1)); if d4 < bd_e { e_pt = pt4; fe = je as f64 + prt4; in_e = je; } }
        let mut s = Vec::with_capacity(je.saturating_sub(js) + 3);
        s.push(s_pt); for k in in_s..=in_e { s.push(at(k)); } s.push(e_pt);
        (s, fs, fe)
    };
    let sub_len = stroke_length(&sub);
    if if t.len >= 60.0 { sub_len / t.len < CROSS_MIN_LEN_RATIO || sub_len / t.len > CROSS_MAX_LEN_RATIO } else { sub_len > 120.0f64.max(t.len * 2.5) } { return None; }
    let sub48 = resample(&sub, POINTS);
    let unwarped_dist = point_gap(&sub48, &t.full) / POINTS as f64;
    if unwarped_dist > far_gate * 1.55 { return None; }
    if use_tan { let (mc, cnt) = stroke_tangent_stats(std::slice::from_ref(&sub48), std::slice::from_ref(&t.full)); if cnt >= 1 && mc < CROSS_MIN_TANGENT_COS { return None; } }
    let w = warp(&sub48, &t.full);
    let aligned = if t.is_cyclic { reconcile_periodic_seam_cross(&w) } else { w };
    let dist = (point_gap(&aligned, &t.full) / POINTS as f64) * 0.65 + unwarped_dist * 0.35;
    if dist > far_gate { return None; }
    let mut max_d2 = 0.0f64;
    for p in 0..POINTS { let d2 = dist2(aligned[p][0], aligned[p][1], t.full[p][0], t.full[p][1]); if d2 > max_d2 { max_d2 = d2; } }
    (max_d2 <= max_pt_gate * max_pt_gate).then(|| (aligned, dist, max_d2.sqrt(), frac_s, frac_e, rev))
}

pub fn align_cross_stroke_drawing_to_canonical(cand_normalized: &[Stroke], prep: &PreparedCrossTargets) -> CrossDrawingAlignment {
    let (sc, k_len) = (prep.targets.len(), cand_normalized.len());
    let mut matches: Vec<Option<CrossStrokeMatch>> = vec![None; sc];
    if sc == 0 || k_len == 0 || k_len == sc || k_len > 24.max(sc * 2 + 6) {
        return CrossDrawingAlignment { accepted: false, matched_count: 0, mean_dist: f64::INFINITY, matches };
    }
    let mut cand_ink = 0.0;
    let raw_lens: Vec<f64> = cand_normalized.iter().map(|s| { let l = stroke_length(s); cand_ink += l.max(26.0); l }).collect();
    if prep.total_ink > 0.0 && (cand_ink < prep.total_ink * CROSS_MIN_INK_RATIO || cand_ink > prep.total_ink * CROSS_MAX_INK_RATIO) {
        return CrossDrawingAlignment { accepted: false, matched_count: 0, mean_dist: f64::INFINITY, matches };
    }
    let max_pts = if k_len == 1 { CROSS_SINGLE_STROKE_MAX_PTS } else { CROSS_CAND_MAX_PTS };
    let cands: Vec<PreparedCand> = cand_normalized.iter().enumerate().map(|(idx, raw)| {
        let cnt = (js_round(raw_lens[idx] / prep.target_step) as usize + 1).clamp(CROSS_CAND_MIN_PTS, max_pts);
        let pts = resample(raw, cnt);
        let len = stroke_length(&pts);
        let gap = if pts.len() >= 2 { dist2(pts[0][0], pts[0][1], pts[pts.len() - 1][0], pts[pts.len() - 1][1]).sqrt() } else { 0.0 };
        PreparedCand { idx, tan: unit_tangents(&pts), box_: bbox_of(&pts), open_ratio: if len > 1.0 { gap / len } else { 1.0 }, len, pts }
    }).collect();
    let (far_gate, max_pt_gate, margin) = (prep.far_gate, prep.max_point_gate, 150.0f64.max(prep.far_gate * 1.6));
    let anchor_lim_sq = (max_pt_gate * 1.15).powi(2);
    let mut all: Vec<CrossStrokeMatch> = Vec::new();

    for (s, t) in prep.targets.iter().enumerate() {
        let mut best_single = f64::INFINITY;
        for c in &cands {
            if !box_hit(c.box_, t.box_, margin) || !anchors_near_cand(t, &c.pts, anchor_lim_sq) { continue; }
            let ring_dbl = t.is_cyclic && c.open_ratio < 0.24 && c.pts.len() >= 6;
            let (dbl_pts, dbl_tan);
            let (e_pts, e_tan): (&[Point], &[Point]) = if ring_dbl {
                let rl = c.pts.len() - 1;
                dbl_pts = [&c.pts[..rl], &c.pts[..]].concat();
                dbl_tan = [&c.tan[..rl], &c.tan[..]].concat();
                (&dbl_pts, &dbl_tan)
            } else { (&c.pts, &c.tan) };
            let Some((aligned, dist, max_point_dist, fs, fe, rev)) = eval_polyline(t, e_pts, e_tan, true, far_gate, max_pt_gate) else { continue; };
            if dist < best_single { best_single = dist; }
            let denom = (c.pts.len().saturating_sub(1).max(1)) as f64;
            let (a, b) = if ring_dbl { (0.0, 1.0) } else {
                let ea = ((if rev { (e_pts.len() - 1) as f64 - fe } else { fs }) / denom).clamp(0.0, 1.0);
                let eb = ((if rev { (e_pts.len() - 1) as f64 - fs } else { fe }) / denom).clamp(0.0, 1.0);
                (ea.min(eb), ea.max(eb))
            };
            all.push(CrossStrokeMatch { canonical_idx: s, aligned, dist, max_point_dist, weight: huber_weight(dist), claims: vec![(c.idx, a, b)], rank_score: dist });
        }
        if k_len >= 2 && k_len <= sc * 2 + 4 && t.len >= 100.0 && best_single > far_gate * 0.9 {
            collect_split_matches(s, t, &cands, best_single, prep, margin, &mut all);
        }
    }

    all.sort_by(|a, b| a.rank_score.total_cmp(&b.rank_score).then_with(|| a.canonical_idx.cmp(&b.canonical_idx)));
    let mut claimed: Vec<Vec<(f64, f64)>> = vec![Vec::new(); k_len];
    let (mut matched_count, mut dist_sum) = (0usize, 0.0f64);
    for m in all {
        if matches[m.canonical_idx].is_some() { continue; }
        let hit = m.claims.iter().any(|&(ci, u0, u1)| claimed[ci].iter().any(|&(a, b)| {
            let inter = u1.min(b) - u0.max(a);
            inter > 0.0 && inter / (u1 - u0).min(b - a).max(1e-4) > CROSS_OVERLAP_MAX
        }));
        if hit { continue; }
        for &(ci, u0, u1) in &m.claims { claimed[ci].push((u0, u1)); }
        let ci = m.canonical_idx;
        matched_count += 1; dist_sum += m.dist; matches[ci] = Some(m);
    }
    let min_needed = if sc <= 2 { 1 } else { ((sc as f64) * CROSS_MIN_COVERAGE).ceil() as usize };
    CrossDrawingAlignment { accepted: matched_count >= min_needed, matched_count, mean_dist: if matched_count > 0 { dist_sum / matched_count as f64 } else { f64::INFINITY }, matches }
}
