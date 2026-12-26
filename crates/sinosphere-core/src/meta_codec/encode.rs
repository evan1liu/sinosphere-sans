//! `'K1'` binary encoder & TypeScript-parity JSON `DrawingMeta` conversions.

use super::{
    decode_k1_raw, DRAWING_META_MAGIC_0, DRAWING_META_MAGIC_1, FLAG_CANVAS, FLAG_COUNTRY,
    FLAG_DURATION, FLAG_EDITS, FLAG_PRESSURE, FLAG_RAW_BBOX, FLAG_TILT, FLAG_TIMING, LANGS,
    OS_LIST, POINTERS, RLE_SHORT_MAX, SURFACES,
};
use crate::binary::{ByteWriter, CodecError};
use crate::stroke_codec::q10;
use serde::{Deserialize, Serialize};

const MAX_DUR: i64 = 600_000;
const MAX_DT: i64 = 60_000;

fn default_unknown() -> String { "unknown".to_string() }

/// TypeScript-parity JSON model matching `StrokeTimingMeta` in `drawingMetaCodec.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StrokeTimingMeta {
    #[serde(default)]
    pub gap_ms: i64,
    #[serde(default)]
    pub dt: Vec<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pressure: Option<Vec<i64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tilt_x: Option<Vec<i64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tilt_y: Option<Vec<i64>>,
}

/// TypeScript-parity JSON model matching `DrawingMeta` in `drawingMetaCodec.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawingMeta {
    #[serde(default = "default_unknown")]
    pub pointer_type: String,
    #[serde(default = "default_unknown")]
    pub surface: String,
    #[serde(default)]
    pub raw_bbox: Option<[f64; 4]>,
    #[serde(default)]
    pub canvas_css_w: i64,
    #[serde(default)]
    pub dpr10: i64,
    #[serde(default)]
    pub draw_duration_ms: i64,
    #[serde(default)]
    pub undo_count: i64,
    #[serde(default)]
    pub clear_count: i64,
    #[serde(default)]
    pub cf_country: String,
    #[serde(default = "default_unknown")]
    pub ui_lang: String,
    #[serde(default = "default_unknown")]
    pub os_family: String,
    #[serde(default)]
    pub strokes_timing: Vec<StrokeTimingMeta>,
}

#[inline]
pub(crate) fn lookup_index(list: &[&str], value: &str) -> u8 {
    list.iter().position(|&v| v == value).unwrap_or(0) as u8
}

pub(crate) fn normalize_cf_country(v: &str) -> Option<[u8; 2]> {
    let b = v.trim().as_bytes();
    if b.len() == 2 && b[0].is_ascii_alphabetic() && b[1].is_ascii_alphabetic() {
        Some([b[0].to_ascii_uppercase(), b[1].to_ascii_uppercase()])
    } else {
        None
    }
}

fn write_signed_rle(w: &mut ByteWriter, deltas: &[i32]) {
    let mut i = 0;
    while i < deltas.len() {
        let d = deltas[i];
        if d == 0 {
            let mut run = 1usize;
            while i + run < deltas.len() && deltas[i + run] == 0 { run += 1; }
            if run <= RLE_SHORT_MAX as usize {
                w.var_uint((run - 1) as u32);
            } else {
                w.var_uint(RLE_SHORT_MAX);
                w.var_uint((run - RLE_SHORT_MAX as usize - 1) as u32);
            }
            i += run;
        } else {
            w.var_uint((((d << 1) ^ (d >> 31)) as u32) + RLE_SHORT_MAX);
            i += 1;
        }
    }
}

pub(crate) fn write_delta1_rle(w: &mut ByteWriter, values: &[i32]) {
    if values.is_empty() { return; }
    w.var_sint(values[0]);
    if values.len() == 1 { return; }
    let d: Vec<i32> = (1..values.len()).map(|i| values[i].wrapping_sub(values[i - 1])).collect();
    write_signed_rle(w, &d);
}

pub(crate) fn write_delta2_rle(w: &mut ByteWriter, values: &[i32]) {
    if values.is_empty() { return; }
    let p0 = values[0];
    w.var_sint(p0);
    if values.len() == 1 { return; }
    let p1 = values[1];
    w.var_sint(p1.wrapping_sub(p0));
    if values.len() == 2 { return; }
    let mut d = Vec::with_capacity(values.len() - 2);
    let (mut a, mut b) = (p0, p1);
    for &c in &values[2..] {
        d.push(c.wrapping_sub(b.wrapping_mul(2).wrapping_sub(a)));
        a = b;
        b = c;
    }
    write_signed_rle(w, &d);
}

pub(crate) fn write_mask(w: &mut ByteWriter, flags: &[bool]) {
    for b in 0..((flags.len() + 7) >> 3) {
        let mut m = 0u8;
        for bit in 0..8 {
            let idx = (b << 3) + bit;
            if idx < flags.len() && flags[idx] { m |= 1u8 << bit; }
        }
        w.byte(m);
    }
}

