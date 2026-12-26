//! V9 Averaging Constants, Metrics Helpers & JS-Order-Preserving `OrderedMap`.

use serde::{Deserialize, Deserializer, Serialize, Serializer};

pub const ALGO_VERSION: u32 = 10;
pub const PULL: f64 = 0.2;
pub const BAND: usize = 10;
pub const REV_OPEN_MULT: f64 = 1.15;
pub const REV_OPEN_BIAS: f64 = 10.0;
pub const CYCLIC_SEAM_SCALE: f64 = 3000.0;
pub const MIN_STROKE_TANGENT_COS: f64 = 0.25;
pub const HIGH_AGREE_SIM: f64 = 0.75;
pub const HIGH_AGREE_MIN_COS: f64 = 0.5;
pub const HIGH_TANGENT_COS: f64 = 0.82;
pub const HIGH_TANGENT_FAR_DIST: f64 = 108.0;
pub const HIGH_TANGENT_MAX_STROKE: f64 = 140.0;
pub const HIGH_TANGENT_MAX_SHARE_DIFF: f64 = 0.16;
pub const SMALL_RECOVERY_SIM: f64 = 0.72;
pub const SMALL_RECOVERY_MIN_COS: f64 = 0.45;
pub const SMALL_RECOVERY_HIGH_COS: f64 = 0.78;
pub const SMALL_RECOVERY_MAX_SHARE_DIFF: f64 = 0.20;
pub const SMALL_RECOVERY_MAX_SCRIBBLE: f64 = 420.0;
pub const SPLIT_SHARE: f64 = 0.34;
pub const MAX_FORMS: usize = 4;
pub const FAR_DIST: f64 = 95.0;
pub const MAX_STROKE_FAR: f64 = 160.0;
pub const OUTLIER_SKIP_FAR: f64 = 165.0;
pub const OUTLIER_SKIP_MAX_STROKE_FAR: f64 = 265.0;
pub const HUBER_DELTA: f64 = 72.0;
pub const HUBER_MIN_WEIGHT: f64 = 0.25;
pub const MAX_GROUP_WEIGHT: f64 = 60.0;
pub const MIN_SHAPE_SIM_LIVE: f64 = 0.42;
pub const MIN_SHAPE_SIM_BATCH: f64 = 0.48;
pub const BATCH_OUTLIER_DIST_FLOOR: f64 = 125.0;
pub const BATCH_OUTLIER_MAX_STROKE: f64 = 175.0;
pub const MERGE_DIST: f64 = 65.0;
pub const MERGE_MAX_STROKE: f64 = 135.0;
pub const MAX_TIMELINE_POINTS: usize = 36;
pub const MAX_ORDER_VARIANTS: usize = 24;
pub const OVERFLOW_ORDER_KEY: &str = "__other";
pub const SCRIBBLE_TIE_GAP: f64 = 40.0;
pub const MEDOID_FULL_MAX: usize = 25;
pub const MEDOID_CAND_CAP: usize = 6;
pub const MEDOID_PEER_CAP: usize = 10;
pub const MEDOID_SIM_PEER_CAP: usize = 25;
pub const MEDOID_SCRIBBLE_WEIGHT: f64 = 0.05;
pub const MEDOID_REF_SIM_WEIGHT: f64 = 28.0;
pub const TIGHT_DIST_TIE_GAP: f64 = 6.0;
pub const CONSISTENT_CURSIVE_MIN_TIGHT: usize = 3;
pub const CONSISTENT_CURSIVE_DIST_RATIO: f64 = 0.72;
pub const CONSISTENT_CURSIVE_MAX_SHARP: usize = 4;
pub const MAX_SUB_CLUSTERS: usize = 3;
pub const MAX_ALT_STROKE_GROUPS: usize = 4;
pub const ALT_GROUP_MIN_SHARE: f64 = 0.05;
pub const CROSS_QUERY_PTS: usize = 16;
pub const CROSS_CAND_MIN_PTS: usize = 16;
pub const CROSS_CAND_MAX_PTS: usize = 96;
pub const CROSS_SINGLE_STROKE_MAX_PTS: usize = 128;
pub const CROSS_TAN_WEIGHT: f64 = 45.0;
pub const CROSS_UP_PENALTY: f64 = 1.15;
pub const CROSS_LEFT_WEIGHT: f64 = 0.65;
pub const CROSS_REV_OPEN_BIAS: f64 = 4.0;
pub const CROSS_JOIN_MAX_GAP: f64 = 180.0;
pub const CROSS_JOIN_MAX_GAP_SUM: f64 = 240.0;
pub const CROSS_MIN_LEN_RATIO: f64 = 0.45;
pub const CROSS_MAX_LEN_RATIO: f64 = 2.2;
pub const CROSS_MIN_INK_RATIO: f64 = 0.45;
pub const CROSS_MAX_INK_RATIO: f64 = 2.15;
pub const CROSS_MAX_POINT_MULT: f64 = 2.15;
pub const CROSS_MAX_POINT_FLOOR: f64 = 165.0;
pub const CROSS_MIN_TANGENT_COS: f64 = 0.30;
pub const CROSS_OVERLAP_MAX: f64 = 0.35;
pub const CROSS_MIN_COVERAGE: f64 = 0.55;
pub const CROSS_SPLIT_MAX_CANDS: usize = 6;
pub const CROSS_MAX_PAIR_EVALS: usize = 6;
pub const CROSS_MAX_TRIPLE_EVALS: usize = 4;

