//! Zero-import `wasm32-unknown-unknown` compute engine for Sinosphere Sans Cloudflare Workers.

use serde::Deserialize;
use serde_json::Value;
use sinosphere_core::averaging::{
    apply_drawing_to_glyph, recompute_glyph_from_drawings, ApplyDrawingOptions, GlyphMetaInput,
    GlyphState, RawDrawingRecord, RecomputeOptions,
};
use sinosphere_core::font::{
    build_true_type_font, build_true_type_font_from_bin, encode_streaming_glyph_with_box, EmBox,
    FontBuildOptions, FontGlyphEntry,
};
use sinosphere_core::geometry::Stroke;
use sinosphere_core::meta_codec::{decode_k1_drawing_meta, encode_k1_drawing_meta, DrawingMeta};
use sinosphere_core::og_png::{
    render_letter_og_png as core_render_letter_og_png, render_run_og_png as core_render_run_og_png,
    LetterOgPngInput, RunOgPngInput,
};
use sinosphere_core::stroke_codec::{
    decode_s2_tenths, decode_strokes_bytes_for_export, encode_s2_strokes,
    format_tenths_strokes_json, is_s2_blob,
};
use std::cell::RefCell;

thread_local! {
    static RESULT_BUF: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static ERROR_BUF: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn finish_result(res: Result<Vec<u8>, String>) -> i32 {
    match res {
        Ok(bytes) => {
            RESULT_BUF.with(|b| *b.borrow_mut() = bytes);
            ERROR_BUF.with(|b| b.borrow_mut().clear());
            1
        }
        Err(msg) => {
            RESULT_BUF.with(|b| b.borrow_mut().clear());
            ERROR_BUF.with(|b| *b.borrow_mut() = msg.into_bytes());
            0
        }
    }
}

unsafe fn input_slice<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if len == 0 || ptr.is_null() { &[] } else { std::slice::from_raw_parts(ptr, len) }
}

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

/// # Safety
/// `ptr` and `len` must match a previous `alloc(len)` call.
#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    if !ptr.is_null() && len > 0 { drop(Vec::from_raw_parts(ptr, 0, len)); }
}

#[no_mangle]
pub extern "C" fn result_ptr() -> *const u8 { RESULT_BUF.with(|b| b.borrow().as_ptr()) }
#[no_mangle]
pub extern "C" fn result_len() -> usize { RESULT_BUF.with(|b| b.borrow().len()) }
#[no_mangle]
pub extern "C" fn error_ptr() -> *const u8 { ERROR_BUF.with(|b| b.borrow().as_ptr()) }
#[no_mangle]
pub extern "C" fn error_len() -> usize { ERROR_BUF.with(|b| b.borrow().len()) }

/// Input: UTF-8 JSON `Stroke[]`. Output: `'S2'` binary bytes.
/// # Safety
/// `ptr..ptr+len` must be valid readable memory.
#[no_mangle]
pub unsafe extern "C" fn encode_strokes_s2(ptr: *const u8, len: usize) -> i32 {
    let bytes = input_slice(ptr, len);
    finish_result(
        serde_json::from_slice::<Vec<Stroke>>(bytes)
            .map(|strokes| encode_s2_strokes(&strokes))
            .map_err(|e| format!("encode_strokes_s2 JSON error: {e}")),
    )
}

/// Input: `'S2'` binary bytes (or legacy JSON bytes). Output: canonical UTF-8 JSON `Stroke[]`.
/// # Safety
/// `ptr..ptr+len` must be valid readable memory.
#[no_mangle]
pub unsafe extern "C" fn decode_strokes_s2(ptr: *const u8, len: usize) -> i32 {
    let bytes = input_slice(ptr, len);
    finish_result(if is_s2_blob(bytes) {
        decode_s2_tenths(bytes)
            .map(|t| format_tenths_strokes_json(&t).into_bytes())
            .map_err(|e| format!("decode_strokes_s2 error: {e}"))
    } else {
        decode_strokes_bytes_for_export(bytes)
            .map(|exp| exp.canonical_json.into_bytes())
            .map_err(|e| format!("decode_strokes_s2 error: {e}"))
    })
}

/// Input: UTF-8 JSON `DrawingMeta`. Output: `'K1'` binary bytes.
/// # Safety
/// `ptr..ptr+len` must be valid readable memory.
#[no_mangle]
pub unsafe extern "C" fn encode_meta_k1(ptr: *const u8, len: usize) -> i32 {
    let bytes = input_slice(ptr, len);
    finish_result(
        serde_json::from_slice::<DrawingMeta>(bytes)
            .map(|meta| encode_k1_drawing_meta(&meta))
            .map_err(|e| format!("encode_meta_k1 JSON error: {e}")),
    )
}

