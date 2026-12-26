//! End-to-end SQLite -> ZSTD Parquet export, read-back verification, legacy schema
//! compatibility, sharding, and zero-PII privacy audit (`[R290]`).

use arrow_array::{Array, Int32Array, RecordBatch, StringArray};
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use parquet::basic::Compression;
use parquet::file::reader::{FileReader, SerializedFileReader};
use rusqlite::{params, Connection};
use sinosphere_hf_export::export::{export_sqlite_to_parquet, ExportConfig};
use sinosphere_hf_export::stats::ExportStats;
use std::fs::{self, File};
use std::path::Path;
use tempfile::tempdir;

const TS_S2_MULTI_HEX: &str = "53320305ea12d21ddc018301f502901c1b52593205904e0f447566c20ca61fba01dc01cd0104a21ff020c601b506827a8b19bd01d401";
const TS_S2_MULTI_JSON: &str = "[[[120.5,180],[310.2,178.6],[510.9,181.3],[705,179.5],[880.4,180.2]],[[500,80.1],[499.2,280.4],[501.8,490],[498.5,710.6],[500.3,920.9]],[[200.1,780.9],[410.5,620.3],[630.8,450.2],[810,290.7]]]";
const TS_K1_FULL_HEX: &str = "4b31ff4702c811b40fc73cda3ea40114921301024a500200050e100f12d201040c0b0d03a006f001ff0100c40184070094028f050317001414004601111700140013500113";

fn read_parquet_batches(path: &Path) -> (Vec<RecordBatch>, Vec<Compression>) {
    let meta_reader = SerializedFileReader::new(File::open(path).unwrap()).unwrap();
    let mut codecs = Vec::new();
    for rg in meta_reader.metadata().row_groups() {
        for col in rg.columns() {
            codecs.push(col.compression());
        }
    }
    let builder = ParquetRecordBatchReaderBuilder::try_new(File::open(path).unwrap()).unwrap();
    let batches = builder.build().unwrap().map(|b| b.unwrap()).collect();
    (batches, codecs)
}

fn str_col(batch: &RecordBatch, name: &str) -> Vec<Option<String>> {
    let arr = batch.column_by_name(name).unwrap().as_any().downcast_ref::<StringArray>().unwrap();
    (0..arr.len()).map(|i| if arr.is_null(i) { None } else { Some(arr.value(i).to_string()) }).collect()
}

fn i32_col(batch: &RecordBatch, name: &str) -> Vec<Option<i32>> {
    let arr = batch.column_by_name(name).unwrap().as_any().downcast_ref::<Int32Array>().unwrap();
    (0..arr.len()).map(|i| if arr.is_null(i) { None } else { Some(arr.value(i)) }).collect()
}

