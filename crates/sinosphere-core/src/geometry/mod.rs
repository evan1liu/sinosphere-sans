//! Pure Stroke Geometry, Validation, Resampling & Simplification (`strokeGeometry.ts`).

mod metrics;
pub use metrics::{
    analyze_normalized_geometry, analyze_stroke_geometry, build_ink_grid_unit, grid_dot,
    ink_share_diff, is_scribble_geometry, min_stroke_tangent_cos, shape_similarity,
    stroke_tangent_stats, NormalizedGeometrySummary, PerStrokeGeometry,
};

use crate::binary::{hypot2, js_round_i64, tenth};
use serde_json::Value;
use std::fmt::Write as _;

pub type Point = [f64; 2];
pub type Stroke = Vec<Point>;

pub const BOX_SIZE: f64 = 1000.0;
pub const POINTS: usize = 48;
pub const DOT_LEN: f64 = 26.0;
pub const MAX_STROKES: usize = 96;
pub const MAX_STROKE_POINTS: usize = 4096;
pub const MAX_TOTAL_POINTS: usize = 24000;
pub const MAX_TOTAL_INK: f64 = 160000.0;

#[inline]
pub fn stroke_length(line: &[Point]) -> f64 {
    let mut d = 0.0;
    for w in line.windows(2) {
        d += hypot2(w[1][0] - w[0][0], w[1][1] - w[0][1]);
    }
    d
}

pub fn validate_and_normalize_strokes(strokes: &[Stroke]) -> Result<(Vec<Stroke>, NormalizedGeometrySummary), String> {
    if strokes.is_empty() || strokes.len() > MAX_STROKES {
        return Err(format!("Draw between 1 and {MAX_STROKES} strokes."));
    }
    let (mut total_points, mut total_ink) = (0usize, 0.0f64);
    let mut typed = Vec::with_capacity(strokes.len());
    for s in strokes {
        if s.is_empty() || s.len() > MAX_STROKE_POINTS { return Err("Invalid stroke geometry.".into()); }
        total_points += s.len();
        if total_points > MAX_TOTAL_POINTS { return Err("Too many stroke points.".into()); }
        let mut pts = Vec::with_capacity(s.len());
        for &[x, y] in s {
            if !x.is_finite() || !y.is_finite() || !(-50.0..=BOX_SIZE + 50.0).contains(&x) || !(-50.0..=BOX_SIZE + 50.0).contains(&y) {
                return Err("Stroke point out of drawing bounds.".into());
            }
            pts.push([x, y]);
        }
        total_ink += (DOT_LEN * 0.5).max(stroke_length(&pts));
        typed.push(pts);
    }
    if total_ink < 35.0 { return Err("Drawing is too small — draw clearly inside the square.".into()); }
    if total_ink > MAX_TOTAL_INK { return Err("Too much ink — please draw just the requested character.".into()); }
    let normalized = fit_box(&typed);
    let geom = analyze_normalized_geometry(&normalized);
    Ok((normalized, geom))
}

pub fn validate_and_normalize_value(raw: &Value) -> Result<(Vec<Stroke>, NormalizedGeometrySummary), String> {
    let Some(arr) = raw.as_array() else {
        return Err(format!("Draw between 1 and {MAX_STROKES} strokes."));
    };
    if arr.is_empty() || arr.len() > MAX_STROKES {
        return Err(format!("Draw between 1 and {MAX_STROKES} strokes."));
    }
    let (mut total_points, mut total_ink) = (0usize, 0.0f64);
    let mut typed = Vec::with_capacity(arr.len());
    for sv in arr {
        let Some(s_arr) = sv.as_array() else { return Err("Invalid stroke geometry.".into()); };
        if s_arr.is_empty() || s_arr.len() > MAX_STROKE_POINTS { return Err("Invalid stroke geometry.".into()); }
        total_points += s_arr.len();
        if total_points > MAX_TOTAL_POINTS { return Err("Too many stroke points.".into()); }
        let mut pts = Vec::with_capacity(s_arr.len());
        for pv in s_arr {
            let Some(p_arr) = pv.as_array() else { return Err("Stroke point out of drawing bounds.".into()); };
            if p_arr.len() < 2 { return Err("Stroke point out of drawing bounds.".into()); }
            let (Some(x), Some(y)) = (p_arr[0].as_f64(), p_arr[1].as_f64()) else {
                return Err("Stroke point out of drawing bounds.".into());
            };
            if !x.is_finite() || !y.is_finite() || !(-50.0..=BOX_SIZE + 50.0).contains(&x) || !(-50.0..=BOX_SIZE + 50.0).contains(&y) {
                return Err("Stroke point out of drawing bounds.".into());
            }
            pts.push([x, y]);
        }
        total_ink += (DOT_LEN * 0.5).max(stroke_length(&pts));
        typed.push(pts);
    }
    if total_ink < 35.0 { return Err("Drawing is too small — draw clearly inside the square.".into()); }
    if total_ink > MAX_TOTAL_INK { return Err("Too much ink — please draw just the requested character.".into()); }
    let normalized = fit_box(&typed);
    let geom = analyze_normalized_geometry(&normalized);
    Ok((normalized, geom))
}

