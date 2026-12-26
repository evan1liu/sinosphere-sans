//! Native Rust tests for `sinosphere-core` (S2/K1 codecs, V9 averaging, and TrueType builder).

use sinosphere_core::averaging::{
    apply_drawing_to_glyph, recompute_glyph_from_drawings, ApplyDrawingOptions, ApplyDrawingResult,
    GlyphMetaInput, GlyphState, OrderedMap, RawDrawingRecord, RawStrokesPayload, RecomputeOptions, ALGO_VERSION,
};
use sinosphere_core::font::{
    adaptive_stroke_width, build_true_type_font, calc_table_checksum, crc32_bytes, crc32_combine,
    encode_streaming_glyph, expand_strokes_to_contours, FontBuildOptions, FontGlyphEntry,
};
use sinosphere_core::geometry::{Stroke, POINTS};
use sinosphere_core::meta_codec::{decode_k1_drawing_meta, encode_k1_drawing_meta, DrawingMeta, StrokeTimingMeta};
use sinosphere_core::stroke_codec::{decode_s2_strokes, encode_s2_strokes};
use serde_json::json;

fn make_arc(cx: f64, cy: f64, rx: f64, ry: f64, a0_deg: f64, sweep_deg: f64, steps: usize) -> Stroke {
    (0..steps).map(|i| {
        let a = (a0_deg + sweep_deg * (i as f64) / ((steps - 1) as f64)).to_radians();
        [cx + a.cos() * rx, cy + a.sin() * ry]
    }).collect()
}

fn empty_state(id: &str, ch: &str) -> GlyphState {
    GlyphState {
        glyph_id: id.into(), char: ch.into(), drawing_count: 0, stroke_count: 0,
        dominant_group_key: None, groups: OrderedMap::new(), mean_strokes: Vec::new(),
        consensus_order: Vec::new(), dominant_share: 100, order_variants: OrderedMap::new(),
        order_timeline: Vec::new(), algo_version: ALGO_VERSION, updated_at: None,
    }
}

#[test]
fn s2_and_k1_encode_decode_round_trip_with_extended_rle() {
    let strokes: Vec<Stroke> = vec![
        vec![],
        vec![[500.3, 420.7]],
        vec![[-49.9, -12.3], [1049.8, 999.9]],
        vec![[120.5, 180.0], [310.2, 178.6], [510.9, 181.3], [880.4, 180.2]],
    ];
    let s2 = encode_s2_strokes(&strokes);
    assert_eq!(&s2[..2], b"S2");
    assert_eq!(decode_s2_strokes(&s2).unwrap(), strokes);

    let meta = DrawingMeta {
        pointer_type: "pen".into(),
        surface: "session".into(),
        raw_bbox: Some([100.0, 100.0, 900.0, 900.0]),
        canvas_css_w: 500,
        dpr10: 20,
        draw_duration_ms: 400,
        undo_count: 0,
        clear_count: 0,
        cf_country: "KR".into(),
        ui_lang: "ko".into(),
        os_family: "android".into(),
        strokes_timing: vec![StrokeTimingMeta {
            gap_ms: 0,
            dt: (0..24).map(|i| if i == 0 { 0 } else { 16 }).collect(),
            pressure: Some((0..24).map(|i| 200 + i * 10).collect()),
            tilt_x: Some(vec![-15; 24]),
            tilt_y: Some(vec![42; 24]),
        }],
    };
    let k1 = encode_k1_drawing_meta(&meta);
    assert_eq!(&k1[..2], b"K1");
    assert_eq!(decode_k1_drawing_meta(&k1).unwrap(), meta);
}