#[test]
fn end_to_end_export_sharding_zstd_k1_and_zero_pii() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("sample.sqlite");
    let out_dir = tmp.path().join("hf_out");
    let conn = Connection::open(&db_path).unwrap();

    conn.execute_batch(
        "CREATE TABLE glyphs (
            glyph_id TEXT PRIMARY KEY, char TEXT NOT NULL, drawing_count INTEGER NOT NULL,
            stroke_count INTEGER NOT NULL, dominant_group_key TEXT NOT NULL DEFAULT '0',
            mean_strokes_json TEXT NOT NULL, groups_json TEXT NOT NULL DEFAULT '{}',
            consensus_order_json TEXT NOT NULL, dominant_share INTEGER NOT NULL,
            order_variants_json TEXT NOT NULL, order_timeline_json TEXT NOT NULL DEFAULT '[]',
            atlas_json TEXT NOT NULL DEFAULT '{}', version INTEGER NOT NULL DEFAULT 1, updated_at TEXT
        );
        CREATE TABLE drawings (
            id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, session_id TEXT,
            contributor_name TEXT NOT NULL, glyph_id TEXT NOT NULL, char TEXT NOT NULL,
            region TEXT NOT NULL, strokes_json BLOB NOT NULL, stroke_count INTEGER,
            matched_order TEXT NOT NULL, created_at TEXT NOT NULL, meta_blob BLOB
        );",
    ).unwrap();

    let s2_blob = hex::decode(TS_S2_MULTI_HEX).unwrap();
    let k1_blob = hex::decode(TS_K1_FULL_HEX).unwrap();

    conn.execute(
        "INSERT INTO glyphs (glyph_id, char, drawing_count, stroke_count, mean_strokes_json, consensus_order_json, dominant_share, order_variants_json, atlas_json, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params!["U+611B", "愛", 3, 3, TS_S2_MULTI_JSON, "[0,1,2]", 87, r#"{"0-1-2":{"count":3}}"#, r#"{"v":9}"#, "2026-12-25T10:00:00Z"],
    ).unwrap();

    // Row 1: S2 binary + K1 kinematics + sensitive PII that MUST NEVER leak
    conn.execute(
        "INSERT INTO drawings VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
        params!["d1", "anon_secret_owner_alice", "sess_private_999", "Alice SensitivePII", "U+611B", "愛", "jp", &s2_blob, 3, "0-1-2", "2026-12-25T01:00:00Z", &k1_blob],
    ).unwrap();
    // Row 2: same writer, legacy JSON text, NULL meta_blob, legacy region tw_hk -> tw
    conn.execute(
        "INSERT INTO drawings VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
        params!["d2", "anon_secret_owner_alice", "sess_private_999", "Alice SensitivePII", "U+611B", "愛", "tw_hk", "[[[10.0,20.5],[30.0,40.0]]]", Option::<i32>::None, "0", "2026-12-25T02:00:00Z", Option::<Vec<u8>>::None],
    ).unwrap();
    // Row 3: distinct writer, S2 binary, NULL meta_blob -> triggers 2nd shard with shard_rows=2
    conn.execute(
        "INSERT INTO drawings VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
        params!["d3", "anon_secret_owner_bob", "sess_bob_secret", "Bob RealName", "U+6F22", "漢", "cn", &s2_blob, 3, "0-2-1", "2026-12-25T03:00:00Z", Option::<Vec<u8>>::None],
    ).unwrap();
    // Row 4: migrated placeholder with empty strokes -> skipped by default
    conn.execute(
        "INSERT INTO drawings VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
        params!["d_mig", "migrated", Option::<String>::None, "LegacyUser", "U+611B", "愛", "other", "[]", 0, "", "2026-12-25T00:00:00Z", Option::<Vec<u8>>::None],
    ).unwrap();
    drop(conn);

    let cfg = ExportConfig {
        input_db: db_path,
        output_dir: out_dir.clone(),
        salt_hex: Some("0123456789abcdef0123456789abcdef".into()),
        shard_rows: 2,
        batch_rows: 2,
        zstd_level: 3,
        include_empty: false,
    };
    let stats = export_sqlite_to_parquet(&cfg).unwrap();

    assert_eq!(stats.total_drawings, 3);
    assert_eq!(stats.total_glyphs_table_rows, 1);
    assert_eq!(stats.unique_glyphs_in_drawings, 2);
    assert_eq!(stats.unique_writers, 2);
    assert_eq!(stats.verified_s2_decode_count, 2);
    assert_eq!(stats.legacy_json_decode_count, 1);
    assert_eq!(stats.kinematics_k1_decode_count, 1);
    assert_eq!(stats.skipped_empty_drawings, 1);
    assert_eq!(stats.drawing_shards, vec!["drawings-00000-of-00002.parquet", "drawings-00001-of-00002.parquet"]);
    assert_eq!(stats.region_breakdown.get("tw"), Some(&1));
    assert_eq!(stats.region_breakdown.get("jp"), Some(&1));
    assert_eq!(stats.region_breakdown.get("cn"), Some(&1));

    // Read back stats.json and verify exact parity
    let parsed_stats: ExportStats = serde_json::from_str(&fs::read_to_string(out_dir.join("stats.json")).unwrap()).unwrap();
    assert_eq!(parsed_stats, stats);

    // Read back shard 0 (2 rows) & shard 1 (1 row) + verify ZSTD compression
    let (s0_batches, s0_codecs) = read_parquet_batches(&out_dir.join("drawings-00000-of-00002.parquet"));
    let (s1_batches, s1_codecs) = read_parquet_batches(&out_dir.join("drawings-00001-of-00002.parquet"));
    assert!(s0_codecs.iter().all(|c| matches!(c, Compression::ZSTD(_))));
    assert!(s1_codecs.iter().all(|c| matches!(c, Compression::ZSTD(_))));

    let b0 = &s0_batches[0];
    let b1 = &s1_batches[0];
    assert_eq!(b0.num_rows(), 2);
    assert_eq!(b1.num_rows(), 1);
    assert_eq!(str_col(b0, "drawing_id"), vec![Some("d1".into()), Some("d2".into())]);
    assert_eq!(str_col(b0, "region"), vec![Some("jp".into()), Some("tw".into())]);
    assert_eq!(i32_col(b0, "stroke_count"), vec![Some(3), Some(1)]);
    assert_eq!(str_col(b0, "strokes_json"), vec![Some(TS_S2_MULTI_JSON.into()), Some("[[[10,20.5],[30,40]]]".into())]);

    // K1 populated on row 0, NULL on row 1
    assert_eq!(str_col(b0, "pointer_type"), vec![Some("pen".into()), None]);
    assert_eq!(str_col(b0, "surface"), vec![Some("session".into()), None]);
    assert_eq!(str_col(b0, "raw_bbox_json"), vec![Some("[112.4,98.6,887.5,901.2]".into()), None]);
    assert_eq!(i32_col(b0, "draw_duration_ms"), vec![Some(2450), None]);
    assert_eq!(i32_col(b0, "undo_count"), vec![Some(1), None]);
    assert_eq!(i32_col(b0, "clear_count"), vec![Some(2), None]);
    assert_eq!(str_col(b0, "cf_country"), vec![Some("JP".into()), None]);
    assert_eq!(str_col(b0, "ui_lang"), vec![Some("ja".into()), None]);
    assert_eq!(str_col(b0, "os_family"), vec![Some("ipados".into()), None]);
    assert!(str_col(b0, "dt_json")[0].is_some());
    assert!(str_col(b0, "dt_json")[1].is_none());
    assert!(str_col(b0, "pressure_json")[0].is_some());
    assert!(str_col(b0, "pressure_json")[1].is_none());

    // Writer grouping preserved without leaking owner_id
    let w0 = str_col(b0, "writer_hash");
    let w1 = str_col(b1, "writer_hash");
    assert_eq!(w0[0], w0[1]); // Alice's 2 drawings share identical anonymized writer_hash
    assert_ne!(w0[0], w1[0]); // Bob gets distinct writer_hash
    assert_eq!(w0[0].as_deref().unwrap().len(), 16);

    // Exhaustive Zero-PII audit across ALL Parquet columns & stats.json
    let forbidden = ["anon_secret_owner_alice", "anon_secret_owner_bob", "Alice SensitivePII", "Bob RealName", "sess_private_999", "sess_bob_secret", "LegacyUser"];
    let stats_text = fs::read_to_string(out_dir.join("stats.json")).unwrap();
    for secret in forbidden {
        assert!(!stats_text.contains(secret), "PII leaked in stats.json: {secret}");
    }
    for batch in [b0, b1] {
        for field in batch.schema().fields() {
            assert!(!["owner_id", "contributor_name", "session_id"].contains(&field.name().as_str()));
            if let Some(arr) = batch.column_by_name(field.name()).unwrap().as_any().downcast_ref::<StringArray>() {
                for i in 0..arr.len() {
                    if !arr.is_null(i) {
                        for secret in forbidden {
                            assert!(!arr.value(i).contains(secret), "PII leaked in {}: {secret}", field.name());
                        }
                    }
                }
            }
        }
    }

    // Verify glyphs.parquet read-back
    let (g_batches, g_codecs) = read_parquet_batches(&out_dir.join("glyphs.parquet"));
    assert!(g_codecs.iter().all(|c| matches!(c, Compression::ZSTD(_))));
    let gb = &g_batches[0];
    assert_eq!(gb.num_rows(), 1);
    assert_eq!(str_col(gb, "glyph_id"), vec![Some("U+611B".into())]);
    assert_eq!(str_col(gb, "char"), vec![Some("愛".into())]);
    assert_eq!(i32_col(gb, "drawing_count"), vec![Some(3)]);
    assert_eq!(i32_col(gb, "stroke_count"), vec![Some(3)]);
    assert_eq!(i32_col(gb, "dominant_share"), vec![Some(87)]);
    assert_eq!(str_col(gb, "consensus_order"), vec![Some("0-1-2".into())]);
    assert_eq!(str_col(gb, "mean_strokes_json"), vec![Some(TS_S2_MULTI_JSON.into())]);
    assert_eq!(i32_col(gb, "algo_version"), vec![Some(9)]);
}

