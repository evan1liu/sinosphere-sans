//! Data-driven OpenType Reference Em-Box Prior -> Smooth Bayesian Blend into Live 'K1' Crowd rawBbox.
//! Exact 1:1 mirror of `src/lib/domain/glyphBox.ts`, embedding `src/lib/domain/refEmBoxData.json` at compile time.

use crate::binary::tenth;
use crate::geometry::Stroke;
use std::sync::OnceLock;

pub type EmBox = [f64; 4];

pub const DEFAULT_EM_BOX: EmBox = [130.0, 130.0, 870.0, 870.0];
pub const DEFAULT_PRIOR_WEIGHT: f64 = 5.0;

const BOX_PAD: f64 = 36.0;
const BOX_MAX_SPAN: f64 = 1000.0 - BOX_PAD * 2.0;
const FITBOX_MIN_SPAN: f64 = 260.0;
const MAX_PROJECTION_SCALE: f64 = 1.15;

const REF_EM_BOX_JSON: &str = include_str!("../../../../src/lib/domain/refEmBoxData.json");

static REF_EM_BOX_TABLE: OnceLock<Vec<(u32, EmBox)>> = OnceLock::new();

#[inline]
fn clamp_f64(v: f64, lo: f64, hi: f64) -> f64 {
    if v < lo { lo } else if v > hi { hi } else { v }
}

fn parse_ref_em_box_table() -> Vec<(u32, EmBox)> {
    let b = REF_EM_BOX_JSON.as_bytes();
    let n = b.len();
    let mut out = Vec::with_capacity(264);
    let mut i = 0usize;
    while i < n {
        if b[i] == b'"' && i + 3 < n && b[i + 1] == b'U' && b[i + 2] == b'+' {
            i += 3;
            let mut cp = 0u32;
            while i < n && b[i] != b'"' {
                let d = match b[i] {
                    b'0'..=b'9' => (b[i] - b'0') as u32,
                    b'A'..=b'F' => (b[i] - b'A' + 10) as u32,
                    b'a'..=b'f' => (b[i] - b'a' + 10) as u32,
                    _ => break,
                };
                cp = (cp << 4) | d;
                i += 1;
            }
            while i < n && b[i] != b'[' { i += 1; }
            if i < n { i += 1; }
            let mut vals = [0.0f64; 4];
            let mut ok = true;
            for slot in &mut vals {
                while i < n && (b[i] == b' ' || b[i] == b',' || b[i] == b'\n' || b[i] == b'\r') { i += 1; }
                let start = i;
                if i < n && b[i] == b'-' { i += 1; }
                while i < n && (b[i].is_ascii_digit() || b[i] == b'.') { i += 1; }
                match std::str::from_utf8(&b[start..i]).ok().and_then(|s| s.parse::<f64>().ok()) {
                    Some(v) => *slot = v,
                    None => { ok = false; break; }
                }
            }
            if ok && is_valid_em_box(vals) {
                out.push((cp, vals));
            }
        }
        i += 1;
    }
    out.sort_unstable_by_key(|&(cp, _)| cp);
    out
}

fn ref_table() -> &'static [(u32, EmBox)] {
    REF_EM_BOX_TABLE.get_or_init(parse_ref_em_box_table)
}

#[inline]
pub fn is_valid_em_box(b: EmBox) -> bool {
    let [x0, y0, x1, y1] = b;
    x0.is_finite() && y0.is_finite() && x1.is_finite() && y1.is_finite()
        && x1 >= x0 && y1 >= y0
        && x0 >= -200.0 && x1 <= 1200.0 && y0 >= -200.0 && y1 <= 1200.0
}

pub fn get_ref_em_box(cp: u32) -> Option<EmBox> {
    let table = ref_table();
    table.binary_search_by_key(&cp, |&(c, _)| c).ok().map(|idx| table[idx].1)
}

pub fn blend_em_box(
    ref_box: Option<EmBox>,
    crowd_raw_bbox: Option<EmBox>,
    k1_count: f64,
    prior_weight: f64,
) -> Option<EmBox> {
    let valid_ref = ref_box.filter(|&b| is_valid_em_box(b));
    let valid_crowd = crowd_raw_bbox.filter(|&b| is_valid_em_box(b));
    let n = if k1_count.is_finite() && k1_count > 0.0 { k1_count } else { 0.0 };
    let crowd = match valid_crowd {
        Some(c) if n > 0.0 => c,
        _ => return valid_ref,
    };

    let prior = valid_ref.unwrap_or(DEFAULT_EM_BOX);
    let pw = if prior_weight.is_finite() && prior_weight > 0.0 { prior_weight } else { DEFAULT_PRIOR_WEIGHT };
    let w_crowd = n / (n + pw);
    let w_prior = 1.0 - w_crowd;
    Some([
        tenth(prior[0] * w_prior + crowd[0] * w_crowd),
        tenth(prior[1] * w_prior + crowd[1] * w_crowd),
        tenth(prior[2] * w_prior + crowd[2] * w_crowd),
        tenth(prior[3] * w_prior + crowd[3] * w_crowd),
    ])
}