pub fn is_valid_order_region(r: &str) -> bool {
    matches!(r, "cn" | "jp" | "kr" | "tw" | "hk" | "tw_hk" | "other")
}

#[inline]
pub fn density_scale(k: usize) -> f64 { (1.0 / (1.0 + 0.045 * (k.saturating_sub(6) as f64))).max(0.78) }
#[inline]
pub fn max_stroke_scale(k: usize) -> f64 { (1.0 / (1.0 + 0.018 * (k.saturating_sub(6) as f64))).max(0.84) }
#[inline]
pub fn far_dist_for(k: usize) -> f64 { FAR_DIST * density_scale(k) }
#[inline]
pub fn max_stroke_far_for(k: usize) -> f64 { MAX_STROKE_FAR * max_stroke_scale(k) }
#[inline]
pub fn merge_dist_for(k: usize) -> f64 { MERGE_DIST * density_scale(k) }
#[inline]
pub fn merge_max_stroke_for(k: usize) -> f64 { MERGE_MAX_STROKE * max_stroke_scale(k) }
#[inline]
pub fn batch_max_stroke_for(k: usize) -> f64 { BATCH_OUTLIER_MAX_STROKE * max_stroke_scale(k) }
#[inline]
pub fn batch_dist_floor_for(k: usize) -> f64 { BATCH_OUTLIER_DIST_FLOOR * density_scale(k) }

/// Matches JS `Number.parseInt(key, 10)` for group keys like `"4"`, `"13.1"`.
pub fn lines_of(key: &str) -> i32 {
    let trimmed = key.trim_start();
    let end = trimmed.bytes().take_while(|b| b.is_ascii_digit()).count();
    if end == 0 { return 0; }
    trimmed[..end].parse::<i32>().unwrap_or(0)
}

#[allow(clippy::too_many_arguments)]
pub fn is_tight_stroke_match(
    dist: f64, max_stroke_dist: f64, min_cos: f64, sim: f64,
    far_gate: f64, max_stroke_gate: f64, measured_tangent_count: usize, share_diff: f64,
) -> bool {
    if sim < MIN_SHAPE_SIM_BATCH || min_cos < MIN_STROKE_TANGENT_COS { return false; }
    if dist <= far_gate && max_stroke_dist <= max_stroke_gate { return true; }
    if sim >= HIGH_AGREE_SIM && min_cos >= HIGH_AGREE_MIN_COS && dist <= FAR_DIST && max_stroke_dist <= MAX_STROKE_FAR { return true; }
    measured_tangent_count >= 1
        && min_cos >= HIGH_TANGENT_COS
        && share_diff <= HIGH_TANGENT_MAX_SHARE_DIFF
        && dist <= HIGH_TANGENT_FAR_DIST
        && max_stroke_dist <= HIGH_TANGENT_MAX_STROKE
}