pub fn fit_box(strokes: &[Stroke]) -> Vec<Stroke> {
    let (mut min_x, mut max_x, mut min_y, mut max_y) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
    for s in strokes {
        for &[x, y] in s {
            if x < min_x { min_x = x; }
            if x > max_x { max_x = x; }
            if y < min_y { min_y = y; }
            if y > max_y { max_y = y; }
        }
    }
    let scale = 740.0 / (max_x - min_x).max(1.0).max((max_y - min_y).max(1.0)).max(260.0);
    let (cx, cy) = ((min_x + max_x) / 2.0, (min_y + max_y) / 2.0);
    strokes.iter().map(|s| s.iter().map(|&[x, y]| [tenth(500.0 + (x - cx) * scale), tenth(500.0 + (y - cy) * scale)]).collect()).collect()
}

pub fn resample(line: &[Point], count: usize) -> Stroke {
    let total = stroke_length(line);
    if line.len() < 2 || total < 1.0 { return vec![line[0]; count]; }
    let mut out = Vec::with_capacity(count);
    let (mut i, mut walked) = (1usize, 0.0f64);
    let (mut dx, mut dy) = (line[1][0] - line[0][0], line[1][1] - line[0][1]);
    let mut seg = hypot2(dx, dy);
    let inv_denom = total / (count - 1) as f64;
    for k in 0..count {
        let want = inv_denom * (k as f64);
        while i < line.len() - 1 && walked + seg < want {
            walked += seg;
            i += 1;
            dx = line[i][0] - line[i - 1][0];
            dy = line[i][1] - line[i - 1][1];
            seg = hypot2(dx, dy);
        }
        let t = if seg > 0.0 { ((want - walked) / seg).clamp(0.0, 1.0) } else { 0.0 };
        out.push([line[i - 1][0] + dx * t, line[i - 1][1] + dy * t]);
    }
    out
}

pub fn simplify(points: &[Point], tolerance: f64) -> Stroke {
    let n = points.len();
    if n < 3 { return points.to_vec(); }
    let mut keep = vec![false; n];
    keep[0] = true;
    keep[n - 1] = true;
    let mut stack = vec![(0usize, n - 1)];
    while let Some((start, end)) = stack.pop() {
        if end - start < 2 { continue; }
        let ([ax, ay], [bx, by]) = (points[start], points[end]);
        let len = hypot2(bx - ax, by - ay);
        let (mut worst, mut index) = (0.0f64, start);
        for (i, &[px, py]) in points.iter().enumerate().take(end).skip(start + 1) {
            let d = if len != 0.0 { ((bx - ax) * (ay - py) - (ax - px) * (by - ay)).abs() / len } else { hypot2(px - ax, py - ay) };
            if d > worst { worst = d; index = i; }
        }
        if worst > tolerance {
            keep[index] = true;
            stack.push((index, end));
            stack.push((start, index));
        }
    }
    points.iter().enumerate().filter_map(|(i, &p)| keep[i].then_some(p)).collect()
}

pub fn normalized_stroke_signature(normalized: &[Stroke]) -> String {
    let mut out = String::new();
    for (si, s) in normalized.iter().enumerate() {
        if si > 0 { out.push('|'); }
        for (pi, &[x, y]) in s.iter().enumerate() {
            if pi > 0 { out.push(';'); }
            let _ = write!(out, "{},{}", js_round_i64(x), js_round_i64(y));
        }
    }
    out
}
