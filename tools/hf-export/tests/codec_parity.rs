//! Bit-exact cross-language parity tests against golden hex vectors produced directly
//! by TypeScript `src/lib/domain/strokeCodec.ts` and `src/lib/domain/drawingMetaCodec.ts`.

use sinosphere_hf_export::binary::{ByteReader, ByteWriter};
use sinosphere_hf_export::meta_codec::{decode_k1_meta, decode_k1_raw, DecodedDrawingMeta};
use sinosphere_hf_export::stroke_codec::{
    decode_s2_strokes, decode_strokes_bytes_for_export, encode_s2_strokes, StrokePayloadFormat,
};

// Golden hex vectors emitted by Node executing `src/lib/domain/strokeCodec.ts`
const TS_S2_EDGE_HEX: &str = "5332050001964ede4102e507eaab01f501949e010400028c4e0000019e4e1504d08c01f57c88f20193f201d00ff47cc9f601b2fb01";
const TS_S2_EDGE_JSON: &str = "[[],[[500.3,420.7]],[[-49.9,-12.3],[1049.8,999.9]],[[0,0],[0.1,-0.1],[500,500.5],[999.9,1000]],[[900,100],[100.5,899.4],[850.2,120.7],[50.1,950.9]]]";

const TS_S2_MULTI_HEX: &str = "53320305ea12d21ddc018301f502901c1b52593205904e0f447566c20ca61fba01dc01cd0104a21ff020c601b506827a8b19bd01d401";
const TS_S2_MULTI_JSON: &str = "[[[120.5,180],[310.2,178.6],[510.9,181.3],[705,179.5],[880.4,180.2]],[[500,80.1],[499.2,280.4],[501.8,490],[498.5,710.6],[500.3,920.9]],[[200.1,780.9],[410.5,620.3],[630.8,450.2],[810,290.7]]]";

// Golden hex vectors emitted by Node executing `src/lib/domain/drawingMetaCodec.ts`
const TS_K1_FULL_HEX: &str = "4b31ff4702c811b40fc73cda3ea40114921301024a500200050e100f12d201040c0b0d03a006f001ff0100c40184070094028f050317001414004601111700140013500113";
const TS_K1_MIN_HEX: &str = "4b31003904";
const TS_K1_PARTIAL_HEX: &str = "4b313f2e01d10100f84e882768011ed4075457020003141478030f0f02d80400bc02";
const TS_K1_LONGRLE_HEX: &str = "4b317f5703e807e807a846a846f4011490034b520100181010101010101010101010101010101010101010101010019003141005011d1006541006";

#[test]
fn zigzag_varint_round_trip() {
    let vals = [0, 1, -1, 2, -2, 63, -64, 64, -65, 127, -128, 10_000, -10_000, 600_000, -600_000, i32::MAX, i32::MIN];
    let mut w = ByteWriter::default();
    for &v in &vals { w.var_sint(v); }
    let bytes = w.finish();
    let mut r = ByteReader::new(&bytes, 0);
    for &expected in &vals {
        assert_eq!(r.read_var_sint().unwrap(), expected);
    }
    assert_eq!(r.remaining(), 0);
}

#[test]
fn s2_matches_typescript_stroke_codec_bit_for_bit() {
    for (ts_hex, ts_json) in [(TS_S2_EDGE_HEX, TS_S2_EDGE_JSON), (TS_S2_MULTI_HEX, TS_S2_MULTI_JSON)] {
        let ts_bytes = hex::decode(ts_hex).unwrap();
        let exported = decode_strokes_bytes_for_export(&ts_bytes).unwrap();
        assert_eq!(exported.format, StrokePayloadFormat::BinaryS2);
        assert_eq!(exported.canonical_json, ts_json);

        // Re-encoding in Rust must produce the exact byte sequence from TypeScript
        let strokes = decode_s2_strokes(&ts_bytes).unwrap();
        let reencoded = encode_s2_strokes(&strokes);
        assert_eq!(hex::encode(&reencoded), ts_hex);
    }
}

#[test]
fn s2_legacy_json_fallback_and_corrupt_rejection() {
    let legacy = br#" [ [ [100.0, 200.5], [0.0, -0.0], [123.4, 567.0] ] ] "#;
    let out = decode_strokes_bytes_for_export(legacy).unwrap();
    assert_eq!(out.format, StrokePayloadFormat::LegacyJson);
    assert_eq!(out.stroke_count, 1);
    assert_eq!(out.canonical_json, "[[[100,200.5],[0,0],[123.4,567]]]");

    assert!(decode_s2_strokes(&[0x53, 0x32, 0xff, 0xff]).is_err());
    assert!(decode_s2_strokes(b"XX\x00").is_err());
}

