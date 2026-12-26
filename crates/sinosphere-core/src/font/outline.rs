//! Angle-aware stroke smoothing & centerline-to-outline contour expansion (`strokeOutline.ts`).

use crate::binary::{hypot2, js_round};
use crate::font::stroke_path::{is_periodic_smooth, is_smooth_turn};
use crate::geometry::{Point, Stroke};

pub const FONT_UNITS_PER_EM: i32 = 1000;
pub const FONT_ASCENDER: i32 = 880;
pub const FONT_DESCENDER: i32 = -120;
pub const DEFAULT_HALF_WIDTH: f64 = 25.0;

const S: f64 = std::f64::consts::FRAC_1_SQRT_2;
const COORD_LIM: f64 = 10000.0;
const DOT_OCT: [[f64; 2]; 8] = [
    [1.0, 0.0], [S, -S], [0.0, -1.0], [-S, -S], [-1.0, 0.0], [-S, S], [0.0, 1.0], [S, S],
];

#[inline]
fn clamp_coord(v: f64) -> f64 { v.clamp(-COORD_LIM, COORD_LIM) }

pub fn smooth_stroke_points(raw_pts: &[Point]) -> Stroke {
    if raw_pts.is_empty() { return Vec::new(); }
    let mut pts: Stroke = Vec::with_capacity(raw_pts.len());
    for &[x, y] in raw_pts {
        if !x.is_finite() || !y.is_finite() { continue; }
        let (cx, cy) = (clamp_coord(x), clamp_coord(y));
        if let Some(&prev) = pts.last() {
            if hypot2(cx - prev[0], cy - prev[1]) < 0.25 { continue; }
        }
        pts.push([cx, cy]);
    }
    if pts.len() <= 2 { return pts; }

    let emit_quad = |out: &mut Stroke, cx: f64, cy: f64, cur: Point, mx: f64, my: f64| {
        let dev = hypot2(cur[0] - (cx + mx) * 0.5, cur[1] - (cy + my) * 0.5);
        let steps = if dev < 1.5 { 1usize } else { ((dev / 3.0).sqrt().ceil() as usize).clamp(2, 6) };
        for k in 1..=steps {
            let t = k as f64 / steps as f64;
            let mt = 1.0 - t;
            out.push([
                mt * mt * cx + 2.0 * mt * t * cur[0] + t * t * mx,
                mt * mt * cy + 2.0 * mt * t * cur[1] + t * t * my,
            ]);
        }
    };

    if is_periodic_smooth(&pts) {
        let m = pts.len() - 1;
        let (start_x, start_y) = ((pts[m - 1][0] + pts[0][0]) * 0.5, (pts[m - 1][1] + pts[0][1]) * 0.5);
        let mut out = vec![[start_x, start_y]];
        let (mut cx, mut cy) = (start_x, start_y);
        for i in 0..m {
            let prev = if i == 0 { pts[m - 1] } else { pts[i - 1] };
            let cur = pts[i];
            let next = if i == m - 1 { pts[0] } else { pts[i + 1] };
            if is_smooth_turn(prev, cur, next) {
                let (mx, my) = ((cur[0] + next[0]) * 0.5, (cur[1] + next[1]) * 0.5);
                emit_quad(&mut out, cx, cy, cur, mx, my);
                cx = mx; cy = my;
            } else {
                out.push(cur);
                cx = cur[0]; cy = cur[1];
            }
        }
        if hypot2(start_x - cx, start_y - cy) >= 0.25 { out.push([start_x, start_y]); }
        return out;
    }

    let mut out = vec![pts[0]];
    let (mut cx, mut cy) = (pts[0][0], pts[0][1]);
    for i in 1..pts.len() - 1 {
        let (cur, next) = (pts[i], pts[i + 1]);
        if is_smooth_turn(pts[i - 1], cur, next) {
            let (mx, my) = ((cur[0] + next[0]) * 0.5, (cur[1] + next[1]) * 0.5);
            emit_quad(&mut out, cx, cy, cur, mx, my);
            cx = mx; cy = my;
        } else {
            out.push(cur);
            cx = cur[0]; cy = cur[1];
        }
    }
    let last = pts[pts.len() - 1];
    if hypot2(last[0] - cx, last[1] - cy) >= 0.25 { out.push(last); }
    out
}

