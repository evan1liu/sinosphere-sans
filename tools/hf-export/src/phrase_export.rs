//! Privacy-preserving ZSTD Parquet exporter for `phrase_drawings` (`'S2'` + `'K2'` -> `phrases-00000-of-NNNNN.parquet`).

use crate::anonymize::WriterHasher;
use crate::export::{normalize_region, ExportConfig};
use anyhow::Result;
use arrow_array::{ArrayRef, Int32Array, RecordBatch, StringArray};
use arrow_schema::{DataType, Field, Schema, SchemaRef};
use parquet::arrow::ArrowWriter;
use parquet::file::properties::WriterProperties;
use rusqlite::{types::ValueRef, Connection};
use sinosphere_core::phrase_codec::{decode_k2_columns, DecodedPhraseMetaColumns};
use sinosphere_core::stroke_codec::decode_strokes_bytes_for_export;
use std::collections::HashSet;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(Debug, Clone, Default)]
pub struct PhraseExportSummary {
    pub total_phrase_drawings: u64,
    pub kinematics_k2_decode_count: u64,
    pub phrase_shards: Vec<String>,
}

pub fn phrases_schema() -> SchemaRef {
    Arc::new(Schema::new(vec![
        Field::new("phrase_drawing_id", DataType::Utf8, false),
        Field::new("writer_hash", DataType::Utf8, false),
        Field::new("phrase", DataType::Utf8, false),
        Field::new("region", DataType::Utf8, false),
        Field::new("dir", DataType::Utf8, false),
        Field::new("stroke_count", DataType::Int32, false),
        Field::new("char_count", DataType::Int32, false),
        Field::new("strokes_json", DataType::Utf8, false),
        Field::new("kerning_json", DataType::Utf8, true),
        Field::new("created_at", DataType::Utf8, false),
        // Optional nullable 'K2' kinematics/layout metadata columns (zero PII [R290])
        Field::new("pointer_type", DataType::Utf8, true),
        Field::new("canvas_w", DataType::Int32, true),
        Field::new("canvas_h", DataType::Int32, true),
        Field::new("raw_bbox_json", DataType::Utf8, true),
        Field::new("duration_ms", DataType::Int32, true),
        Field::new("undo_count", DataType::Int32, true),
        Field::new("clear_count", DataType::Int32, true),
        Field::new("cf_country", DataType::Utf8, true),
        Field::new("ui_lang", DataType::Utf8, true),
        Field::new("os_family", DataType::Utf8, true),
        Field::new("stroke_gaps_json", DataType::Utf8, true),
        Field::new("dt_json", DataType::Utf8, true),
        Field::new("pressure_json", DataType::Utf8, true),
    ]))
}

#[derive(Default)]
struct PhraseBatchBuilder {
    id: Vec<String>,
    writer_hash: Vec<String>,
    phrase: Vec<String>,
    region: Vec<String>,
    dir: Vec<String>,
    stroke_count: Vec<i32>,
    char_count: Vec<i32>,
    strokes_json: Vec<String>,
    kerning_json: Vec<Option<String>>,
    created_at: Vec<String>,
    pointer_type: Vec<Option<String>>,
    canvas_w: Vec<Option<i32>>,
    canvas_h: Vec<Option<i32>>,
    raw_bbox_json: Vec<Option<String>>,
    duration_ms: Vec<Option<i32>>,
    undo_count: Vec<Option<i32>>,
    clear_count: Vec<Option<i32>>,
    cf_country: Vec<Option<String>>,
    ui_lang: Vec<Option<String>>,
    os_family: Vec<Option<String>>,
    stroke_gaps_json: Vec<Option<String>>,
    dt_json: Vec<Option<String>>,
    pressure_json: Vec<Option<String>>,
}