#[inline]
pub fn huber_weight(dist: f64) -> f64 {
    if dist <= HUBER_DELTA { 1.0 } else { (HUBER_DELTA / dist).powi(2).max(HUBER_MIN_WEIGHT) }
}

pub fn median(values: &[f64]) -> f64 {
    if values.is_empty() { return 0.0; }
    let mut sorted = values.to_vec();
    sorted.sort_by(|a, b| a.total_cmp(b));
    let mid = sorted.len() >> 1;
    if sorted.len() % 2 == 1 { sorted[mid] } else { (sorted[mid - 1] + sorted[mid]) / 2.0 }
}

/// Insertion-ordered map preserving exact ECMAScript `Object.keys` ordering.
#[derive(Debug, Clone, PartialEq)]
pub struct OrderedMap<V>(pub Vec<(String, V)>);

impl<V> Default for OrderedMap<V> {
    fn default() -> Self { Self(Vec::new()) }
}

impl<V> OrderedMap<V> {
    pub fn new() -> Self { Self(Vec::new()) }
    pub fn len(&self) -> usize { self.0.len() }
    pub fn is_empty(&self) -> bool { self.0.is_empty() }
    pub fn get(&self, key: &str) -> Option<&V> { self.0.iter().find(|(k, _)| k == key).map(|(_, v)| v) }
    pub fn get_mut(&mut self, key: &str) -> Option<&mut V> { self.0.iter_mut().find(|(k, _)| k == key).map(|(_, v)| v) }
    pub fn contains_key(&self, key: &str) -> bool { self.0.iter().any(|(k, _)| k == key) }
    pub fn insert(&mut self, key: String, val: V) -> Option<V> {
        if let Some((_, slot)) = self.0.iter_mut().find(|(k, _)| k == &key) {
            Some(std::mem::replace(slot, val))
        } else {
            self.0.push((key, val));
            None
        }
    }
    pub fn remove(&mut self, key: &str) -> Option<V> {
        self.0.iter().position(|(k, _)| k == key).map(|idx| self.0.remove(idx).1)
    }
    /// Keys in exact ECMAScript `Object.keys` order (array indices ascending, then insertion order).
    pub fn js_keys(&self) -> Vec<String> {
        let (mut int_keys, mut str_keys) = (Vec::new(), Vec::new());
        for (k, _) in &self.0 {
            if let Some(idx) = parse_js_array_index(k) { int_keys.push((idx, k.as_str())); } else { str_keys.push(k.as_str()); }
        }
        int_keys.sort_by_key(|(idx, _)| *idx);
        let mut out = Vec::with_capacity(self.0.len());
        out.extend(int_keys.into_iter().map(|(_, k)| k.to_string()));
        out.extend(str_keys.into_iter().map(str::to_string));
        out
    }
}

fn parse_js_array_index(k: &str) -> Option<u32> {
    if k == "0" { return Some(0); }
    if k.is_empty() || k.starts_with('0') || !k.bytes().all(|b| b.is_ascii_digit()) { return None; }
    k.parse::<u32>().ok().filter(|&v| v < u32::MAX)
}

impl<V: Serialize> Serialize for OrderedMap<V> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let mut map = serializer.serialize_map(Some(self.0.len()))?;
        for (k, v) in &self.0 { map.serialize_entry(k, v)?; }
        map.end()
    }
}

impl<'de, V: Deserialize<'de>> Deserialize<'de> for OrderedMap<V> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct MapVisitor<V>(std::marker::PhantomData<V>);
        impl<'de, V: Deserialize<'de>> serde::de::Visitor<'de> for MapVisitor<V> {
            type Value = OrderedMap<V>;
            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str("a JSON object") }
            fn visit_map<A: serde::de::MapAccess<'de>>(self, mut acc: A) -> Result<Self::Value, A::Error> {
                let mut out = OrderedMap::new();
                while let Some((k, v)) = acc.next_entry::<String, V>()? { out.insert(k, v); }
                Ok(out)
            }
        }
        deserializer.deserialize_map(MapVisitor(std::marker::PhantomData))
    }
}
