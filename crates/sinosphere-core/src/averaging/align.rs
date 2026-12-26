//! V8/V9 Continuous Seam-Penalized Cyclic Alignment with Exact Triangle-Inequality
//! Branch-and-Bound Pruning (`averagingAlign.ts`).

use crate::averaging::dtw::{hungarian_match_flat, warp};
use crate::averaging::models::LineUpResult;
use crate::averaging::types::{CYCLIC_SEAM_SCALE, REV_OPEN_BIAS, REV_OPEN_MULT};
use crate::binary::hypot2;
use crate::geometry::{ink_share_diff, stroke_length, stroke_tangent_stats, Point, Stroke, POINTS};

#[inline]
pub fn point_gap(a: &[Point], b: &[Point]) -> f64 {
    let mut s = 0.0;
    for (&pa, &pb) in a.iter().zip(b.iter()) {
        let (dx, dy) = (pa[0] - pb[0], pa[1] - pb[1]);
        s += (dx * dx + dy * dy).sqrt();
    }
    s
}

#[inline]
pub fn point_gap_reversed(a: &[Point], b: &[Point]) -> f64 {
    let mut s = 0.0;
    for (&pa, &pb) in a.iter().rev().zip(b.iter()) {
        let (dx, dy) = (pa[0] - pb[0], pa[1] - pb[1]);
        s += (dx * dx + dy * dy).sqrt();
    }
    s
}

struct StrokeRingInfo {
    open_ratio: f64,
    ring_sum_x: f64,
    ring_sum_y: f64,
    sum_x: f64,
    sum_y: f64,
    cx: f64,
    cy: f64,
    max_r: f64,
}

fn stroke_ring_info(line: &[Point]) -> StrokeRingInfo {
    let n = line.len();
    let ring_len = n.saturating_sub(1).max(1);
    let len = stroke_length(line);
    let gap = if n >= 2 { hypot2(line[0][0] - line[n - 1][0], line[0][1] - line[n - 1][1]) } else { 0.0 };
    let (mut ring_sum_x, mut ring_sum_y) = (0.0, 0.0);
    for p in &line[..ring_len] { ring_sum_x += p[0]; ring_sum_y += p[1]; }
    let (cx, cy) = (ring_sum_x / ring_len as f64, ring_sum_y / ring_len as f64);
    let mut max_r = 0.0f64;
    for p in &line[..ring_len] {
        let r = hypot2(p[0] - cx, p[1] - cy);
        if r > max_r { max_r = r; }
    }
    StrokeRingInfo {
        open_ratio: if len > 1.0 { gap / len } else { 1.0 },
        ring_sum_x, ring_sum_y,
        sum_x: if n >= 2 { ring_sum_x + line[ring_len][0] } else { ring_sum_x },
        sum_y: if n >= 2 { ring_sum_y + line[ring_len][1] } else { ring_sum_y },
        cx, cy, max_r,
    }
}

#[inline]
fn cyclic_gap_forward(line: &[Point], target: &[Point], shift: usize, limit: f64) -> f64 {
    let ring_len = line.len() - 1;
    let (dx0, dy0) = (line[shift][0] - target[ring_len][0], line[shift][1] - target[ring_len][1]);
    let mut s = (dx0 * dx0 + dy0 * dy0).sqrt();
    if s >= limit { return s; }
    let first_len = ring_len - shift;
    for (&lp, &tp) in line[shift..ring_len].iter().zip(target[..first_len].iter()) {
        let (dx, dy) = (lp[0] - tp[0], lp[1] - tp[1]);
        s += (dx * dx + dy * dy).sqrt();
        if s >= limit { return s; }
    }
    for (&lp, &tp) in line[..shift].iter().zip(target[first_len..ring_len].iter()) {
        let (dx, dy) = (lp[0] - tp[0], lp[1] - tp[1]);
        s += (dx * dx + dy * dy).sqrt();
        if s >= limit { return s; }
    }
    s
}

#[inline]
fn cyclic_gap_reversed(line: &[Point], target: &[Point], shift: usize, limit: f64) -> f64 {
    let ring_len = line.len() - 1;
    let split = ring_len - shift;
    let (dx0, dy0) = (line[split - 1][0] - target[ring_len][0], line[split - 1][1] - target[ring_len][1]);
    let mut s = (dx0 * dx0 + dy0 * dy0).sqrt();
    if s >= limit { return s; }
    for (&lp, &tp) in line[..split].iter().rev().zip(target[..split].iter()) {
        let (dx, dy) = (lp[0] - tp[0], lp[1] - tp[1]);
        s += (dx * dx + dy * dy).sqrt();
        if s >= limit { return s; }
    }
    for (&lp, &tp) in line[split..ring_len].iter().rev().zip(target[split..ring_len].iter()) {
        let (dx, dy) = (lp[0] - tp[0], lp[1] - tp[1]);
        s += (dx * dx + dy * dy).sqrt();
        if s >= limit { return s; }
    }
    s
}

fn materialize_cyclic_shift(line: &[Point], shift: usize, reversed: bool) -> Stroke {
    let ring_len = line.len() - 1;
    let mut out = Vec::with_capacity(line.len());
    if !reversed {
        for i in 0..ring_len {
            let mut idx = i + shift;
            if idx >= ring_len { idx -= ring_len; }
            out.push(line[idx]);
        }
    } else {
        for i in 0..ring_len {
            let mut k = i + shift;
            if k >= ring_len { k -= ring_len; }
            out.push(line[ring_len - 1 - k]);
        }
    }
    out.push(out[0]);
    out
}

