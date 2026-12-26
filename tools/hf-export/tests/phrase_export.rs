//! Integration tests for `'K2'` phrase metadata codec & `phrases-00000-of-NNNNN.parquet` export.

use arrow_array::{Array, Int32Array, RecordBatch, StringArray};
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use parquet::basic::Compression;
use parquet::file::reader::{FileReader, SerializedFileReader};
use rusqlite::{params, Connection};
use sinosphere_hf_export::export::{export_sqlite_to_parquet, ExportConfig};
use sinosphere_hf_export::phrase_codec::{decode_k2_phrase_meta, encode_k2_phrase_meta, PhraseMeta};
use sinosphere_hf_export::stroke_codec::encode_s2_strokes;
use std::fs::{self, File};
use std::path::Path;
use tempfile::tempdir;

fn read_parquet(path: &Path) -> (Vec<RecordBatch>, Vec<Compression>) {
    let meta = SerializedFileReader::new(File::open(path).unwrap()).unwrap();
    let mut codecs = Vec::new();
    for rg in meta.metadata().row_groups() {
        for c in rg.columns() { codecs.push(c.compression()); }
    }
    let batches = ParquetRecordBatchReaderBuilder::try_new(File::open(path).unwrap())
        .unwrap().build().unwrap().map(|b| b.unwrap()).collect();
    (batches, codecs)
}

fn str_col(b: &RecordBatch, name: &str) -> Vec<Option<String>> {
    let a = b.column_by_name(name).unwrap().as_any().downcast_ref::<StringArray>().unwrap();
    (0..a.len()).map(|i| if a.is_null(i) { None } else { Some(a.value(i).to_string()) }).collect()
}

fn i32_col(b: &RecordBatch, name: &str) -> Vec<Option<i32>> {
    let a = b.column_by_name(name).unwrap().as_any().downcast_ref::<Int32Array>().unwrap();
    (0..a.len()).map(|i| if a.is_null(i) { None } else { Some(a.value(i)) }).collect()
}

#[test]
fn k2_roundtrip_and_phrases_parquet_export_zero_pii() {
    let meta = PhraseMeta {
        dir: "h".into(),
        pointer_type: "pen".into(),
        canvas_w: 1200,
        canvas_h: 500,
        raw_bbox: Some([110.5, 92.3, 980.4, 380.1]),
        stroke_gaps_ms: vec![0, 95, 340],
        dt: Some(vec![vec![0, 8, 9], vec![0, 10], vec![0, 8, 8, 9]]),
        pressure: Some(vec![vec![450, 560, 520], vec![], vec![420, 480, 540, 600]]),
        tilt_x: Some(vec![vec![20, 20, 18], vec![], vec![-12, -12, -10, -10]]),
        tilt_y: Some(vec![vec![14, 14, 15], vec![], vec![32, 32, 32, 30]]),
        undo_count: 1,
        clear_count: 0,
        duration_ms: 3250,
        os_family: "ipados".into(),
        ui_lang: "ja".into(),
        cf_country: "JP".into(),
    };
    let k2_blob = encode_k2_phrase_meta(&meta);
    assert_eq!(&k2_blob[..2], b"K2");
    let (decoded_meta, _) = decode_k2_phrase_meta(&k2_blob).unwrap();
    assert_eq!(decoded_meta, meta);

    let s2_blob = encode_s2_strokes(&[
        vec![[100.0, 200.0], [220.0, 200.0]],
        vec![[260.0, 180.0], [340.0, 260.0]],
        vec![[420.0, 170.0], [520.0, 270.0]],
    ]);

    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("phrases_staging.sqlite");
    let out_dir = tmp.path().join("out");
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(
        "CREATE TABLE phrase_drawings (
            id TEXT PRIMARY KEY, phrase TEXT NOT NULL, region TEXT NOT NULL DEFAULT 'other',
            dir TEXT NOT NULL DEFAULT 'h', stroke_count INTEGER NOT NULL, char_count INTEGER NOT NULL,
            owner_id TEXT, display_name TEXT, session_id TEXT, strokes_blob BLOB NOT NULL,
            meta_blob BLOB, kerning_json TEXT, created_at TEXT NOT NULL
        );",
    ).unwrap();
    conn.execute(
        "INSERT INTO phrase_drawings VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
        params![
            "p1", "ちょっと待って", "jp", "h", 3, 6,
            "secret_phrase_owner_99", "PrivateDisplayName", "secret_phrase_sess_77",
            &s2_blob, &k2_blob, r#"{"kerningPct":-14}"#, "2026-12-26T06:00:00Z"
        ],
    ).unwrap();
    drop(conn);

    let stats = export_sqlite_to_parquet(&ExportConfig {
        input_db: db_path,
        output_dir: out_dir.clone(),
        salt_hex: Some("0123456789abcdef0123456789abcdef".into()),
        ..ExportConfig::default()
    }).unwrap();

    assert_eq!(stats.total_phrase_drawings, 1);
    assert_eq!(stats.kinematics_k2_decode_count, 1);
    assert_eq!(stats.phrase_shards, vec!["phrases-00000-of-00001.parquet"]);

    let (batches, codecs) = read_parquet(&out_dir.join("phrases-00000-of-00001.parquet"));
    assert!(codecs.iter().all(|c| matches!(c, Compression::ZSTD(_))));
    let b = &batches[0];
    assert_eq!(b.num_rows(), 1);
    assert_eq!(str_col(b, "phrase"), vec![Some("ちょっと待って".into())]);
    assert_eq!(str_col(b, "region"), vec![Some("jp".into())]);
    assert_eq!(str_col(b, "pointer_type"), vec![Some("pen".into())]);
    assert_eq!(i32_col(b, "canvas_w"), vec![Some(1200)]);
    assert_eq!(i32_col(b, "canvas_h"), vec![Some(500)]);
    assert_eq!(str_col(b, "cf_country"), vec![Some("JP".into())]);
    assert_eq!(str_col(b, "stroke_gaps_json"), vec![Some("[0,95,340]".into())]);

    // Zero-PII audit [R290]
    let forbidden = ["secret_phrase_owner_99", "PrivateDisplayName", "secret_phrase_sess_77"];
    let stats_text = fs::read_to_string(out_dir.join("stats.json")).unwrap();
    for s in forbidden { assert!(!stats_text.contains(s)); }
    for field in b.schema().fields() {
        assert!(!["owner_id", "display_name", "session_id"].contains(&field.name().as_str()));
        if let Some(arr) = b.column_by_name(field.name()).unwrap().as_any().downcast_ref::<StringArray>() {
            for i in 0..arr.len() {
                if !arr.is_null(i) {
                    for s in forbidden { assert!(!arr.value(i).contains(s)); }
                }
            }
        }
    }
}
