//! Serde data structures for V9 glyph averaging, state persistence, and raw drawing inputs.

use super::types::OrderedMap;
use crate::geometry::Stroke;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StrokeGroup {
    pub n: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<f64>,
    pub sum: Vec<Stroke>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderVariantRecord {
    pub count: u64,
    #[serde(default)]
    pub weight: f64,
    #[serde(default)]
    pub regions: BTreeMap<String, u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_seen_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_seen_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stroke_count: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineTopOrder {
    pub key: String,
    pub count: u64,
    pub share: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderTimelineRecord {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    pub drawing_count: usize,
    pub dominant_order: String,
    pub dominant_share: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top_orders: Option<Vec<TimelineTopOrder>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strokes: Option<Vec<Stroke>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlyphState {
    #[serde(default)]
    pub glyph_id: String,
    #[serde(default)]
    pub char: String,
    #[serde(default)]
    pub drawing_count: usize,
    #[serde(default)]
    pub stroke_count: usize,
    #[serde(default)]
    pub dominant_group_key: Option<String>,
    #[serde(default)]
    pub groups: OrderedMap<StrokeGroup>,
    #[serde(default)]
    pub mean_strokes: Vec<Stroke>,
    #[serde(default)]
    pub consensus_order: Vec<usize>,
    #[serde(default)]
    pub dominant_share: i64,
    #[serde(default)]
    pub order_variants: OrderedMap<OrderVariantRecord>,
    #[serde(default)]
    pub order_timeline: Vec<OrderTimelineRecord>,
    #[serde(default)]
    pub algo_version: u32,
    #[serde(default)]
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecomputeStats {
    pub total_raw: usize,
    pub valid_count: usize,
    pub duplicates_removed: usize,
    pub winning_stroke_count: usize,
    pub bucket_size: usize,
    pub inlier_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cross_stroke_fused_count: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub order_tallied_count: Option<usize>,
    pub outliers_removed: usize,
    pub bucket_outliers_removed: usize,
    pub other_stroke_count_dropped: usize,
    pub median_dist: f64,
    pub mad: f64,
    pub mean_coherence: f64,
    pub medoid_index: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecomputedGlyphState {
    #[serde(flatten)]
    pub state: GlyphState,
    pub recompute_stats: RecomputeStats,
}

/// Zero-DOM-allocation stroke payload enum: parses valid strokes directly into `Vec<Stroke>`
/// or `'S2'` byte arrays without building `serde_json::Value` trees.
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum RawStrokesPayload {
    Typed(Vec<Stroke>),
    Bytes(Vec<u8>),
    Text(String),
    Other(serde_json::Value),
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct RawDrawingRecord {
    pub strokes: Option<RawStrokesPayload>,
    #[serde(rename = "strokesJson")]
    pub strokes_json_camel: Option<RawStrokesPayload>,
    pub strokes_json: Option<RawStrokesPayload>,
    pub region: Option<String>,
    #[serde(rename = "ownerId")]
    pub owner_id_camel: Option<String>,
    pub owner_id: Option<String>,
    #[serde(rename = "sessionId")]
    pub session_id_camel: Option<String>,
    pub session_id: Option<String>,
    #[serde(rename = "createdAt")]
    pub created_at_camel: Option<String>,
    pub created_at: Option<String>,
}

pub struct LineUpResult {
    pub aligned: Vec<Stroke>,
    pub unwarped: Vec<Stroke>,
    pub drawn_order_of_canonical: Vec<usize>,
    pub canonical_to_drawn: Vec<usize>,
    pub reversed_flags: Vec<bool>,
    pub cyclic_flags: Vec<bool>,
    pub cost_dist: f64,
    pub max_stroke_cost: f64,
}
