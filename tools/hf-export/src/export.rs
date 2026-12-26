//! Streaming SQLite -> ZSTD-compressed Hugging Face Parquet export pipeline.

use crate::anonymize::WriterHasher;
use crate::meta_codec::{decode_k1_meta, DecodedDrawingMeta};
use crate::parquet_sink::{writer_props, DrawingExportRow, ShardedDrawingsWriter};
use crate::phrase_export::export_phrases_if_present;
use crate::schema::{glyphs_schema, GlyphBatchBuilder};
use crate::stats::{DrawingStatSample, ExportStats, StatsAccumulator};
use crate::stroke_codec::{decode_strokes_bytes_for_export, ExportedStrokes, StrokePayloadFormat};
use anyhow::{bail, Context, Result};
use parquet::arrow::ArrowWriter;
use parquet::file::properties::WriterProperties;
use rusqlite::{types::ValueRef, Connection, OpenFlags};
use sinosphere_core::binary::CodecError;
use std::collections::HashSet;
use std::fs::{self, File};
use std::path::PathBuf;

fn decode_strokes_for_export(val: Option<&ValueRef<'_>>) -> Result<ExportedStrokes, CodecError> {
    match val {
        None | Some(ValueRef::Null) => Ok(ExportedStrokes {
            canonical_json: "[]".into(),
            stroke_count: 0,
            format: StrokePayloadFormat::Empty,
        }),
        Some(ValueRef::Blob(b)) | Some(ValueRef::Text(b)) => decode_strokes_bytes_for_export(b),
        Some(_) => Err(CodecError::InvalidData("unsupported SQLite type for strokes_json".into())),
    }
}

fn decode_k1_meta_cell(val: Option<&ValueRef<'_>>) -> (DecodedDrawingMeta, bool) {
    match val {
        Some(ValueRef::Blob(b)) | Some(ValueRef::Text(b)) => {
            decode_k1_meta(b).map_or_else(|| (DecodedDrawingMeta::default(), false), |m| (m, true))
        }
        _ => (DecodedDrawingMeta::default(), false),
    }
}

#[derive(Debug, Clone)]
pub struct ExportConfig {
    pub input_db: PathBuf,
    pub output_dir: PathBuf,
    pub salt_hex: Option<String>,
    pub shard_rows: usize,
    pub batch_rows: usize,
    pub zstd_level: i32,
    pub include_empty: bool,
}

impl Default for ExportConfig {
    fn default() -> Self {
        Self {
            input_db: PathBuf::new(),
            output_dir: PathBuf::new(),
            salt_hex: None,
            shard_rows: 250_000,
            batch_rows: 32_768,
            zstd_level: 3,
            include_empty: false,
        }
    }
}

fn table_columns(conn: &Connection, table: &str) -> Result<HashSet<String>> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let cols = stmt
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<std::result::Result<HashSet<_>, _>>()?;
    Ok(cols)
}

pub fn normalize_region(raw: Option<&str>) -> &'static str {
    match raw.unwrap_or("").trim().to_ascii_lowercase().as_str() {
        "cn" => "cn",
        "jp" => "jp",
        "kr" => "kr",
        "tw" | "tw_hk" => "tw",
        "hk" => "hk",
        _ => "other",
    }
}

pub fn format_consensus_order(raw: Option<&str>) -> String {
    let s = raw.unwrap_or("").trim();
    if s.is_empty() || s == "[]" {
        return String::new();
    }
    if s.starts_with('[') {
        if let Ok(nums) = serde_json::from_str::<Vec<i64>>(s) {
            return nums.iter().map(ToString::to_string).collect::<Vec<_>>().join("-");
        }
    }
    s.to_string()
}