impl PhraseBatchBuilder {
    fn flush(&mut self, schema: &SchemaRef) -> Result<RecordBatch, arrow_schema::ArrowError> {
        let cols: Vec<ArrayRef> = vec![
            Arc::new(StringArray::from(std::mem::take(&mut self.id))),
            Arc::new(StringArray::from(std::mem::take(&mut self.writer_hash))),
            Arc::new(StringArray::from(std::mem::take(&mut self.phrase))),
            Arc::new(StringArray::from(std::mem::take(&mut self.region))),
            Arc::new(StringArray::from(std::mem::take(&mut self.dir))),
            Arc::new(Int32Array::from(std::mem::take(&mut self.stroke_count))),
            Arc::new(Int32Array::from(std::mem::take(&mut self.char_count))),
            Arc::new(StringArray::from(std::mem::take(&mut self.strokes_json))),
            Arc::new(StringArray::from(std::mem::take(&mut self.kerning_json))),
            Arc::new(StringArray::from(std::mem::take(&mut self.created_at))),
            Arc::new(StringArray::from(std::mem::take(&mut self.pointer_type))),
            Arc::new(Int32Array::from(std::mem::take(&mut self.canvas_w))),
            Arc::new(Int32Array::from(std::mem::take(&mut self.canvas_h))),
            Arc::new(StringArray::from(std::mem::take(&mut self.raw_bbox_json))),
            Arc::new(Int32Array::from(std::mem::take(&mut self.duration_ms))),
            Arc::new(Int32Array::from(std::mem::take(&mut self.undo_count))),
            Arc::new(Int32Array::from(std::mem::take(&mut self.clear_count))),
            Arc::new(StringArray::from(std::mem::take(&mut self.cf_country))),
            Arc::new(StringArray::from(std::mem::take(&mut self.ui_lang))),
            Arc::new(StringArray::from(std::mem::take(&mut self.os_family))),
            Arc::new(StringArray::from(std::mem::take(&mut self.stroke_gaps_json))),
            Arc::new(StringArray::from(std::mem::take(&mut self.dt_json))),
            Arc::new(StringArray::from(std::mem::take(&mut self.pressure_json))),
        ];
        RecordBatch::try_new(Arc::clone(schema), cols)
    }
}

struct ShardedPhraseWriter {
    output_dir: PathBuf,
    schema: SchemaRef,
    props: WriterProperties,
    shard_rows: usize,
    batch_rows: usize,
    builder: PhraseBatchBuilder,
    active_writer: Option<ArrowWriter<File>>,
    active_rows: usize,
    tmp_paths: Vec<PathBuf>,
}

impl ShardedPhraseWriter {
    fn new(output_dir: &Path, props: WriterProperties, shard_rows: usize, batch_rows: usize) -> Self {
        Self {
            output_dir: output_dir.to_path_buf(), schema: phrases_schema(), props,
            shard_rows: shard_rows.max(1), batch_rows: batch_rows.max(1),
            builder: PhraseBatchBuilder::default(), active_writer: None, active_rows: 0, tmp_paths: Vec::new(),
        }
    }

    fn flush_batch(&mut self) -> Result<()> {
        if self.builder.id.is_empty() { return Ok(()); }
        if self.active_writer.is_none() {
            let tmp = self.output_dir.join(format!("phrases-{:05}.parquet.tmp", self.tmp_paths.len()));
            let w = ArrowWriter::try_new(File::create(&tmp)?, self.schema.clone(), Some(self.props.clone()))?;
            self.tmp_paths.push(tmp);
            self.active_writer = Some(w);
            self.active_rows = 0;
        }
        let batch = self.builder.flush(&self.schema)?;
        if let Some(w) = self.active_writer.as_mut() { w.write(&batch)?; }
        Ok(())
    }

    fn close_shard(&mut self) -> Result<()> {
        self.flush_batch()?;
        if let Some(w) = self.active_writer.take() { w.close()?; }
        self.active_rows = 0;
        Ok(())
    }

    fn finish(mut self) -> Result<Vec<String>> {
        self.close_shard()?;
        let total = self.tmp_paths.len();
        let mut names = Vec::with_capacity(total);
        for (i, tmp) in self.tmp_paths.into_iter().enumerate() {
            let final_name = format!("phrases-{i:05}-of-{total:05}.parquet");
            fs::rename(&tmp, self.output_dir.join(&final_name))?;
            names.push(final_name);
        }
        Ok(names)
    }
}