fn finalize_clockwise(flat: &[f64]) -> Option<Stroke> {
    let mut pts: Stroke = Vec::with_capacity(flat.len() / 2);
    for pair in flat.chunks_exact(2) {
        let (rx, ry) = (js_round(clamp_coord(pair[0])), js_round(clamp_coord(pair[1])));
        if pts.last().is_some_and(|p| p[0] == rx && p[1] == ry) { continue; }
        pts.push([rx, ry]);
    }
    while pts.len() > 1 && pts[0] == *pts.last().unwrap() { pts.pop(); }
    if pts.len() < 3 { return None; }
    let mut area2 = 0.0;
    for i in 0..pts.len() {
        let (a, b) = (pts[i], pts[(i + 1) % pts.len()]);
        area2 += a[0] * b[1] - b[0] * a[1];
    }
    if area2 == 0.0 { return None; }
    if area2 > 0.0 { pts.reverse(); }
    Some(pts)
}

#[allow(clippy::too_many_arguments)]
fn push_semicircle(arr: &mut Vec<f64>, cx: f64, cy: f64, nx: f64, ny: f64, dx: f64, dy: f64, r: f64) {
    arr.extend_from_slice(&[
        cx + (nx + dx) * S * r, cy + (ny + dy) * S * r,
        cx + dx * r, cy + dy * r,
        cx + (dx - nx) * S * r, cy + (dy - ny) * S * r,
    ]);
}

