//! Arrow schemas and streaming RecordBatch builders for `drawings` and `glyphs` Parquet tables.

use arrow_array::{ArrayRef, Int32Array, RecordBatch, StringArray};
use arrow_schema::{DataType, Field, Schema, SchemaRef};
use std::sync::Arc;

pub fn drawings_schema() -> SchemaRef {
    Arc::new(Schema::new(vec![
        Field::new("drawing_id", DataType::Utf8, false),
        Field::new("writer_hash", DataType::Utf8, false),
        Field::new("glyph_id", DataType::Utf8, false),
        Field::new("char", DataType::Utf8, false),
        Field::new("region", DataType::Utf8, false),
        Field::new("stroke_count", DataType::Int32, false),
        Field::new("matched_order", DataType::Utf8, false),
        Field::new("strokes_json", DataType::Utf8, false),
        Field::new("created_at", DataType::Utf8, false),
        // Optional nullable kinematics / metadata columns ('K1' meta_blob)
        Field::new("pointer_type", DataType::Utf8, true),
        Field::new("surface", DataType::Utf8, true),
        Field::new("raw_bbox_json", DataType::Utf8, true),
        Field::new("draw_duration_ms", DataType::Int32, true),
        Field::new("undo_count", DataType::Int32, true),
        Field::new("clear_count", DataType::Int32, true),
        Field::new("cf_country", DataType::Utf8, true),
        Field::new("ui_lang", DataType::Utf8, true),
        Field::new("os_family", DataType::Utf8, true),
        Field::new("dt_json", DataType::Utf8, true),
        Field::new("pressure_json", DataType::Utf8, true),
    ]))
}

pub fn glyphs_schema() -> SchemaRef {
    Arc::new(Schema::new(vec![
        Field::new("glyph_id", DataType::Utf8, false),
        Field::new("char", DataType::Utf8, false),
        Field::new("drawing_count", DataType::Int32, false),
        Field::new("stroke_count", DataType::Int32, false),
        Field::new("dominant_share", DataType::Int32, false),
        Field::new("consensus_order", DataType::Utf8, false),
        Field::new("mean_strokes_json", DataType::Utf8, false),
        Field::new("order_variants_json", DataType::Utf8, false),
        Field::new("algo_version", DataType::Int32, false),
        Field::new("updated_at", DataType::Utf8, false),
    ]))
}

#[derive(Default)]
pub struct DrawingBatchBuilder {
    pub drawing_id: Vec<String>,
    pub writer_hash: Vec<String>,
    pub glyph_id: Vec<String>,
    pub ch: Vec<String>,
    pub region: Vec<String>,
    pub stroke_count: Vec<i32>,
    pub matched_order: Vec<String>,
    pub strokes_json: Vec<String>,
    pub created_at: Vec<String>,
    pub pointer_type: Vec<Option<String>>,
    pub surface: Vec<Option<String>>,
    pub raw_bbox_json: Vec<Option<String>>,
    pub draw_duration_ms: Vec<Option<i32>>,
    pub undo_count: Vec<Option<i32>>,
    pub clear_count: Vec<Option<i32>>,
    pub cf_country: Vec<Option<String>>,
    pub ui_lang: Vec<Option<String>>,
    pub os_family: Vec<Option<String>>,
    pub dt_json: Vec<Option<String>>,
    pub pressure_json: Vec<Option<String>>,
}

impl DrawingBatchBuilder {
    pub fn with_capacity(cap: usize) -> Self {
        Self {
            drawing_id: Vec::with_capacity(cap),
            writer_hash: Vec::with_capacity(cap),
            glyph_id: Vec::with_capacity(cap),
            ch: Vec::with_capacity(cap),
            region: Vec::with_capacity(cap),
            stroke_count: Vec::with_capacity(cap),
            matched_order: Vec::with_capacity(cap),
            strokes_json: Vec::with_capacity(cap),
            created_at: Vec::with_capacity(cap),
            pointer_type: Vec::with_capacity(cap),
            surface: Vec::with_capacity(cap),
            raw_bbox_json: Vec::with_capacity(cap),
            draw_duration_ms: Vec::with_capacity(cap),
            undo_count: Vec::with_capacity(cap),
            clear_count: Vec::with_capacity(cap),
            cf_country: Vec::with_capacity(cap),
            ui_lang: Vec::with_capacity(cap),
            os_family: Vec::with_capacity(cap),
            dt_json: Vec::with_capacity(cap),
            pressure_json: Vec::with_capacity(cap),
        }
    }

    pub fn len(&self) -> usize {
        self.drawing_id.len()
    }

