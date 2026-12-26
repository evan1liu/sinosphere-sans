//! Sharded ZSTD-compressed Parquet sink for `drawings-00000-of-NNNNN.parquet`.

use crate::meta_codec::DecodedDrawingMeta;
use crate::schema::{drawings_schema, DrawingBatchBuilder};
use anyhow::{Context, Result};
use arrow_schema::SchemaRef;
use parquet::arrow::ArrowWriter;
use parquet::basic::{Compression, ZstdLevel};
use parquet::file::properties::WriterProperties;
use std::fs::{self, File};
use std::path::{Path, PathBuf};

pub fn writer_props(zstd_level: i32, row_group_size: usize) -> Result<WriterProperties> {
    let level = ZstdLevel::try_new(zstd_level)
        .with_context(|| format!("invalid ZSTD level {zstd_level} (expected 1..=22)"))?;
    Ok(WriterProperties::builder()
        .set_compression(Compression::ZSTD(level))
        .set_max_row_group_size(row_group_size)
        .set_created_by("sinosphere-hf-export".to_string())
        .build())
}

pub struct DrawingExportRow {
    pub drawing_id: String,
    pub writer_hash: String,
    pub glyph_id: String,
    pub ch: String,
    pub region: String,
    pub stroke_count: i32,
    pub matched_order: String,
    pub strokes_json: String,
    pub created_at: String,
    pub meta: DecodedDrawingMeta,
}

pub struct ShardedDrawingsWriter {
    output_dir: PathBuf,
    schema: SchemaRef,
    props: WriterProperties,
    shard_rows: usize,
    batch_rows: usize,
    builder: DrawingBatchBuilder,
    active_writer: Option<ArrowWriter<File>>,
    active_rows: usize,
    tmp_paths: Vec<PathBuf>,
}

impl ShardedDrawingsWriter {
    pub fn new(output_dir: &Path, props: WriterProperties, shard_rows: usize, batch_rows: usize) -> Self {
        Self {
            output_dir: output_dir.to_path_buf(),
            schema: drawings_schema(),
            props,
            shard_rows: shard_rows.max(1),
            batch_rows: batch_rows.max(1),
            builder: DrawingBatchBuilder::with_capacity(batch_rows.max(1)),
            active_writer: None,
            active_rows: 0,
            tmp_paths: Vec::new(),
        }
    }

    fn ensure_writer(&mut self) -> Result<()> {
        if self.active_writer.is_none() {
            let idx = self.tmp_paths.len();
            let tmp = self.output_dir.join(format!("drawings-{idx:05}.parquet.tmp"));
            let file = File::create(&tmp)?;
            let writer = ArrowWriter::try_new(file, self.schema.clone(), Some(self.props.clone()))?;
            self.tmp_paths.push(tmp);
            self.active_writer = Some(writer);
            self.active_rows = 0;
        }
        Ok(())
    }

    fn flush_batch(&mut self) -> Result<()> {
        if self.builder.is_empty() {
            return Ok(());
        }
        self.ensure_writer()?;
        let batch = self.builder.flush(&self.schema)?;
        if let Some(w) = self.active_writer.as_mut() {
            w.write(&batch)?;
        }
        Ok(())
    }

    fn close_active_shard(&mut self) -> Result<()> {
        self.flush_batch()?;
        if let Some(w) = self.active_writer.take() {
            w.close()?;
        }
        self.active_rows = 0;
        Ok(())
    }

    pub fn push_row(&mut self, row: DrawingExportRow) -> Result<()> {
        self.builder.drawing_id.push(row.drawing_id);
        self.builder.writer_hash.push(row.writer_hash);
        self.builder.glyph_id.push(row.glyph_id);
        self.builder.ch.push(row.ch);
        self.builder.region.push(row.region);
        self.builder.stroke_count.push(row.stroke_count);
        self.builder.matched_order.push(row.matched_order);
        self.builder.strokes_json.push(row.strokes_json);
        self.builder.created_at.push(row.created_at);
        let m = row.meta;
        self.builder.pointer_type.push(m.pointer_type);
        self.builder.surface.push(m.surface);
        self.builder.raw_bbox_json.push(m.raw_bbox_json);
        self.builder.draw_duration_ms.push(m.draw_duration_ms);
        self.builder.undo_count.push(m.undo_count);
        self.builder.clear_count.push(m.clear_count);
        self.builder.cf_country.push(m.cf_country);
        self.builder.ui_lang.push(m.ui_lang);
        self.builder.os_family.push(m.os_family);
        self.builder.dt_json.push(m.dt_json);
        self.builder.pressure_json.push(m.pressure_json);
        self.active_rows += 1;

        if self.active_rows >= self.shard_rows {
            self.close_active_shard()?;
        } else if self.builder.len() >= self.batch_rows {
            self.flush_batch()?;
        }
        Ok(())
    }

    pub fn finish(mut self) -> Result<Vec<String>> {
        self.close_active_shard()?;
        if self.tmp_paths.is_empty() {
            self.ensure_writer()?;
            self.close_active_shard()?;
        }
        let total = self.tmp_paths.len();
        let mut names = Vec::with_capacity(total);
        for (i, tmp) in self.tmp_paths.into_iter().enumerate() {
            let final_name = format!("drawings-{i:05}-of-{total:05}.parquet");
            fs::rename(&tmp, self.output_dir.join(&final_name))?;
            names.push(final_name);
        }
        Ok(names)
    }
}
