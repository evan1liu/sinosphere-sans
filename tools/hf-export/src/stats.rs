//! Export statistics written to `stats.json` for the Hugging Face Dataset Card.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

fn is_zero(v: &u64) -> bool {
    *v == 0
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExportStats {
    pub total_drawings: u64,
    pub total_glyphs_table_rows: u64,
    pub unique_glyphs_in_drawings: u64,
    pub unique_writers: u64,
    pub verified_s2_decode_count: u64,
    pub legacy_json_decode_count: u64,
    pub kinematics_k1_decode_count: u64,
    pub skipped_empty_drawings: u64,
    pub decode_error_count: u64,
    pub drawings_shard_count: u64,
    pub drawing_shards: Vec<String>,
    pub region_breakdown: BTreeMap<String, u64>,
    pub stroke_count_histogram: BTreeMap<u32, u64>,
    pub pointer_type_breakdown: BTreeMap<String, u64>,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub total_phrase_drawings: u64,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub kinematics_k2_decode_count: u64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub phrase_shards: Vec<String>,
}

/// Incremental stats accumulator during streaming SQLite -> Parquet export.
#[derive(Default)]
pub struct StatsAccumulator {
    pub stats: ExportStats,
    seen_glyphs: HashSet<String>,
    seen_writers: HashSet<String>,
}

pub struct DrawingStatSample<'a> {
    pub glyph_id: &'a str,
    pub writer_hash: &'a str,
    pub region: &'a str,
    pub stroke_count: usize,
    pub is_s2: bool,
    pub has_k1: bool,
    pub pointer_type: Option<&'a str>,
}

impl StatsAccumulator {
    pub fn record_drawing(&mut self, s: DrawingStatSample<'_>) {
        self.stats.total_drawings += 1;
        if !self.seen_glyphs.contains(s.glyph_id) {
            self.seen_glyphs.insert(s.glyph_id.to_string());
        }
        if !self.seen_writers.contains(s.writer_hash) {
            self.seen_writers.insert(s.writer_hash.to_string());
        }
        if s.is_s2 {
            self.stats.verified_s2_decode_count += 1;
        } else {
            self.stats.legacy_json_decode_count += 1;
        }
        if s.has_k1 {
            self.stats.kinematics_k1_decode_count += 1;
        }
        *self.stats.region_breakdown.entry(s.region.to_string()).or_insert(0) += 1;
        *self
            .stats
            .stroke_count_histogram
            .entry(s.stroke_count as u32)
            .or_insert(0) += 1;
        if let Some(pt) = s.pointer_type {
            *self
                .stats
                .pointer_type_breakdown
                .entry(pt.to_string())
                .or_insert(0) += 1;
        }
    }

    pub fn finalize(mut self, total_glyphs: u64, shards: Vec<String>) -> ExportStats {
        self.stats.total_glyphs_table_rows = total_glyphs;
        self.stats.unique_glyphs_in_drawings = self.seen_glyphs.len() as u64;
        self.stats.unique_writers = self.seen_writers.len() as u64;
        self.stats.drawings_shard_count = shards.len() as u64;
        self.stats.drawing_shards = shards;
        self.stats
    }
}