    pub fn is_empty(&self) -> bool {
        self.drawing_id.is_empty()
    }

    pub fn flush(&mut self, schema: &SchemaRef) -> Result<RecordBatch, arrow_schema::ArrowError> {
        let cols: Vec<ArrayRef> = vec![
            Arc::new(StringArray::from(std::mem::take(&mut self.drawing_id))),
            Arc::new(StringArray::from(std::mem::take(&mut self.writer_hash))),
            Arc::new(StringArray::from(std::mem::take(&mut self.glyph_id))),
            Arc::new(StringArray::from(std::mem::take(&mut self.ch))),
            Arc::new(StringArray::from(std::mem::take(&mut self.region))),
            Arc::new(Int32Array::from(std::mem::take(&mut self.stroke_count))),
            Arc::new(StringArray::from(std::mem::take(&mut self.matched_order))),
            Arc::new(StringArray::from(std::mem::take(&mut self.strokes_json))),
            Arc::new(StringArray::from(std::mem::take(&mut self.created_at))),
            Arc::new(StringArray::from(std::mem::take(&mut self.pointer_type))),
            Arc::new(StringArray::from(std::mem::take(&mut self.surface))),
            Arc::new(StringArray::from(std::mem::take(&mut self.raw_bbox_json))),
            Arc::new(Int32Array::from(std::mem::take(&mut self.draw_duration_ms))),
            Arc::new(Int32Array::from(std::mem::take(&mut self.undo_count))),
            Arc::new(Int32Array::from(std::mem::take(&mut self.clear_count))),
            Arc::new(StringArray::from(std::mem::take(&mut self.cf_country))),
            Arc::new(StringArray::from(std::mem::take(&mut self.ui_lang))),
            Arc::new(StringArray::from(std::mem::take(&mut self.os_family))),
            Arc::new(StringArray::from(std::mem::take(&mut self.dt_json))),
            Arc::new(StringArray::from(std::mem::take(&mut self.pressure_json))),
        ];
        RecordBatch::try_new(Arc::clone(schema), cols)
    }
}

#[derive(Default)]
pub struct GlyphBatchBuilder {
    pub glyph_id: Vec<String>,
    pub ch: Vec<String>,
    pub drawing_count: Vec<i32>,
    pub stroke_count: Vec<i32>,
    pub dominant_share: Vec<i32>,
    pub consensus_order: Vec<String>,
    pub mean_strokes_json: Vec<String>,
    pub order_variants_json: Vec<String>,
    pub algo_version: Vec<i32>,
    pub updated_at: Vec<String>,
}

impl GlyphBatchBuilder {
    pub fn with_capacity(cap: usize) -> Self {
        Self {
            glyph_id: Vec::with_capacity(cap),
            ch: Vec::with_capacity(cap),
            drawing_count: Vec::with_capacity(cap),
            stroke_count: Vec::with_capacity(cap),
            dominant_share: Vec::with_capacity(cap),
            consensus_order: Vec::with_capacity(cap),
            mean_strokes_json: Vec::with_capacity(cap),
            order_variants_json: Vec::with_capacity(cap),
            algo_version: Vec::with_capacity(cap),
            updated_at: Vec::with_capacity(cap),
        }
    }

    pub fn len(&self) -> usize {
        self.glyph_id.len()
    }

    pub fn is_empty(&self) -> bool {
        self.glyph_id.is_empty()
    }

    pub fn flush(&mut self, schema: &SchemaRef) -> Result<RecordBatch, arrow_schema::ArrowError> {
        let cols: Vec<ArrayRef> = vec![
            Arc::new(StringArray::from(std::mem::take(&mut self.glyph_id))),
            Arc::new(StringArray::from(std::mem::take(&mut self.ch))),
            Arc::new(Int32Array::from(std::mem::take(&mut self.drawing_count))),
            Arc::new(Int32Array::from(std::mem::take(&mut self.stroke_count))),
            Arc::new(Int32Array::from(std::mem::take(&mut self.dominant_share))),
            Arc::new(StringArray::from(std::mem::take(&mut self.consensus_order))),
            Arc::new(StringArray::from(std::mem::take(&mut self.mean_strokes_json))),
            Arc::new(StringArray::from(std::mem::take(&mut self.order_variants_json))),
            Arc::new(Int32Array::from(std::mem::take(&mut self.algo_version))),
            Arc::new(StringArray::from(std::mem::take(&mut self.updated_at))),
        ];
        RecordBatch::try_new(Arc::clone(schema), cols)
    }
}