pub fn export_phrases_if_present(
    conn: &Connection,
    cfg: &ExportConfig,
    hasher: &WriterHasher,
    props: WriterProperties,
    phrase_cols: &HashSet<String>,
) -> Result<PhraseExportSummary> {
    if phrase_cols.is_empty() { return Ok(PhraseExportSummary::default()); }
    // Privacy [R290]: intentionally never select `display_name` or `session_id`.
    let meta_expr = if phrase_cols.contains("meta_blob") { "meta_blob" } else { "NULL" };
    let kern_expr = if phrase_cols.contains("kerning_json") { "kerning_json" } else { "NULL" };
    let sql = format!(
        "SELECT id, owner_id, phrase, region, dir, stroke_count, char_count, strokes_blob, {meta_expr}, {kern_expr}, created_at \
         FROM phrase_drawings ORDER BY created_at ASC, rowid ASC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let mut writer = ShardedPhraseWriter::new(&cfg.output_dir, props, cfg.shard_rows, cfg.batch_rows);
    let mut summary = PhraseExportSummary::default();

    while let Some(row) = rows.next()? {
        let strokes_bytes = match row.get_ref(7)? {
            ValueRef::Blob(b) | ValueRef::Text(b) => b,
            _ => continue,
        };
        let Ok(decoded) = decode_strokes_bytes_for_export(strokes_bytes) else { continue; };
        if decoded.stroke_count == 0 && !cfg.include_empty { continue; }
        let (meta_cols, has_k2) = match row.get_ref(8)? {
            ValueRef::Blob(b) | ValueRef::Text(b) => decode_k2_columns(b).map_or_else(|| (DecodedPhraseMetaColumns::default(), false), |m| (m, true)),
            _ => (DecodedPhraseMetaColumns::default(), false),
        };
        let owner_id = row.get::<_, Option<String>>(1)?.unwrap_or_default();
        writer.builder.id.push(row.get(0)?);
        writer.builder.writer_hash.push(hasher.hash_owner(&owner_id));
        writer.builder.phrase.push(row.get(2)?);
        writer.builder.region.push(normalize_region(row.get::<_, Option<String>>(3)?.as_deref()).to_string());
        writer.builder.dir.push(if row.get::<_, Option<String>>(4)?.as_deref() == Some("v") { "v".into() } else { "h".into() });
        writer.builder.stroke_count.push(row.get::<_, Option<i32>>(5)?.unwrap_or(decoded.stroke_count as i32));
        writer.builder.char_count.push(row.get::<_, Option<i32>>(6)?.unwrap_or(0));
        writer.builder.strokes_json.push(decoded.canonical_json);
        writer.builder.kerning_json.push(row.get(9)?);
        writer.builder.created_at.push(row.get::<_, Option<String>>(10)?.unwrap_or_default());
        writer.builder.pointer_type.push(meta_cols.pointer_type);
        writer.builder.canvas_w.push(meta_cols.canvas_w);
        writer.builder.canvas_h.push(meta_cols.canvas_h);
        writer.builder.raw_bbox_json.push(meta_cols.raw_bbox_json);
        writer.builder.duration_ms.push(meta_cols.duration_ms);
        writer.builder.undo_count.push(meta_cols.undo_count);
        writer.builder.clear_count.push(meta_cols.clear_count);
        writer.builder.cf_country.push(meta_cols.cf_country);
        writer.builder.ui_lang.push(meta_cols.ui_lang);
        writer.builder.os_family.push(meta_cols.os_family);
        writer.builder.stroke_gaps_json.push(meta_cols.stroke_gaps_json);
        writer.builder.dt_json.push(meta_cols.dt_json);
        writer.builder.pressure_json.push(meta_cols.pressure_json);
        writer.active_rows += 1;
        summary.total_phrase_drawings += 1;
        if has_k2 { summary.kinematics_k2_decode_count += 1; }
        if writer.active_rows >= writer.shard_rows { writer.close_shard()?; }
        else if writer.builder.id.len() >= writer.batch_rows { writer.flush_batch()?; }
    }
    summary.phrase_shards = writer.finish()?;
    Ok(summary)
}