/// Input: `'K1'` binary bytes. Output: UTF-8 JSON `DrawingMeta`.
/// # Safety
/// `ptr..ptr+len` must be valid readable memory.
#[no_mangle]
pub unsafe extern "C" fn decode_meta_k1(ptr: *const u8, len: usize) -> i32 {
    let bytes = input_slice(ptr, len);
    finish_result(
        decode_k1_drawing_meta(bytes)
            .map_err(|e| format!("decode_meta_k1 error: {e}"))
            .and_then(|m| serde_json::to_vec(&m).map_err(|e| e.to_string())),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecomputeReq {
    #[serde(default)]
    meta: Option<GlyphMetaInput>,
    #[serde(default)]
    raw_drawings: Vec<RawDrawingRecord>,
    #[serde(default)]
    opts: RecomputeOptions,
}

/// Input: JSON `{ meta, rawDrawings, opts }`. Output: JSON `RecomputedGlyphState`.
/// # Safety
/// `ptr..ptr+len` must be valid readable memory.
#[no_mangle]
pub unsafe extern "C" fn recompute_glyph_json(ptr: *const u8, len: usize) -> i32 {
    let bytes = input_slice(ptr, len);
    finish_result(
        serde_json::from_slice::<RecomputeReq>(bytes)
            .map_err(|e| format!("recompute_glyph_json parse error: {e}"))
            .and_then(|req| {
                let out = recompute_glyph_from_drawings(req.meta.as_ref(), &req.raw_drawings, &req.opts);
                serde_json::to_vec(&out).map_err(|e| e.to_string())
            }),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApplyReq {
    state: GlyphState,
    raw_strokes: Value,
    #[serde(default)]
    opts: ApplyDrawingOptions,
}

/// Input: JSON `{ state, rawStrokes, opts }`. Output: JSON `ApplyDrawingResult`.
/// # Safety
/// `ptr..ptr+len` must be valid readable memory.
#[no_mangle]
pub unsafe extern "C" fn apply_drawing_json(ptr: *const u8, len: usize) -> i32 {
    let bytes = input_slice(ptr, len);
    finish_result(
        serde_json::from_slice::<ApplyReq>(bytes)
            .map_err(|e| format!("apply_drawing_json parse error: {e}"))
            .and_then(|req| {
                let out = apply_drawing_to_glyph(&req.state, &req.raw_strokes, &req.opts);
                serde_json::to_vec(&out).map_err(|e| e.to_string())
            }),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BuildTtfReq {
    #[serde(default)]
    entries: Vec<FontGlyphEntry>,
    #[serde(default)]
    opts: FontBuildOptions,
}

/// Input: JSON `{ entries, opts }`. Output: raw binary `.ttf` bytes.
/// # Safety
/// `ptr..ptr+len` must be valid readable memory.
#[no_mangle]
pub unsafe extern "C" fn build_ttf_from_json(ptr: *const u8, len: usize) -> i32 {
    let bytes = input_slice(ptr, len);
    finish_result(
        serde_json::from_slice::<BuildTtfReq>(bytes)
            .map_err(|e| format!("build_ttf_from_json parse error: {e}"))
            .and_then(|req| build_true_type_font(&req.entries, &req.opts)),
    )
}

/// Input: Compact binary glyph payload `[optsJsonLen:u32][optsJson][entries...]`. Output: raw `.ttf` bytes.
/// # Safety
/// `ptr..ptr+len` must be valid readable memory.
#[no_mangle]
pub unsafe extern "C" fn build_ttf_from_bin(ptr: *const u8, len: usize) -> i32 {
    let bytes = input_slice(ptr, len);
    finish_result(build_true_type_font_from_bin(bytes))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StreamingGlyphReq {
    cp: u32,
    strokes: Vec<Stroke>,
    #[serde(default)]
    simplify_tol: Option<f64>,
    #[serde(default)]
    crowd_raw_bbox: Option<EmBox>,
    #[serde(default)]
    k1_count: Option<f64>,
}

/// Input: JSON `{ cp, strokes, simplifyTol?, crowdRawBbox?, k1Count? }`. Output: 17-byte LE metrics header + raw `glyf` bytes.
/// # Safety
/// `ptr..ptr+len` must be valid readable memory.
#[no_mangle]
pub unsafe extern "C" fn encode_streaming_glyph_bin(ptr: *const u8, len: usize) -> i32 {
    let bytes = input_slice(ptr, len);
    finish_result(
        serde_json::from_slice::<StreamingGlyphReq>(bytes)
            .map_err(|e| format!("encode_streaming_glyph_bin parse error: {e}"))
            .map(|req| {
                let r = encode_streaming_glyph_with_box(
                    req.cp,
                    &req.strokes,
                    req.simplify_tol,
                    req.crowd_raw_bbox,
                    req.k1_count.unwrap_or(0.0),
                );
                let mut out = Vec::with_capacity(17 + r.glyf_bytes.len());
                out.push(u8::from(r.empty));
                out.extend_from_slice(&r.x_min.to_le_bytes());
                out.extend_from_slice(&r.y_min.to_le_bytes());
                out.extend_from_slice(&r.x_max.to_le_bytes());
                out.extend_from_slice(&r.y_max.to_le_bytes());
                out.extend_from_slice(&r.num_points.to_le_bytes());
                out.extend_from_slice(&r.num_contours.to_le_bytes());
                out.extend_from_slice(&r.advance_width.to_le_bytes());
                out.extend_from_slice(&r.lsb.to_le_bytes());
                out.extend_from_slice(&r.glyf_bytes);
                out
            }),
    )
}

/// Input: JSON `RunOgPngInput`. Output: raw 1200×630 RGB PNG bytes.
/// # Safety
/// `ptr..ptr+len` must be valid readable memory.
#[no_mangle]
pub unsafe extern "C" fn render_run_og_png(ptr: *const u8, len: usize) -> i32 {
    let bytes = input_slice(ptr, len);
    finish_result(
        serde_json::from_slice::<RunOgPngInput>(bytes)
            .map_err(|e| format!("render_run_og_png parse error: {e}"))
            .map(|req| core_render_run_og_png(&req)),
    )
}

/// Input: JSON `LetterOgPngInput`. Output: raw 1200×630 RGB PNG bytes.
/// # Safety
/// `ptr..ptr+len` must be valid readable memory.
#[no_mangle]
pub unsafe extern "C" fn render_letter_og_png(ptr: *const u8, len: usize) -> i32 {
    let bytes = input_slice(ptr, len);
    finish_result(
        serde_json::from_slice::<LetterOgPngInput>(bytes)
            .map_err(|e| format!("render_letter_og_png parse error: {e}"))
            .map(|req| core_render_letter_og_png(&req)),
    )
}
