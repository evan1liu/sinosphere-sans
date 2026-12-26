//! Tight-v2 Optical Metrics, OS/2 Unicode Ranges & CJK Compatibility Aliasing (`fontBuilder.ts`).

use super::cjk_compat::{BMP_CJK_COMPAT, SUPP_CJK_COMPAT};
use super::outline::{expand_strokes_to_contours, DEFAULT_HALF_WIDTH, FONT_ASCENDER, FONT_DESCENDER, FONT_UNITS_PER_EM};
use super::sfnt_tables::MappedGlyph;
use super::stroke_path::adaptive_stroke_width;
use crate::binary::{js_round, js_round_i32};
use crate::geometry::Stroke;
use std::collections::HashMap;

pub struct OpticalMetricsPolicy {
    pub side_bearing: f64,
    pub min_side_bearing: f64,
    pub min_advance: f64,
    pub max_advance: f64,
    pub target_scale: f64,
}

#[inline]
fn is_narrow(cp: u32) -> bool {
    cp == 0x0020 || cp == 0x00a0 || cp == 0x00b7 || (0x0021..=0x007e).contains(&cp) || (0xff61..=0xffdc).contains(&cp)
}

#[inline]
fn is_kana(cp: u32) -> bool { (0x3040..=0x30ff).contains(&cp) || (0x31f0..=0x31ff).contains(&cp) }

#[inline]
fn is_cjk_punct(cp: u32) -> bool {
    (0x02c7..=0x02d9).contains(&cp)
        || ((0x3001..=0x303f).contains(&cp) && cp != 0x3005 && cp != 0x3006)
        || (0x2010..=0x203f).contains(&cp)
        || (0xff01..=0xff60).contains(&cp)
}

pub fn default_advance_width(cp: u32, upm: i32) -> i32 {
    if cp == 0x0020 || cp == 0x00a0 { return js_round_i32(upm as f64 * 0.40); }
    if cp == 0x3000 { return js_round_i32(upm as f64 * 0.84); }
    if is_narrow(cp) { js_round_i32(upm as f64 * 0.5) } else { upm }
}

pub fn get_optical_metrics_policy(cp: u32, upm: i32) -> OpticalMetricsPolicy {
    let sf = upm as f64 / 1000.0;
    if is_narrow(cp) {
        OpticalMetricsPolicy { side_bearing: 46.0 * sf, min_side_bearing: 34.0 * sf, min_advance: 260.0 * sf, max_advance: 660.0 * sf, target_scale: 1.10 }
    } else if is_cjk_punct(cp) {
        OpticalMetricsPolicy { side_bearing: 54.0 * sf, min_side_bearing: 40.0 * sf, min_advance: 380.0 * sf, max_advance: 880.0 * sf, target_scale: 1.10 }
    } else if is_kana(cp) {
        OpticalMetricsPolicy { side_bearing: 48.0 * sf, min_side_bearing: 38.0 * sf, min_advance: 500.0 * sf, max_advance: 880.0 * sf, target_scale: 1.11 }
    } else {
        OpticalMetricsPolicy { side_bearing: 52.0 * sf, min_side_bearing: 42.0 * sf, min_advance: 620.0 * sf, max_advance: 920.0 * sf, target_scale: 1.11 }
    }
}

pub fn expand_glyph_strokes(strokes: &[Stroke], base_half_width: f64, ascender: f64) -> Vec<Stroke> {
    let sc = strokes.iter().filter(|s| !s.is_empty()).count();
    if sc == 0 { return Vec::new(); }
    let hw = if base_half_width.is_finite() { base_half_width } else { DEFAULT_HALF_WIDTH };
    expand_strokes_to_contours(strokes, adaptive_stroke_width(hw, sc), ascender)
}

pub fn apply_optical_metrics(contours: &[Stroke], cp: u32, upm: i32, ascender: i32, descender: i32) -> (Vec<Stroke>, i32) {
    if contours.is_empty() { return (Vec::new(), default_advance_width(cp, upm)); }
    let (mut raw_x_min, mut raw_y_min, mut raw_x_max, mut raw_y_max) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    let mut total_pts = 0usize;
    for ct in contours {
        for &[x, y] in ct {
            if x < raw_x_min { raw_x_min = x; }
            if x > raw_x_max { raw_x_max = x; }
            if y < raw_y_min { raw_y_min = y; }
            if y > raw_y_max { raw_y_max = y; }
            total_pts += 1;
        }
    }
    if total_pts == 0 || !raw_x_min.is_finite() { return (Vec::new(), default_advance_width(cp, upm)); }

    let sf = upm as f64 / 1000.0;
    let policy = get_optical_metrics_policy(cp, upm);
    let cy = ascender as f64 - upm as f64 * 0.5;
    let pad_y = js_round(24.0 * sf);
    let (max_y, min_y) = (ascender as f64 - pad_y, descender as f64 + pad_y);

    let scale_up = if raw_y_max > cy { (max_y - cy) / (raw_y_max - cy) } else { f64::INFINITY };
    let scale_dn = if raw_y_min < cy { (cy - min_y) / (cy - raw_y_min) } else { f64::INFINITY };
    let raw_w = (raw_x_max - raw_x_min).max(0.0);
    let max_ink_w = (policy.max_advance - 2.0 * policy.min_side_bearing).max(1.0);
    let scale_x = if raw_w > 0.0 { max_ink_w / raw_w } else { policy.target_scale };

    let mut eff = policy.target_scale.min(scale_up).min(scale_dn).min(scale_x);
    if !eff.is_finite() || eff <= 0.0 { eff = 1.0; } else if eff < 0.2 { eff = 0.2; }

    let scaled_w = raw_w * eff;
    let eff_min_adv = if raw_w < 260.0 * sf && policy.min_advance > 520.0 * sf { js_round(520.0 * sf) } else { js_round(policy.min_advance) };
    let raw_adv = js_round(scaled_w + 2.0 * policy.side_bearing);
    let advance_width = raw_adv.min(js_round(policy.max_advance)).max(eff_min_adv) as i32;
    let target_lsb = js_round((advance_width as f64 - scaled_w) * 0.5);

    let transformed: Vec<Stroke> = contours.iter().map(|ct| {
        ct.iter().map(|&[x, y]| [js_round((x - raw_x_min) * eff + target_lsb), js_round(cy + (y - cy) * eff)]).collect()
    }).collect();
    (transformed, advance_width)
}

