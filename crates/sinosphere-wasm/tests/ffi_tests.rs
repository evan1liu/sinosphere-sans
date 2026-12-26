//! Integration tests verifying `sinosphere-wasm` linear-memory FFI entrypoints.

use sinosphere_wasm::{
    alloc, apply_drawing_json, build_ttf_from_json, dealloc, decode_meta_k1, decode_strokes_s2,
    encode_meta_k1, encode_streaming_glyph_bin, encode_strokes_s2, recompute_glyph_json,
    result_len, result_ptr,
};

fn call_ffi(f: unsafe extern "C" fn(*const u8, usize) -> i32, input: &[u8]) -> Vec<u8> {
    unsafe {
        let ptr = alloc(input.len());
        if !input.is_empty() {
            std::ptr::copy_nonoverlapping(input.as_ptr(), ptr, input.len());
        }
        let ok = f(ptr, input.len());
        dealloc(ptr, input.len());
        assert_eq!(ok, 1, "FFI call failed");
        let len = result_len();
        if len == 0 {
            Vec::new()
        } else {
            std::slice::from_raw_parts(result_ptr(), len).to_vec()
        }
    }
}

#[test]
fn wasm_ffi_entrypoints_round_trip() {
    let strokes_json = br#"[[[100.5,200],[500,500.2],[880,790.4]]]"#;
    let s2 = call_ffi(encode_strokes_s2, strokes_json);
    assert_eq!(&s2[..2], b"S2");
    assert_eq!(call_ffi(decode_strokes_s2, &s2), strokes_json);

    let meta_json = br#"{"pointerType":"pen","surface":"session","rawBbox":[10,20,900,800],"canvasCssW":400,"dpr10":20,"drawDurationMs":1200,"undoCount":1,"clearCount":0,"cfCountry":"TW","uiLang":"zh-TW","osFamily":"macos","strokesTiming":[]}"#;
    let k1 = call_ffi(encode_meta_k1, meta_json);
    assert_eq!(&k1[..2], b"K1");
    let decoded_meta: serde_json::Value = serde_json::from_slice(&call_ffi(decode_meta_k1, &k1)).unwrap();
    assert_eq!(decoded_meta["cfCountry"], "TW");

    let recompute_req = r#"{"meta":{"id":"U+4E00","char":"一"},"rawDrawings":[{"strokes":[[[150,500],[850,500]]],"region":"tw","createdAt":"2026-12-26T00:00:00Z"}],"opts":{}}"#.as_bytes();
    let recomputed: serde_json::Value = serde_json::from_slice(&call_ffi(recompute_glyph_json, recompute_req)).unwrap();
    assert_eq!(recomputed["strokeCount"], 1);
    assert_eq!(recomputed["algoVersion"], sinosphere_core::averaging::ALGO_VERSION);

    let apply_req = serde_json::json!({
        "state": {
            "glyphId": "U+4E00", "char": "一", "drawingCount": 0, "strokeCount": 0,
            "dominantGroupKey": null, "groups": {}, "meanStrokes": [], "consensusOrder": [],
            "dominantShare": 100, "orderVariants": {}, "orderTimeline": [], "algoVersion": sinosphere_core::averaging::ALGO_VERSION, "updatedAt": null
        },
        "rawStrokes": [[[150, 500], [850, 500]]],
        "opts": { "region": "jp", "nowIso": "2026-12-26T00:01:00Z" }
    });
    let applied: serde_json::Value = serde_json::from_slice(&call_ffi(apply_drawing_json, apply_req.to_string().as_bytes())).unwrap();
    assert_eq!(applied["accepted"], true);
    assert_eq!(applied["state"]["drawingCount"], 1);

    let ttf_req = r#"{"entries":[{"char":"一","strokes":[[[150,500],[850,500]]]}],"opts":{"timestamp":1735689600000}}"#.as_bytes();
    let ttf = call_ffi(build_ttf_from_json, ttf_req);
    assert_eq!(&ttf[..4], &[0, 1, 0, 0]);

    let stream_req = br#"{"cp":19968,"strokes":[[[150,500],[850,500]]]}"#;
    let stream_bin = call_ffi(encode_streaming_glyph_bin, stream_req);
    assert!(stream_bin.len() > 17);
    assert_eq!(stream_bin[0], 0); // non-empty
}