#[test]
fn legacy_db_without_meta_blob_or_stroke_count_exports_null_kinematics() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("legacy.sqlite");
    let out_dir = tmp.path().join("legacy_out");
    let conn = Connection::open(&db_path).unwrap();

    // Pre-0007 / pre-0008 schema: NO stroke_count, NO meta_blob
    conn.execute_batch(
        "CREATE TABLE glyphs (
            glyph_id TEXT PRIMARY KEY, char TEXT NOT NULL, drawing_count INTEGER NOT NULL,
            stroke_count INTEGER NOT NULL, mean_strokes_json TEXT NOT NULL,
            consensus_order_json TEXT NOT NULL, dominant_share INTEGER NOT NULL,
            order_variants_json TEXT NOT NULL, atlas_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT
        );
        CREATE TABLE drawings (
            id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, contributor_name TEXT NOT NULL,
            glyph_id TEXT NOT NULL, char TEXT NOT NULL, region TEXT NOT NULL,
            strokes_json TEXT NOT NULL, matched_order TEXT NOT NULL, created_at TEXT NOT NULL
        );",
    ).unwrap();
    conn.execute(
        "INSERT INTO drawings VALUES ('leg1', 'u1', 'Hidden Name', 'U+4E00', '一', 'kr', '[[[100,500],[900,500]]]', '0', '2026-12-20T00:00:00Z')",
        [],
    ).unwrap();
    drop(conn);

    let stats = export_sqlite_to_parquet(&ExportConfig {
        input_db: db_path,
        output_dir: out_dir.clone(),
        ..ExportConfig::default()
    }).unwrap();
    assert_eq!(stats.total_drawings, 1);
    assert_eq!(stats.kinematics_k1_decode_count, 0);

    let (batches, _) = read_parquet_batches(&out_dir.join("drawings-00000-of-00001.parquet"));
    let b = &batches[0];
    assert_eq!(i32_col(b, "stroke_count"), vec![Some(1)]);
    assert_eq!(str_col(b, "pointer_type"), vec![None]);
    assert_eq!(i32_col(b, "draw_duration_ms"), vec![None]);
    assert_eq!(str_col(b, "dt_json"), vec![None]);
}