pub fn resolve_glyph_em_box(cp: u32, crowd_raw_bbox: Option<EmBox>, k1_count: f64) -> Option<EmBox> {
    blend_em_box(get_ref_em_box(cp), crowd_raw_bbox, k1_count, DEFAULT_PRIOR_WEIGHT)
}

pub fn project_strokes_to_em_box(strokes: &[Stroke], target_box: EmBox) -> Vec<Stroke> {
    if strokes.is_empty() || !is_valid_em_box(target_box) {
        return strokes.to_vec();
    }
    let (mut min_x, mut max_x, mut min_y, mut max_y) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
    for st in strokes {
        for &[x, y] in st {
            if !x.is_finite() || !y.is_finite() { continue; }
            if x < min_x { min_x = x; }
            if x > max_x { max_x = x; }
            if y < min_y { min_y = y; }
            if y > max_y { max_y = y; }
        }
    }
    if !min_x.is_finite() {
        return strokes.to_vec();
    }

    let src_w = (max_x - min_x).max(0.0);
    let src_h = (max_y - min_y).max(0.0);
    let src_cx = (min_x + max_x) * 0.5;
    let src_cy = (min_y + max_y) * 0.5;

    let target_w = (target_box[2] - target_box[0]).max(1.0);
    let target_h = (target_box[3] - target_box[1]).max(1.0);
    let target_cx = (target_box[0] + target_box[2]) * 0.5;
    let target_cy = (target_box[1] + target_box[3]) * 0.5;

    let src_major = src_w.max(src_h).max(FITBOX_MIN_SPAN);
    let target_major = target_w.max(target_h).max(1.0);
    let mut scale = MAX_PROJECTION_SCALE.min(target_major / src_major);

    if src_w * scale > BOX_MAX_SPAN { scale = scale.min(BOX_MAX_SPAN / src_w.max(1.0)); }
    if src_h * scale > BOX_MAX_SPAN { scale = scale.min(BOX_MAX_SPAN / src_h.max(1.0)); }

    let half_w = src_w * scale * 0.5;
    let half_h = src_h * scale * 0.5;
    let cx = clamp_f64(target_cx, BOX_PAD + half_w, 1000.0 - BOX_PAD - half_w);
    let cy = clamp_f64(target_cy, BOX_PAD + half_h, 1000.0 - BOX_PAD - half_h);

    strokes.iter().map(|st| {
        st.iter().map(|&[x, y]| [tenth(cx + (x - src_cx) * scale), tenth(cy + (y - src_cy) * scale)]).collect()
    }).collect()
}

pub fn em_box_optical_stroke_scale(target_box: Option<EmBox>) -> f64 {
    let Some(b) = target_box.filter(|&b| is_valid_em_box(b)) else { return 1.0; };
    let major = (b[2] - b[0]).max(b[3] - b[1]);
    if major >= 320.0 { 1.0 } else { clamp_f64(0.76 + 0.24 * (major / 320.0), 0.76, 1.0) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_embedded_ref_em_boxes_and_blends_smoothly() {
        assert!(ref_table().len() >= 200);
        assert!(get_ref_em_box(0x3063).is_some()); // っ
        assert!(get_ref_em_box(0x3087).is_some()); // ょ
        assert!(get_ref_em_box(0x02CA).is_some()); // ˊ
        assert!(get_ref_em_box(0x3002).is_some()); // 。
        assert!(get_ref_em_box(0x4E00).is_none()); // 一
        assert!(get_ref_em_box(0x611B).is_none()); // 愛

        let r = [200.0, 660.0, 380.0, 840.0];
        let c = [260.0, 620.0, 460.0, 820.0];
        assert_eq!(blend_em_box(Some(r), Some(c), 0.0, 5.0), Some(r));
        assert_eq!(blend_em_box(Some(r), Some(c), 5.0, 5.0), Some([230.0, 640.0, 420.0, 830.0]));
        assert!(em_box_optical_stroke_scale(get_ref_em_box(0x3002)) < 1.0);
        assert_eq!(em_box_optical_stroke_scale(get_ref_em_box(0x3063)), 1.0);
    }
}