fn extract_algo_version(explicit: Option<i64>, atlas_json: Option<&str>) -> i32 {
    if let Some(v) = explicit.filter(|&v| v > 0) {
        return v as i32;
    }
    let Some(raw) = atlas_json.map(str::trim).filter(|s| s.starts_with('{')) else {
        return 0;
    };
    serde_json::from_str::<serde_json::Value>(raw)
        .ok()
        .and_then(|v| v.get("v").and_then(|n| n.as_i64()))
        .unwrap_or(0) as i32
}

pub fn export_sqlite_to_parquet(cfg: &ExportConfig) -> Result<ExportStats> {
    if cfg.shard_rows == 0 {
        bail!("--shard-rows must be >= 1");
    }
    fs::create_dir_all(&cfg.output_dir)
        .with_context(|| format!("failed to create output dir {}", cfg.output_dir.display()))?;

    let conn = Connection::open_with_flags(
        &cfg.input_db,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .with_context(|| format!("failed to open SQLite DB {}", cfg.input_db.display()))?;

    let hasher = WriterHasher::from_hex_or_ephemeral(cfg.salt_hex.as_deref())?;
    let props = writer_props(cfg.zstd_level, cfg.batch_rows)?;
    let mut acc = StatsAccumulator::default();

    let drawing_cols = table_columns(&conn, "drawings")?;
    let phrase_cols = table_columns(&conn, "phrase_drawings")?;
    if drawing_cols.is_empty() && phrase_cols.is_empty() {
        bail!("SQLite database has neither `drawings` nor `phrase_drawings` table");
    }

    let (shards, glyph_rows) = if !drawing_cols.is_empty() {
        let s = export_drawings(&conn, cfg, &hasher, props.clone(), &mut acc)?;
        let g = export_glyphs(&conn, cfg, props.clone())?;
        (s, g)
    } else {
        (Vec::new(), 0)
    };
    let phrase_summary = export_phrases_if_present(&conn, cfg, &hasher, props, &phrase_cols)?;
    let mut stats = acc.finalize(glyph_rows, shards);
    stats.total_phrase_drawings = phrase_summary.total_phrase_drawings;
    stats.kinematics_k2_decode_count = phrase_summary.kinematics_k2_decode_count;
    stats.phrase_shards = phrase_summary.phrase_shards;

    fs::write(cfg.output_dir.join("stats.json"), serde_json::to_vec_pretty(&stats)?)?;
    Ok(stats)
}

fn export_drawings(
    conn: &Connection,
    cfg: &ExportConfig,
    hasher: &WriterHasher,
    props: WriterProperties,
    acc: &mut StatsAccumulator,
) -> Result<Vec<String>> {
    let cols = table_columns(conn, "drawings")?;
    if cols.is_empty() {
        bail!("SQLite database has no `drawings` table");
    }
    // Privacy [R290]: intentionally never select `contributor_name` or `session_id`.
    let meta_expr = if cols.contains("meta_blob") { "meta_blob" } else { "NULL" };
    let sql = format!(
        "SELECT id, owner_id, glyph_id, char, region, strokes_json, matched_order, created_at, {meta_expr} \
         FROM drawings ORDER BY created_at ASC, rowid ASC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let mut writer = ShardedDrawingsWriter::new(&cfg.output_dir, props, cfg.shard_rows, cfg.batch_rows);

    while let Some(row) = rows.next()? {
        let strokes_ref = row.get_ref(5)?;
        let decoded = match decode_strokes_for_export(Some(&strokes_ref)) {
            Ok(d) => d,
            Err(_) => {
                acc.stats.decode_error_count += 1;
                continue;
            }
        };
        if decoded.stroke_count == 0 && !cfg.include_empty {
            acc.stats.skipped_empty_drawings += 1;
            continue;
        }
        let drawing_id: String = row.get(0)?;
        let owner_id: String = row.get::<_, Option<String>>(1)?.unwrap_or_default();
        let writer_hash = hasher.hash_owner(&owner_id);
        let glyph_id: String = row.get(2)?;
        let ch: String = row.get(3)?;
        let region = normalize_region(row.get::<_, Option<String>>(4)?.as_deref()).to_string();
        let matched_order: String = row.get::<_, Option<String>>(6)?.unwrap_or_default();
        let created_at: String = row.get::<_, Option<String>>(7)?.unwrap_or_default();
        let meta_ref = row.get_ref(8)?;
        let (meta, has_k1) = decode_k1_meta_cell(Some(&meta_ref));

        acc.record_drawing(DrawingStatSample {
            glyph_id: &glyph_id,
            writer_hash: &writer_hash,
            region: &region,
            stroke_count: decoded.stroke_count,
            is_s2: decoded.format == StrokePayloadFormat::BinaryS2,
            has_k1,
            pointer_type: meta.pointer_type.as_deref(),
        });
        writer.push_row(DrawingExportRow {
            drawing_id,
            writer_hash,
            glyph_id,
            ch,
            region,
            stroke_count: decoded.stroke_count as i32,
            matched_order,
            strokes_json: decoded.canonical_json,
            created_at,
            meta,
        })?;
    }
    writer.finish()
}

fn export_glyphs(conn: &Connection, cfg: &ExportConfig, props: WriterProperties) -> Result<u64> {
    let cols = table_columns(conn, "glyphs")?;
    let schema = glyphs_schema();
    let out_path = cfg.output_dir.join("glyphs.parquet");
    let mut writer = ArrowWriter::try_new(File::create(&out_path)?, schema.clone(), Some(props))?;
    if cols.is_empty() {
        writer.close()?;
        return Ok(0);
    }
    let algo_expr = if cols.contains("algo_version") { "algo_version" } else { "NULL" };
    let atlas_expr = if cols.contains("atlas_json") { "atlas_json" } else { "NULL" };
    let order_expr = if cols.contains("consensus_order_json") {
        "consensus_order_json"
    } else if cols.contains("consensus_order") {
        "consensus_order"
    } else {
        "NULL"
    };
    let sql = format!(
        "SELECT glyph_id, char, drawing_count, stroke_count, dominant_share, {order_expr}, \
         mean_strokes_json, order_variants_json, {algo_expr}, {atlas_expr}, updated_at \
         FROM glyphs ORDER BY glyph_id ASC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let mut builder = GlyphBatchBuilder::with_capacity(cfg.batch_rows);
    let mut count: u64 = 0;

    while let Some(row) = rows.next()? {
        let mean_ref = row.get_ref(6)?;
        let mean_json = decode_strokes_for_export(Some(&mean_ref))
            .map(|d| d.canonical_json)
            .unwrap_or_else(|_| "[]".to_string());
        let order_variants = row
            .get::<_, Option<String>>(7)?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "{}".to_string());
        let algo_ver = extract_algo_version(
            row.get::<_, Option<i64>>(8)?,
            row.get::<_, Option<String>>(9)?.as_deref(),
        );
        builder.glyph_id.push(row.get(0)?);
        builder.ch.push(row.get(1)?);
        builder.drawing_count.push(row.get::<_, Option<i32>>(2)?.unwrap_or(0));
        builder.stroke_count.push(row.get::<_, Option<i32>>(3)?.unwrap_or(0));
        builder.dominant_share.push(row.get::<_, Option<i32>>(4)?.unwrap_or(100));
        builder.consensus_order.push(format_consensus_order(row.get::<_, Option<String>>(5)?.as_deref()));
        builder.mean_strokes_json.push(mean_json);
        builder.order_variants_json.push(order_variants);
        builder.algo_version.push(algo_ver);
        builder.updated_at.push(row.get::<_, Option<String>>(10)?.unwrap_or_default());
        count += 1;
        if builder.len() >= cfg.batch_rows {
            writer.write(&builder.flush(&schema)?)?;
        }
    }
    if !builder.is_empty() {
        writer.write(&builder.flush(&schema)?)?;
    }
    writer.close()?;
    Ok(count)
}
