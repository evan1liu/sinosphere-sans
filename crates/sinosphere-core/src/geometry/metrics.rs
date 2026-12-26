//! Scribble Geometry Analysis, Tangent Alignment, Ink Share & 16×16 Ink Grid Similarity.

use super::{fit_box, resample, stroke_length, Point, Stroke, DOT_LEN};
use crate::binary::hypot2;

const MIN_TANGENT_LEN: f64 = 95.0;
const SHORT_STROKE_TANGENT_MAX_LEN: f64 = 225.0;
const GRID_SIZE: usize = 16;
const GRID_MIN: f64 = 110.0;
const GRID_SPAN: f64 = 780.0;
const GEOM_STEP: f64 = 24.0;
const SHARP_TURN_RAD: f64 = 1.75;
const SCRIBBLE_MAX_SHARP: usize = 5;
const SCRIBBLE_COMBO_DEG: f64 = 1150.0;
const SCRIBBLE_COMBO_SHARP: usize = 3;
const SCRIBBLE_MAX_DEG: f64 = 1450.0;
const SCRIBBLE_MULTI_MIN_STROKES: usize = 4;
const SCRIBBLE_MULTI_AVG_DEG: f64 = 360.0;
const SCRIBBLE_MULTI_TOTAL_SHARP: usize = 6;
const SCRIBBLE_MULTI_STROKE_MIN_K: usize = 3;
const SCRIBBLE_MULTI_STROKE_SHARP: usize = 4;
const SCRIBBLE_MULTI_STROKE_DEG: f64 = 820.0;

#[derive(Debug, Clone, Copy, Default)]
pub struct PerStrokeGeometry {
    pub len: f64,
    pub turn_deg: f64,
    pub sharp_turns: usize,
}

#[derive(Debug, Clone, Default)]
pub struct NormalizedGeometrySummary {
    pub max_len: f64,
    pub max_deg: f64,
    pub max_sharp: usize,
    pub total_sharp: usize,
    pub avg_deg: f64,
    pub scribble_score: f64,
    pub per_stroke: Vec<PerStrokeGeometry>,
}

pub fn is_scribble_geometry(geom: &NormalizedGeometrySummary, stroke_count: usize) -> bool {
    if stroke_count >= SCRIBBLE_MULTI_MIN_STROKES
        && geom.avg_deg > SCRIBBLE_MULTI_AVG_DEG
        && geom.total_sharp >= SCRIBBLE_MULTI_TOTAL_SHARP
    {
        return true;
    }
    for s in &geom.per_stroke {
        if s.sharp_turns >= SCRIBBLE_MAX_SHARP
            || (s.turn_deg > SCRIBBLE_COMBO_DEG && s.sharp_turns >= SCRIBBLE_COMBO_SHARP)
            || s.turn_deg > SCRIBBLE_MAX_DEG
            || (stroke_count >= SCRIBBLE_MULTI_STROKE_MIN_K
                && s.sharp_turns >= SCRIBBLE_MULTI_STROKE_SHARP
                && s.turn_deg > SCRIBBLE_MULTI_STROKE_DEG)
        {
            return true;
        }
    }
    false
}

