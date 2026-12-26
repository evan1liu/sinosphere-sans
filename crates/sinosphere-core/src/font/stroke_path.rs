//! Angle-aware smooth ink path predicates & S-taper optical stroke width (`strokePath.ts`).

use crate::binary::hypot2;
use crate::geometry::Point;

pub fn adaptive_stroke_width(base_width: f64, stroke_count: usize) -> f64 {
    if !base_width.is_finite() || base_width <= 0.0 || stroke_count == 0 {
        return base_width;
    }
    let s_taper_norm_10 = (1.0 + (10.0_f64 / 40.0).powf(3.2)).powf(0.42);
    let k = (stroke_count.max(1)) as f64;
    let gentle = (32.0 / (k + 22.0)).powf(0.24);
    let tail = (1.0 + (k / 40.0).powf(3.2)).powf(-0.42) * s_taper_norm_10;
    base_width * (gentle * tail).max(0.32)
}

#[inline]
pub fn is_smooth_turn(prev: Point, cur: Point, next: Point) -> bool {
    let (ax, ay) = (cur[0] - prev[0], cur[1] - prev[1]);
    let (bx, by) = (next[0] - cur[0], next[1] - cur[1]);
    let (la, lb) = (hypot2(ax, ay), hypot2(bx, by));
    if la < 1e-4 || lb < 1e-4 { return false; }
    (ax * bx + ay * by) / (la * lb) >= 0.25
}

pub fn is_periodic_smooth(pts: &[Point]) -> bool {
    let n = pts.len();
    if n < 4 { return false; }
    let last = pts[n - 1];
    if hypot2(pts[0][0] - last[0], pts[0][1] - last[1]) > 1.5 { return false; }
    is_smooth_turn(pts[n - 2], pts[0], pts[1])
}