#[test]
fn v9_cyclic_seam_reconciliation_and_live_apply() {
    let drawings: Vec<RawDrawingRecord> = vec![
        make_arc(500.0, 500.0, 260.0, 220.0, 90.0, 325.0, 40),
        make_arc(500.0, 500.0, 260.0, 220.0, -90.0, -356.0, 40),
        make_arc(498.0, 502.0, 258.0, 222.0, -88.0, -358.0, 40),
        make_arc(502.0, 498.0, 262.0, 218.0, -92.0, -354.0, 40),
        make_arc(500.0, 500.0, 260.0, 220.0, -90.0, 355.0, 40),
    ]
    .into_iter()
    .enumerate()
    .map(|(i, s)| RawDrawingRecord {
        strokes: Some(RawStrokesPayload::Typed(vec![s])),
        region: Some("kr".into()),
        created_at_camel: Some(format!("2026-12-26T00:0{i}:00Z")),
        ..Default::default()
    })
    .collect();

    let out = recompute_glyph_from_drawings(
        Some(&GlyphMetaInput { id: Some("U+C778".into()), glyph_id: None, char: Some("인".into()) }),
        &drawings,
        &RecomputeOptions::default(),
    );
    assert_eq!(out.state.algo_version, ALGO_VERSION);
    assert_eq!(out.state.stroke_count, 1);
    assert_eq!(out.recompute_stats.inlier_count, 4);
    let grp = out.state.groups.get("1").unwrap();
    assert_eq!(grp.sum[0].len(), POINTS);
    // Start point rotated to 12 o'clock consensus
    assert!(out.state.mean_strokes[0][0][1] < 320.0);

    let mut live = empty_state("U+3147", "ㅇ");
    for (i, d) in drawings.iter().enumerate() {
        let val = match d.strokes.as_ref().unwrap() {
            RawStrokesPayload::Typed(s) => json!(s),
            _ => unreachable!(),
        };
        let res = apply_drawing_to_glyph(
            &live,
            &val,
            &ApplyDrawingOptions {
                region: Some("kr".into()),
                now_iso: Some(format!("2026-12-26T01:0{i}:00Z")),
                pull: None,
            },
        );
        match res {
            ApplyDrawingResult::Accepted { state, .. } => live = state,
            ApplyDrawingResult::Rejected { reason, .. } => panic!("unexpected reject: {reason}"),
        }
    }
    assert_eq!(live.drawing_count, 5);
    assert_eq!(live.stroke_count, 1);
}

#[test]
fn ttf_sfnt_builder_checksum_and_streaming_encoder() {
    let sample: Vec<Stroke> = vec![
        vec![[200.0, 300.0], [800.0, 300.0]],
        vec![[500.0, 180.0], [500.0, 820.0]],
    ];
    let ttf = build_true_type_font(
        &[
            FontGlyphEntry { char: Some("愛".into()), strokes: Some(sample.clone()), ..Default::default() },
            FontGlyphEntry { char: Some("串".into()), strokes: Some(sample.clone()), ..Default::default() },
            FontGlyphEntry { codepoint: Some(0x20000), strokes: Some(sample.clone()), ..Default::default() },
        ],
        &FontBuildOptions { timestamp: Some(1_735_689_600_000.0), ..Default::default() },
    )
    .unwrap();
    assert_eq!(ttf.len() % 4, 0);
    assert_eq!(calc_table_checksum(&ttf), 0xb1b0_afba);
    assert_eq!(u32::from_be_bytes([ttf[0], ttf[1], ttf[2], ttf[3]]), 0x0001_0000);

    // Adaptive stroke width & CRC32 combine sanity
    assert!((adaptive_stroke_width(25.0, 10) - 25.0).abs() < 1e-9);
    assert!((adaptive_stroke_width(25.0, 84) - 25.0 * 0.32).abs() < 1e-9);
    let a = b"Sinosphere";
    let b = b" Sans!";
    let ab = b"Sinosphere Sans!";
    assert_eq!(crc32_combine(crc32_bytes(a), crc32_bytes(b), b.len() as u64), crc32_bytes(ab));

    // Streaming encoder matches outline contour count
    let contours = expand_strokes_to_contours(&sample, 25.0, 880.0);
    let enc = encode_streaming_glyph('愛' as u32, &sample, None);
    assert!(!enc.empty);
    assert_eq!(enc.num_contours as usize, contours.len());
    assert_eq!(enc.glyf_bytes.len() % 4, 0);
}