pub fn record_unicode_range(cp: u32, ur: &mut [u32; 4], cp1: &mut u32) {
    let mut set = |bit: u32| { ur[(bit >> 5) as usize] |= 1u32 << (bit & 31); };
    if cp > 0xffff { set(57); }
    if cp <= 0x007f { set(0); }
    else if cp <= 0x00ff { set(1); }
    else if (0x1100..=0x11ff).contains(&cp) || (0xa960..=0xa97f).contains(&cp) || (0xd7b0..=0xd7ff).contains(&cp) { set(28); *cp1 |= 1 << 19; }
    else if (0x2000..=0x206f).contains(&cp) { set(31); }
    else if (0x3000..=0x303f).contains(&cp) { set(48); }
    else if (0x3040..=0x309f).contains(&cp) { set(49); *cp1 |= 1 << 17; }
    else if (0x30a0..=0x30ff).contains(&cp) || (0x31f0..=0x31ff).contains(&cp) { set(50); *cp1 |= 1 << 17; }
    else if (0x3100..=0x312f).contains(&cp) || (0x31a0..=0x31bf).contains(&cp) { set(51); *cp1 |= 1 << 20; }
    else if (0x3130..=0x318f).contains(&cp) { set(52); *cp1 |= 1 << 19; }
    else if (0xac00..=0xd7af).contains(&cp) { set(56); *cp1 |= 1 << 19; }
    else if (0x2e80..=0x2eff).contains(&cp) || (0x2f00..=0x2fdf).contains(&cp) || (0x2ff0..=0x2fff).contains(&cp)
        || (0x3190..=0x319f).contains(&cp) || (0x31c0..=0x31ef).contains(&cp) || (0x3400..=0x4dbf).contains(&cp)
        || (0x4e00..=0x9fff).contains(&cp) || (0x20000..=0x2f7ff).contains(&cp) || (0x30000..=0x39fff).contains(&cp)
        || (0x3d000..=0x3fc3f).contains(&cp)
    {
        set(59); *cp1 |= (1 << 17) | (1 << 18) | (1 << 20);
    }
    else if (0xf900..=0xfaff).contains(&cp) || (0x2f800..=0x2fa1f).contains(&cp) { set(61); *cp1 |= (1 << 17) | (1 << 18) | (1 << 20); }
    else if (0xff00..=0xffef).contains(&cp) { set(68); }
    else if (0x4dc0..=0x4dff).contains(&cp) || (0x1d300..=0x1d35f).contains(&cp) { set(98); }
    else if (0x1d360..=0x1d37f).contains(&cp) { set(111); }
    else if (0x16fe0..=0x16fff).contains(&cp) { set(48); }
    else if (0x1aff0..=0x1b16f).contains(&cp) { set(49); *cp1 |= 1 << 17; }
}

pub fn add_cjk_compat_aliases(mapped: &mut Vec<MappedGlyph>, ur: &mut [u32; 4], cp1: &mut u32, part_id: Option<&str>) {
    let gid_by_cp: HashMap<u32, u16> = mapped.iter().map(|m| (m.cp, m.gid)).collect();
    match part_id {
        None | Some("regular") => {
            for &(cp16, canon) in BMP_CJK_COMPAT {
                let cp = cp16 as u32;
                if gid_by_cp.contains_key(&cp) { continue; }
                if let Some(&gid) = gid_by_cp.get(&canon) {
                    mapped.push(MappedGlyph { cp, gid });
                    record_unicode_range(cp, ur, cp1);
                }
            }
        }
        Some("ext-a") => {
            for &(cp, canon) in SUPP_CJK_COMPAT {
                if gid_by_cp.contains_key(&cp) { continue; }
                if let Some(&gid) = gid_by_cp.get(&canon) {
                    mapped.push(MappedGlyph { cp, gid });
                    record_unicode_range(cp, ur, cp1);
                }
            }
        }
        _ => return,
    }
    mapped.sort_by_key(|m| m.cp);
}

pub fn default_font_dims() -> (i32, i32, i32) { (FONT_UNITS_PER_EM, FONT_ASCENDER, FONT_DESCENDER) }