fn measure_normalized_stroke(stroke: &[Point]) -> PerStrokeGeometry {
    if stroke.len() < 2 { return PerStrokeGeometry::default(); }
    let len = stroke_length(stroke);
    let mut pts = Vec::with_capacity(stroke.len());
    pts.push(stroke[0]);
    for &p in &stroke[1..] {
        let prev = *pts.last().unwrap();
        if hypot2(p[0] - prev[0], p[1] - prev[1]) >= GEOM_STEP { pts.push(p); }
    }
    let (mut turn_rad, mut sharp_turns) = (0.0, 0usize);
    for i in 1..pts.len().saturating_sub(1) {
        let (ax, ay) = (pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        let (bx, by) = (pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
        let (la, lb) = (hypot2(ax, ay), hypot2(bx, by));
        if la < 1e-6 || lb < 1e-6 { continue; }
        let angle = ((ax * bx + ay * by) / (la * lb)).clamp(-1.0, 1.0).acos();
        turn_rad += angle;
        if angle > SHARP_TURN_RAD { sharp_turns += 1; }
    }
    PerStrokeGeometry { len, turn_deg: (turn_rad * 180.0) / std::f64::consts::PI, sharp_turns }
}

pub fn analyze_normalized_geometry(normalized: &[Stroke]) -> NormalizedGeometrySummary {
    if normalized.is_empty() { return NormalizedGeometrySummary::default(); }
    let (mut max_len, mut max_deg, mut max_sharp, mut total_sharp, mut sum_deg) = (0.0f64, 0.0f64, 0usize, 0usize, 0.0f64);
    let mut per_stroke = Vec::with_capacity(normalized.len());
    for s in normalized {
        let m = measure_normalized_stroke(s);
        if m.len > max_len { max_len = m.len; }
        if m.turn_deg > max_deg { max_deg = m.turn_deg; }
        if m.sharp_turns > max_sharp { max_sharp = m.sharp_turns; }
        total_sharp += m.sharp_turns;
        sum_deg += m.turn_deg;
        per_stroke.push(m);
    }
    let avg_deg = sum_deg / normalized.len() as f64;
    NormalizedGeometrySummary {
        max_len, max_deg, max_sharp, total_sharp, avg_deg,
        scribble_score: avg_deg + max_deg * 0.5 + (max_sharp as f64) * 90.0,
        per_stroke,
    }
}

pub fn analyze_stroke_geometry(strokes: &[Stroke]) -> NormalizedGeometrySummary {
    let valid: Vec<Stroke> = strokes.iter().filter(|s| !s.is_empty()).cloned().collect();
    if valid.is_empty() { return NormalizedGeometrySummary::default(); }
    analyze_normalized_geometry(&fit_box(&valid))
}

pub fn stroke_tangent_stats(a: &[Stroke], b: &[Stroke]) -> (f64, usize) {
    let (mut min_cos, mut measured) = (1.0f64, 0usize);
    for i in 0..a.len() {
        let (la, lb) = (stroke_length(&a[i]), stroke_length(&b[i]));
        if la.min(lb) < MIN_TANGENT_LEN || la.max(lb) < SHORT_STROKE_TANGENT_MAX_LEN { continue; }
        let (mut dot, mut na, mut nb) = (0.0f64, 0.0f64, 0.0f64);
        for p in 1..a[i].len() {
            let (ax, ay) = (a[i][p][0] - a[i][p - 1][0], a[i][p][1] - a[i][p - 1][1]);
            let (bx, by) = (b[i][p][0] - b[i][p - 1][0], b[i][p][1] - b[i][p - 1][1]);
            dot += ax * bx + ay * by;
            na += ax * ax + ay * ay;
            nb += bx * bx + by * by;
        }
        if na > 1.0 && nb > 1.0 {
            measured += 1;
            let c = dot / (na * nb).sqrt();
            if c < min_cos { min_cos = c; }
        }
    }
    (min_cos, measured)
}

#[inline]
pub fn min_stroke_tangent_cos(a: &[Stroke], b: &[Stroke]) -> f64 { stroke_tangent_stats(a, b).0 }

pub fn ink_share_diff(a: &[Stroke], b: &[Stroke]) -> f64 {
    let shares = |lines: &[Stroke]| -> Vec<f64> {
        let lens: Vec<f64> = lines.iter().map(|l| DOT_LEN.max(stroke_length(l))).collect();
        let sum: f64 = lens.iter().sum();
        let total = if sum == 0.0 { 1.0 } else { sum };
        lens.into_iter().map(|v| v / total).collect()
    };
    let (sa, sb) = (shares(a), shares(b));
    sa.iter().zip(sb.iter()).fold(0.0f64, |w, (&x, &y)| w.max((x - y).abs()))
}

pub fn build_ink_grid_unit(normalized: &[Stroke], already_resampled: bool) -> Option<[f32; 256]> {
    if normalized.is_empty() { return None; }
    let mut raw = [0.0f32; 256];
    for s in normalized {
        if s.is_empty() { continue; }
        let len = stroke_length(s);
        let owned;
        let pts: &[Point] = if already_resampled {
            s
        } else {
            let c = ((len / 20.0).ceil() as usize).clamp(8, 64);
            owned = resample(s, c);
            &owned
        };
        let w = DOT_LEN.max(len) / (pts.len() as f64);
        for &[px, py] in pts {
            let gx = (((px - GRID_MIN) / GRID_SPAN) * (GRID_SIZE as f64)).floor().clamp(0.0, 15.0) as usize;
            let gy = (((py - GRID_MIN) / GRID_SPAN) * (GRID_SIZE as f64)).floor().clamp(0.0, 15.0) as usize;
            raw[gy * GRID_SIZE + gx] = (raw[gy * GRID_SIZE + gx] as f64 + w) as f32;
        }
    }
    let mut tmp = [0.0f32; 256];
    for y in 0..GRID_SIZE {
        let row = y * GRID_SIZE;
        for x in 0..GRID_SIZE {
            let l = if x > 0 { raw[row + x - 1] as f64 } else { 0.0 };
            let r = if x < GRID_SIZE - 1 { raw[row + x + 1] as f64 } else { 0.0 };
            tmp[row + x] = (l + 2.0 * (raw[row + x] as f64) + r) as f32;
        }
    }
    let (mut out, mut norm_sq) = ([0.0f32; 256], 0.0f64);
    for y in 0..GRID_SIZE {
        let row = y * GRID_SIZE;
        for x in 0..GRID_SIZE {
            let u = if y > 0 { tmp[row - GRID_SIZE + x] as f64 } else { 0.0 };
            let d = if y < GRID_SIZE - 1 { tmp[row + GRID_SIZE + x] as f64 } else { 0.0 };
            let v = u + 2.0 * (tmp[row + x] as f64) + d;
            out[row + x] = v as f32;
            norm_sq += v * v;
        }
    }
    if norm_sq <= 0.0 { return None; }
    let inv = 1.0 / norm_sq.sqrt();
    for slot in &mut out { *slot = ((*slot as f64) * inv) as f32; }
    Some(out)
}

#[inline]
pub fn grid_dot(a: Option<&[f32; 256]>, b: Option<&[f32; 256]>) -> f64 {
    let (Some(a), Some(b)) = (a, b) else { return 0.0; };
    let mut dot = 0.0f64;
    for i in 0..256 { dot += (a[i] as f64) * (b[i] as f64); }
    dot.clamp(0.0, 1.0)
}

pub fn shape_similarity(a: &[Stroke], b: &[Stroke]) -> f64 {
    if a.is_empty() || b.is_empty() { return 0.0; }
    grid_dot(build_ink_grid_unit(&fit_box(a), false).as_ref(), build_ink_grid_unit(&fit_box(b), false).as_ref())
}