pub fn expand_strokes_to_contours(strokes: &[Stroke], half_width: f64, ascender: f64) -> Vec<Stroke> {
    if strokes.is_empty() { return Vec::new(); }
    let r = (if half_width.is_finite() { half_width } else { DEFAULT_HALF_WIDTH }).max(1.0);
    let asc = if ascender.is_finite() { ascender } else { FONT_ASCENDER as f64 };
    let min_sq = (r * 0.08).min(1.0).powi(2);
    let mut contours = Vec::new();

    for stroke in strokes {
        let sm = smooth_stroke_points(stroke);
        if sm.is_empty() { continue; }
        let (mut px, mut py): (Vec<f64>, Vec<f64>) = (Vec::with_capacity(sm.len()), Vec::with_capacity(sm.len()));
        for &[sx, sy] in &sm {
            let (tx, ty) = (sx, asc - sy);
            if let (Some(&lx), Some(&ly)) = (px.last(), py.last()) {
                if (tx - lx).powi(2) + (ty - ly).powi(2) < min_sq { continue; }
            }
            px.push(tx); py.push(ty);
        }
        let m = px.len();
        if m == 0 { continue; }
        if m == 1 {
            let mut flat = Vec::with_capacity(16);
            for &[ox, oy] in &DOT_OCT { flat.push(px[0] + ox * r); flat.push(py[0] + oy * r); }
            if let Some(dot) = finalize_clockwise(&flat) { contours.push(dot); }
            continue;
        }

        let seg_n = m - 1;
        let (mut d_x, mut d_y, mut s_len) = (vec![0.0; seg_n], vec![0.0; seg_n], vec![0.0; seg_n]);
        for i in 0..seg_n {
            let (dx, dy) = (px[i + 1] - px[i], py[i + 1] - py[i]);
            let len = hypot2(dx, dy);
            s_len[i] = len; d_x[i] = dx / len; d_y[i] = dy / len;
        }
        let (l0x, l0y) = (-d_y[0], d_x[0]);
        let mut left = vec![px[0] + l0x * r, py[0] + l0y * r];
        let mut right = vec![px[0] - l0x * r, py[0] - l0y * r];

        for i in 1..m - 1 {
            let (cx, cy, d0x, d0y, d1x, d1y) = (px[i], py[i], d_x[i - 1], d_y[i - 1], d_x[i], d_y[i]);
            let (n0x, n0y, n1x, n1y) = (-d0y, d0x, -d1y, d1x);
            let dot = (d0x * d1x + d0y * d1y).clamp(-1.0, 1.0);
            let cross = d0x * d1y - d0y * d1x;
            if dot > 0.996 {
                let (nx, ny) = (n0x + n1x, n0y + n1y);
                let nl = { let l = hypot2(nx, ny); if l == 0.0 { 1.0 } else { l } };
                left.extend_from_slice(&[cx + (nx / nl) * r, cy + (ny / nl) * r]);
                right.extend_from_slice(&[cx - (nx / nl) * r, cy - (ny / nl) * r]);
                continue;
            }
            let left_out = cross < 0.0;
            let (o0x, o0y, o1x, o1y) = if left_out { (n0x, n0y, n1x, n1y) } else { (-n0x, -n0y, -n1x, -n1y) };
            let (out, inn) = if left_out { (&mut left, &mut right) } else { (&mut right, &mut left) };
            if dot < -0.995 {
                out.extend_from_slice(&[cx + o0x * r, cy + o0y * r]);
                push_semicircle(out, cx, cy, o0x, o0y, d0x, d0y, r);
                out.extend_from_slice(&[cx + o1x * r, cy + o1y * r]);
                inn.extend_from_slice(&[cx, cy]);
                continue;
            }
            let (cos_h, sin_h) = (((1.0 + dot) * 0.5).sqrt(), ((1.0 - dot) * 0.5).sqrt());
            let (bx, by) = (o0x + o1x, o0y + o1y);
            let bl = { let l = hypot2(bx, by); if l == 0.0 { 1.0 } else { l } };
            let (mx, my) = (bx / bl, by / bl);
            if dot > 0.9 {
                let mr = r / cos_h;
                out.extend_from_slice(&[cx + mx * mr, cy + my * mr]);
            } else if dot >= -0.17 {
                out.extend_from_slice(&[cx + o0x * r, cy + o0y * r, cx + mx * r, cy + my * r, cx + o1x * r, cy + o1y * r]);
            } else {
                let (m1x, m1y) = (o0x + mx, o0y + my);
                let m1l = { let l = hypot2(m1x, m1y); if l == 0.0 { 1.0 } else { l } };
                let (m2x, m2y) = (mx + o1x, my + o1y);
                let m2l = { let l = hypot2(m2x, m2y); if l == 0.0 { 1.0 } else { l } };
                out.extend_from_slice(&[
                    cx + o0x * r, cy + o0y * r, cx + (m1x / m1l) * r, cy + (m1y / m1l) * r,
                    cx + mx * r, cy + my * r, cx + (m2x / m2l) * r, cy + (m2y / m2l) * r, cx + o1x * r, cy + o1y * r,
                ]);
            }
            let min_adj = s_len[i - 1].min(s_len[i]);
            let mut in_m = (r / cos_h).min(r * 2.2);
            if in_m * sin_h > 0.85 * min_adj { in_m = (0.85 * min_adj) / sin_h.max(1e-4); }
            inn.extend_from_slice(&[cx - mx * in_m, cy - my * in_m]);
        }

        let ls = seg_n - 1;
        let (dlx, dly, ex, ey) = (d_x[ls], d_y[ls], px[m - 1], py[m - 1]);
        let (llx, lly) = (-dly, dlx);
        left.extend_from_slice(&[ex + llx * r, ey + lly * r]);
        right.extend_from_slice(&[ex - llx * r, ey - lly * r]);
        let mut flat = left;
        push_semicircle(&mut flat, ex, ey, llx, lly, dlx, dly, r);
        let mut ri = right.len();
        while ri >= 2 { ri -= 2; flat.push(right[ri]); flat.push(right[ri + 1]); }
        push_semicircle(&mut flat, px[0], py[0], -l0x, -l0y, -d_x[0], -d_y[0], r);
        if let Some(contour) = finalize_clockwise(&flat) { contours.push(contour); }
    }
    contours
}