#[derive(Clone, Copy)]
struct BestCell { cost: f64, shift: usize, reversed: bool, cyclic: bool }

pub fn line_up_with_order(lines: &[Stroke], to: &[Stroke], as_drawn: bool, skip_warp: bool) -> LineUpResult {
    let k = lines.len();
    let line_infos = if !as_drawn { Some(lines.iter().map(|l| stroke_ring_info(l)).collect::<Vec<_>>()) } else { None };
    let to_infos = if !as_drawn { Some(to.iter().map(|t| stroke_ring_info(t)).collect::<Vec<_>>()) } else { None };

    let (mut best, mut cost_flat) = (Vec::with_capacity(k * k), Vec::with_capacity(k * k));
    for (ti, target) in to.iter().enumerate() {
        let t_info = to_infos.as_ref().map(|v| &v[ti]);
        for (li, line) in lines.iter().enumerate() {
            let n = line.len();
            let (fwd, rev) = (point_gap(line, target), point_gap_reversed(line, target));
            let rev_open = rev * REV_OPEN_MULT + REV_OPEN_BIAS * (n as f64);
            let (mut best_cost, mut best_shift, mut best_rev, mut best_cyclic) = (fwd, 0usize, false, false);
            if rev_open < best_cost { best_cost = rev_open; best_rev = true; }
            if let (false, Some(ti_info), Some(li_infos)) = (as_drawn, t_info, line_infos.as_ref()) {
                if n >= 4 && target.len() == n {
                    let l_info = &li_infos[li];
                    let r_max = l_info.open_ratio.max(ti_info.open_ratio);
                    let seam_cost = (n as f64) * CYCLIC_SEAM_SCALE * r_max * r_max;
                    if seam_cost < best_cost {
                        let rev_cont = rev + seam_cost;
                        if rev_cont < best_cost { best_cost = rev_cont; best_shift = 0; best_rev = true; best_cyclic = false; }
                        let d_sum = hypot2(l_info.ring_sum_x + l_info.cx - ti_info.sum_x, l_info.ring_sum_y + l_info.cy - ti_info.sum_y);
                        if seam_cost + (d_sum - l_info.max_r).max(0.0) < best_cost {
                            let ring_len = n - 1;
                            let mut s = 2usize;
                            while s < ring_len {
                                let cf = cyclic_gap_forward(line, target, s, best_cost - seam_cost) + seam_cost;
                                if cf < best_cost { best_cost = cf; best_shift = s; best_rev = false; best_cyclic = true; }
                                let cr = cyclic_gap_reversed(line, target, s, best_cost - seam_cost) + seam_cost;
                                if cr < best_cost { best_cost = cr; best_shift = s; best_rev = true; best_cyclic = true; }
                                s += 2;
                            }
                        }
                    }
                }
            }
            best.push(BestCell { cost: best_cost, shift: best_shift, reversed: best_rev, cyclic: best_cyclic });
            cost_flat.push(best_cost);
        }
    }

    let canonical_to_drawn = hungarian_match_flat(&cost_flat, k);
    let (mut drawn_order, mut rev_flags, mut cyc_flags) = (vec![0usize; k], vec![false; k], vec![false; k]);
    let (mut unwarped, mut aligned) = (Vec::with_capacity(k), Vec::with_capacity(k));
    let (mut sum_cost, mut max_cost) = (0.0f64, 0.0f64);
    for (ci, &di) in canonical_to_drawn.iter().enumerate() {
        drawn_order[di] = ci;
        let cell = best[ci * k + di];
        rev_flags[ci] = cell.reversed;
        cyc_flags[ci] = cell.cyclic;
        sum_cost += cell.cost;
        if cell.cost > max_cost { max_cost = cell.cost; }
        let matched = if cell.cyclic {
            materialize_cyclic_shift(&lines[di], cell.shift, cell.reversed)
        } else if cell.reversed {
            let mut r = lines[di].clone();
            r.reverse();
            r
        } else {
            lines[di].clone()
        };
        let warped = if as_drawn || skip_warp { matched.clone() } else { warp(&matched, &to[ci]) };
        unwarped.push(matched);
        aligned.push(warped);
    }
    LineUpResult {
        aligned, unwarped, drawn_order_of_canonical: drawn_order, canonical_to_drawn,
        reversed_flags: rev_flags, cyclic_flags: cyc_flags,
        cost_dist: if k > 0 { sum_cost / (k * POINTS) as f64 } else { 0.0 },
        max_stroke_cost: max_cost / (POINTS as f64),
    }
}

pub fn aligned_pair_metrics(lines_a: &[Stroke], lines_b: &[Stroke]) -> (f64, f64, f64, usize, f64) {
    if lines_a.is_empty() { return (0.0, 0.0, 1.0, 0, 0.0); }
    let m = line_up_with_order(lines_a, lines_b, false, true);
    let (min_cos, measured) = stroke_tangent_stats(&m.unwarped, lines_b);
    (m.cost_dist, m.max_stroke_cost, min_cos, measured, ink_share_diff(&m.unwarped, lines_b))
}