/// Encode `DrawingMeta` to `'K1'` binary format matching `encodeDrawingMeta` bit-for-bit.
pub fn encode_k1_drawing_meta(meta: &DrawingMeta) -> Vec<u8> {
    let timing = &meta.strokes_timing;
    let valid_bbox = meta.raw_bbox.filter(|b| b.iter().all(|v| v.is_finite()));
    let css_w = meta.canvas_css_w.clamp(0, 65_535) as u16;
    let dpr10 = meta.dpr10.clamp(0, 255) as u8;
    let dur = meta.draw_duration_ms.clamp(0, MAX_DUR) as u32;
    let undo = meta.undo_count.clamp(0, 255) as u32;
    let clear = meta.clear_count.clamp(0, 255) as u32;
    let country = normalize_cf_country(&meta.cf_country);

    let p_mask: Vec<bool> = timing.iter().map(|st| !st.dt.is_empty() && st.pressure.as_ref().is_some_and(|p| p.len() == st.dt.len())).collect();
    let t_mask: Vec<bool> = timing.iter().map(|st| !st.dt.is_empty() && st.tilt_x.as_ref().is_some_and(|tx| tx.len() == st.dt.len()) && st.tilt_y.as_ref().is_some_and(|ty| ty.len() == st.dt.len())).collect();
    let has_p = p_mask.iter().any(|&v| v);
    let has_t = t_mask.iter().any(|&v| v);

    let flags = (if valid_bbox.is_some() { FLAG_RAW_BBOX } else { 0 })
        | (if css_w > 0 || dpr10 > 0 { FLAG_CANVAS } else { 0 })
        | (if dur > 0 { FLAG_DURATION } else { 0 })
        | (if country.is_some() { FLAG_COUNTRY } else { 0 })
        | (if !timing.is_empty() { FLAG_TIMING } else { 0 })
        | (if has_p { FLAG_PRESSURE } else { 0 })
        | (if has_t { FLAG_TILT } else { 0 })
        | (if undo > 0 || clear > 0 { FLAG_EDITS } else { 0 });

    let est: usize = 32 + timing.iter().map(|st| 4 + st.dt.len() * (1 + usize::from(has_p) + usize::from(has_t))).sum::<usize>();
    let mut w = ByteWriter::with_capacity(est);
    w.byte(DRAWING_META_MAGIC_0);
    w.byte(DRAWING_META_MAGIC_1);
    w.byte(flags);
    let p0 = (lookup_index(&POINTERS, &meta.pointer_type) & 3)
        | ((lookup_index(&SURFACES, &meta.surface) & 3) << 2)
        | ((lookup_index(&LANGS, &meta.ui_lang) & 15) << 4);
    w.byte(p0);
    w.byte(lookup_index(&OS_LIST, &meta.os_family) & 15);

    if let Some(b) = valid_bbox {
        let (qx0, qy0) = (q10(b[0].min(b[2])), q10(b[1].min(b[3])));
        w.var_sint(qx0);
        w.var_sint(qy0);
        w.var_uint(q10(b[0].max(b[2])).wrapping_sub(qx0) as u32);
        w.var_uint(q10(b[1].max(b[3])).wrapping_sub(qy0) as u32);
    }
    if flags & FLAG_CANVAS != 0 { w.u16_le(css_w); w.byte(dpr10); }
    if flags & FLAG_DURATION != 0 { w.var_uint(dur); }
    if flags & FLAG_EDITS != 0 { w.var_uint(undo); w.var_uint(clear); }
    if let Some([c0, c1]) = country { w.byte(c0); w.byte(c1); }
    if flags & FLAG_TIMING != 0 {
        w.var_uint(timing.len() as u32);
        for st in timing {
            w.var_uint(st.gap_ms.clamp(0, MAX_DUR) as u32);
            w.var_uint(st.dt.len() as u32);
            for &dt_val in st.dt.iter().skip(1) { w.var_uint(dt_val.clamp(0, MAX_DT) as u32); }
        }
        if has_p {
            write_mask(&mut w, &p_mask);
            for (s, st) in timing.iter().enumerate() {
                if p_mask[s] {
                    let vals: Vec<i32> = st.pressure.as_ref().unwrap().iter().map(|&v| v.clamp(0, 1000) as i32).collect();
                    write_delta2_rle(&mut w, &vals);
                }
            }
        }
        if has_t {
            write_mask(&mut w, &t_mask);
            for (s, st) in timing.iter().enumerate() {
                if t_mask[s] {
                    let tx: Vec<i32> = st.tilt_x.as_ref().unwrap().iter().map(|&v| v.clamp(-90, 90) as i32).collect();
                    let ty: Vec<i32> = st.tilt_y.as_ref().unwrap().iter().map(|&v| v.clamp(-90, 90) as i32).collect();
                    write_delta1_rle(&mut w, &tx);
                    write_delta1_rle(&mut w, &ty);
                }
            }
        }
    }
    w.finish()
}

/// Decode `'K1'` binary blob into TypeScript-compatible `DrawingMeta`.
pub fn decode_k1_drawing_meta(bytes: &[u8]) -> Result<DrawingMeta, CodecError> {
    let raw = decode_k1_raw(bytes)?;
    let from_q10 = |q: i64| if q == 0 { 0.0 } else { (q as f64) / 10.0 };
    Ok(DrawingMeta {
        pointer_type: raw.pointer_type,
        surface: raw.surface,
        raw_bbox: raw.raw_bbox.map(|b| [from_q10(b[0]), from_q10(b[1]), from_q10(b[2]), from_q10(b[3])]),
        canvas_css_w: raw.canvas_css_w as i64,
        dpr10: raw.dpr10 as i64,
        draw_duration_ms: raw.draw_duration_ms.unwrap_or(0) as i64,
        undo_count: raw.undo_count as i64,
        clear_count: raw.clear_count as i64,
        cf_country: raw.cf_country.unwrap_or_default(),
        ui_lang: raw.ui_lang,
        os_family: raw.os_family,
        strokes_timing: raw.strokes_timing.into_iter().map(|st| StrokeTimingMeta {
            gap_ms: st.gap_ms as i64,
            dt: st.dt.into_iter().map(|v| v as i64).collect(),
            pressure: st.pressure.map(|v| v.into_iter().map(|x| x as i64).collect()),
            tilt_x: st.tilt_x.map(|v| v.into_iter().map(|x| x as i64).collect()),
            tilt_y: st.tilt_y.map(|v| v.into_iter().map(|x| x as i64).collect()),
        }).collect(),
    })
}