#[test]
fn k1_full_matches_typescript_drawing_meta_codec() {
    let bytes = hex::decode(TS_K1_FULL_HEX).unwrap();
    let raw = decode_k1_raw(&bytes).unwrap();
    assert_eq!(raw.pointer_type, "pen");
    assert_eq!(raw.surface, "session");
    assert_eq!(raw.raw_bbox, Some([1124, 986, 8875, 9012]));
    assert_eq!(raw.canvas_css_w, 420);
    assert_eq!(raw.dpr10, 20);
    assert_eq!(raw.draw_duration_ms, Some(2450));
    assert_eq!(raw.undo_count, 1);
    assert_eq!(raw.clear_count, 2);
    assert_eq!(raw.cf_country.as_deref(), Some("JP"));
    assert_eq!(raw.ui_lang, "ja");
    assert_eq!(raw.os_family, "ipados");
    assert_eq!(raw.strokes_timing.len(), 2);
    assert_eq!(raw.strokes_timing[0].gap_ms, 0);
    assert_eq!(raw.strokes_timing[0].dt, vec![0, 14, 16, 15, 18]);
    assert_eq!(raw.strokes_timing[0].pressure, Some(vec![400, 520, 520, 520, 610]));
    assert_eq!(raw.strokes_timing[0].tilt_x, Some(vec![-12, -12, -10, -8, -8]));
    assert_eq!(raw.strokes_timing[0].tilt_y, Some(vec![35, 35, 35, 34, 30]));
    assert_eq!(raw.strokes_timing[1].gap_ms, 210);
    assert_eq!(raw.strokes_timing[1].dt, vec![0, 12, 11, 13]);
    assert_eq!(raw.strokes_timing[1].pressure, Some(vec![450, 450, 580, 390]));
    assert_eq!(raw.strokes_timing[1].tilt_x, Some(vec![0, 2, 2, 0]));
    assert_eq!(raw.strokes_timing[1].tilt_y, Some(vec![40, 40, 40, 38]));

    let flat = decode_k1_meta(&bytes).unwrap();
    assert_eq!(
        flat,
        DecodedDrawingMeta {
            pointer_type: Some("pen".into()),
            surface: Some("session".into()),
            raw_bbox_json: Some("[112.4,98.6,887.5,901.2]".into()),
            draw_duration_ms: Some(2450),
            undo_count: Some(1),
            clear_count: Some(2),
            cf_country: Some("JP".into()),
            ui_lang: Some("ja".into()),
            os_family: Some("ipados".into()),
            dt_json: Some(r#"[{"g":0,"dt":[0,14,16,15,18]},{"g":210,"dt":[0,12,11,13]}]"#.into()),
            pressure_json: Some("[[400,520,520,520,610],[450,450,580,390]]".into()),
        }
    );
}

#[test]
fn k1_minimal_partial_and_malformed_handling() {
    let min_flat = decode_k1_meta(&hex::decode(TS_K1_MIN_HEX).unwrap()).unwrap();
    assert_eq!(min_flat.pointer_type.as_deref(), Some("mouse"));
    assert_eq!(min_flat.surface.as_deref(), Some("quick_draw"));
    assert_eq!(min_flat.ui_lang.as_deref(), Some("zh-TW"));
    assert_eq!(min_flat.os_family.as_deref(), Some("macos"));
    assert_eq!(min_flat.raw_bbox_json, None);
    assert_eq!(min_flat.draw_duration_ms, None);
    assert_eq!(min_flat.undo_count, Some(0));
    assert_eq!(min_flat.clear_count, Some(0));
    assert_eq!(min_flat.cf_country, None);
    assert_eq!(min_flat.dt_json, None);
    assert_eq!(min_flat.pressure_json, None);

    let partial = decode_k1_meta(&hex::decode(TS_K1_PARTIAL_HEX).unwrap()).unwrap();
    assert_eq!(partial.pointer_type.as_deref(), Some("touch"));
    assert_eq!(partial.surface.as_deref(), Some("letter"));
    assert_eq!(partial.raw_bbox_json.as_deref(), Some("[-10.5,0,999.9,500]"));
    assert_eq!(partial.cf_country.as_deref(), Some("TW"));
    assert_eq!(partial.pressure_json.as_deref(), Some("[null,[300,300,450]]"));

    // Corrupt / wrong magic gracefully returns None
    assert!(decode_k1_meta(b"").is_none());
    assert!(decode_k1_meta(b"K1\xff").is_none());
    assert!(decode_k1_meta(b"K2\x00\x00\x00").is_none());
}

#[test]
fn k1_extended_rle_runs_over_16_match_typescript() {
    let raw = decode_k1_raw(&hex::decode(TS_K1_LONGRLE_HEX).unwrap()).unwrap();
    assert_eq!(raw.cf_country.as_deref(), Some("KR"));
    assert_eq!(raw.ui_lang, "ko");
    assert_eq!(raw.os_family, "android");
    assert_eq!(raw.strokes_timing.len(), 1);
    let expected_p: Vec<i32> = (0..24).map(|i| 200 + i * 10).collect();
    assert_eq!(raw.strokes_timing[0].pressure, Some(expected_p));
    assert_eq!(raw.strokes_timing[0].tilt_x, Some(vec![-15; 24]));
    assert_eq!(raw.strokes_timing[0].tilt_y, Some(vec![42; 24]));
}
