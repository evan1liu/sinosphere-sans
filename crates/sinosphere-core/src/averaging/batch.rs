//! Batch V9 Glyph Recomputation Engine (`averagingBatch.ts`).

use crate::averaging::batch_group::{build_canonical_group_from_bucket, collect_alt_order_variants, BuiltCanonicalGroup};
use crate::averaging::cursive::{
    align_cross_stroke_drawing_to_canonical, prepare_cross_targets, reconcile_periodic_seam_cross,
};
use crate::averaging::groups::{dominant_group_key, mean_of_group, simplify_sum_to_strokes};
use crate::averaging::medoid::{
    bucket_coherent_support, evaluate_candidate_bucket, select_winning_bucket, EvaluatedBucket, ValidBucketItem,
};
use crate::averaging::models::{
    GlyphState, OrderTimelineRecord, OrderVariantRecord, RawDrawingRecord, RawStrokesPayload, RecomputeStats, RecomputedGlyphState, StrokeGroup,
};
use crate::averaging::order::{advance_order_state, order_key_from_array, AdvanceOrderInput};
use crate::averaging::types::{
    is_valid_order_region, OrderedMap, ALGO_VERSION, ALT_GROUP_MIN_SHARE, MAX_ALT_STROKE_GROUPS,
    MAX_GROUP_WEIGHT, MIN_SHAPE_SIM_BATCH, MIN_SHAPE_SIM_LIVE, OUTLIER_SKIP_FAR,
    OUTLIER_SKIP_MAX_STROKE_FAR, PULL, SMALL_RECOVERY_MAX_SCRIBBLE,
};
use crate::binary::{js_round, round3, round4, tenth};
use crate::geometry::{
    build_ink_grid_unit, fit_box, grid_dot, is_scribble_geometry, resample,
    validate_and_normalize_strokes, validate_and_normalize_value, NormalizedGeometrySummary, Stroke, POINTS,
};
use crate::stroke_codec::decode_strokes_bytes;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Default, Deserialize)]
pub struct GlyphMetaInput {
    pub id: Option<String>,
    #[serde(rename = "glyphId")]
    pub glyph_id: Option<String>,
    pub char: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecomputeOptions {
    pub pull: Option<f64>,
    pub drawing_count: Option<usize>,
    pub reference_strokes: Option<Vec<Stroke>>,
    pub reference_count: Option<usize>,
    pub fallback_now_iso: Option<String>,
}

fn decode_payload(payload: &RawStrokesPayload) -> Option<(Vec<Stroke>, NormalizedGeometrySummary)> {
    match payload {
        RawStrokesPayload::Typed(s) => validate_and_normalize_strokes(s).ok(),
        RawStrokesPayload::Bytes(b) => validate_and_normalize_strokes(&decode_strokes_bytes(b).ok()?).ok(),
        RawStrokesPayload::Text(s) => validate_and_normalize_strokes(&decode_strokes_bytes(s.as_bytes()).ok()?).ok(),
        RawStrokesPayload::Other(v) => validate_and_normalize_value(v).ok(),
    }
}

fn decode_raw_drawing(rec: &RawDrawingRecord) -> Option<(Vec<Stroke>, NormalizedGeometrySummary)> {
    if let Some(sv) = rec.strokes.as_ref() {
        if !matches!(sv, RawStrokesPayload::Other(v) if v.is_null()) {
            return decode_payload(sv);
        }
    }
    let payload = rec.strokes_json_camel.as_ref().or(rec.strokes_json.as_ref())?;
    decode_payload(payload)
}

pub fn recompute_glyph_from_drawings(
    meta: Option<&GlyphMetaInput>,
    raw_drawings: &[RawDrawingRecord],
    opts: &RecomputeOptions,
) -> RecomputedGlyphState {
    let glyph_id = meta.and_then(|m| m.id.as_deref().or(m.glyph_id.as_deref())).unwrap_or("").to_string();
    let ch = meta.and_then(|m| m.char.as_deref()).unwrap_or("").to_string();
    let pull = opts.pull.unwrap_or(PULL);
    let has_explicit_count = opts.drawing_count.is_some();
    let ref_strokes = opts.reference_strokes.as_deref().filter(|s| !s.is_empty() && opts.reference_count.unwrap_or(0) >= 4);
    let ref_grid = ref_strokes.and_then(|rs| build_ink_grid_unit(&fit_box(rs), false));
    let ref_stroke_count = ref_strokes.map_or(0, <[Stroke]>::len);

    struct CandidateDrawing {
        idx: usize,
        normalized: Vec<Stroke>,
        geom: NormalizedGeometrySummary,
        region: String,
        created_at: Option<String>,
    }
    let is_newer = |a: &CandidateDrawing, b: &CandidateDrawing| -> bool {
        match (a.created_at.as_deref(), b.created_at.as_deref()) {
            (Some(ta), Some(tb)) if ta != tb => ta > tb,
            (Some(_), None) => true,
            (None, Some(_)) => false,
            _ => a.idx > b.idx,
        }
    };

    let mut unowned: Vec<CandidateDrawing> = Vec::new();
    let mut newest_by_owner: HashMap<String, CandidateDrawing> = HashMap::new();
    let (mut duplicates_removed, mut latest_iso) = (0usize, Option::<String>::None);

    for (idx, rec) in raw_drawings.iter().enumerate() {
        let created_at = rec.created_at_camel.as_deref().or(rec.created_at.as_deref()).filter(|s| !s.is_empty()).map(str::to_string);
        if let Some(ref ts) = created_at {
            if latest_iso.as_deref().is_none_or(|cur| ts.as_str() > cur) { latest_iso = Some(ts.clone()); }
        }
        let Some((normalized, geom)) = decode_raw_drawing(rec) else { continue; };
        let owner_id = rec.owner_id_camel.as_deref().or(rec.owner_id.as_deref()).unwrap_or("").trim();
        let region = rec.region.as_deref().filter(|r| is_valid_order_region(r)).unwrap_or("other").to_string();
        let cand = CandidateDrawing { idx, normalized, geom, region, created_at };
        if !owner_id.is_empty() && owner_id != "migrated" {
            if let Some(prev) = newest_by_owner.get(owner_id) {
                duplicates_removed += 1;
                if is_newer(&cand, prev) {
                    newest_by_owner.insert(owner_id.to_string(), cand);
                }
            } else {
                newest_by_owner.insert(owner_id.to_string(), cand);
            }
        } else {
            unowned.push(cand);
        }
    }

    let mut valid: Vec<ValidBucketItem> = unowned
        .into_iter()
        .chain(newest_by_owner.into_values())
        .map(|c| {
            let resampled: Vec<Stroke> = c.normalized.iter().map(|s| resample(s, POINTS)).collect();
            let grid = build_ink_grid_unit(&resampled, true);
            let sc = resampled.len();
            ValidBucketItem {
                idx: c.idx, stroke_count: sc, scribble_score: c.geom.scribble_score, max_sharp: c.geom.max_sharp,
                is_scribble: is_scribble_geometry(&c.geom, sc),
                ref_sim: ref_grid.as_ref().map(|rg| grid_dot(grid.as_ref(), Some(rg))),
                region: c.region, created_at: c.created_at, normalized: c.normalized, resampled, grid,
            }
        })
        .collect();

    let preserved_count = opts.drawing_count.unwrap_or(valid.len());
    let fallback_now = latest_iso.or_else(|| opts.fallback_now_iso.clone()).unwrap_or_default();
    if valid.is_empty() {
        return RecomputedGlyphState {
            state: GlyphState {
                glyph_id, char: ch, drawing_count: preserved_count, stroke_count: 0,
                dominant_group_key: Some("0".into()), groups: OrderedMap::new(), mean_strokes: Vec::new(),
                consensus_order: Vec::new(), dominant_share: 100, order_variants: OrderedMap::new(),
                order_timeline: Vec::new(), algo_version: ALGO_VERSION, updated_at: Some(fallback_now),
            },
            recompute_stats: RecomputeStats {
                total_raw: raw_drawings.len(), valid_count: 0, duplicates_removed, winning_stroke_count: 0,
                bucket_size: 0, inlier_count: 0, cross_stroke_fused_count: Some(0), order_tallied_count: None, outliers_removed: 0,
                bucket_outliers_removed: 0, other_stroke_count_dropped: 0, median_dist: 0.0, mad: 0.0,
                mean_coherence: 0.0, medoid_index: -1,
            },
        };
    }

    valid.sort_by(|a, b| match (&a.created_at, &b.created_at) {
        (Some(ta), Some(tb)) if ta != tb => ta.cmp(tb),
        _ => a.idx.cmp(&b.idx),
    });
    let non_scribble: Vec<ValidBucketItem> = valid.iter().filter(|it| !it.is_scribble).cloned().collect();
    let mut pool = if !non_scribble.is_empty() { non_scribble } else { valid.clone() };
    if ref_grid.is_some() {
        let on_char: Vec<ValidBucketItem> = pool.iter().filter(|it| it.ref_sim.unwrap_or(0.0) >= MIN_SHAPE_SIM_BATCH).cloned().collect();
        if !on_char.is_empty() { pool = on_char; }
    }

    let mut bucket_map: HashMap<usize, Vec<ValidBucketItem>> = HashMap::new();
    for item in &pool { bucket_map.entry(item.stroke_count).or_default().push(item.clone()); }
    let mut sorted_buckets: Vec<(usize, Vec<ValidBucketItem>)> = bucket_map.into_iter().collect();
    sorted_buckets.sort_by(|a, b| b.1.len().cmp(&a.1.len()).then_with(|| b.0.cmp(&a.0)));

    let (mut evaluated, mut evaluated_by_sc, mut max_sup) = (Vec::<EvaluatedBucket>::new(), HashMap::<usize, usize>::new(), 0usize);
    for (sc, items) in &sorted_buckets {
        if max_sup > 1 && items.len() < if max_sup <= 4 { 1 } else { max_sup } { continue; }
        let cand = evaluate_candidate_bucket(*sc, items);
        max_sup = max_sup.max(bucket_coherent_support(&cand));
        evaluated_by_sc.insert(*sc, evaluated.len());
        evaluated.push(cand);
    }

    let winning_bucket = &evaluated[select_winning_bucket(&evaluated, max_sup, ref_stroke_count)];
    let (m, winning_sc, medoid_idx) = (winning_bucket.m, winning_bucket.stroke_count, winning_bucket.medoid_idx);
    let win_built = build_canonical_group_from_bucket(winning_bucket);
    let mut win_group = win_built.group.clone();
    let mut mean_strokes = win_built.mean_strokes.clone();

    // Continuous stroke-count-agnostic fusion: let valid cursive-merged & split-stroke drawings
    // (stroke_count != winning_sc) that agree visually with the canonical glyph pull individual
    // canonical strokes with their true democratic human weights.
    let has_cross_candidates = winning_sc > 0
        && win_built.raw_n > 0.0
        && pool.iter().any(|item| item.stroke_count != winning_sc && !item.is_scribble);
    let mut cross_stroke_fused_count = 0usize;
    if has_cross_candidates {
        let base_mean_grid = build_ink_grid_unit(&fit_box(&mean_strokes), false);
        if base_mean_grid.is_some() {
            let canonical_full = mean_of_group(&win_group);
            let cross_targets = prepare_cross_targets(&canonical_full, Some(&win_built.is_cyclic_canonical));
            let mut cross_sum: Vec<Stroke> = vec![vec![[0.0, 0.0]; POINTS]; winning_sc];
            let mut cross_weight = vec![0.0f64; winning_sc];

            for item in &pool {
                if item.stroke_count == winning_sc || item.is_scribble { continue; }
                if grid_dot(item.grid.as_ref(), base_mean_grid.as_ref()) < MIN_SHAPE_SIM_BATCH { continue; }
                let aligned = align_cross_stroke_drawing_to_canonical(&item.normalized, &cross_targets);
                if !aligned.accepted { continue; }
                cross_stroke_fused_count += 1;
                for (s, m_opt) in aligned.matches.iter().enumerate() {
                    let Some(cm) = m_opt else { continue; };
                    let w = cm.weight;
                    cross_weight[s] += w;
                    for p in 0..POINTS {
                        cross_sum[s][p][0] += cm.aligned[p][0] * w;
                        cross_sum[s][p][1] += cm.aligned[p][1] * w;
                    }
                }
            }

            if cross_stroke_fused_count > 0 {
                let total_cross_w: f64 = cross_weight.iter().sum();
                let avg_cross_w = total_cross_w / winning_sc as f64;
                let blended_n = round4(win_built.raw_n + avg_cross_w);
                let stored_n = blended_n.min(MAX_GROUP_WEIGHT);
                let stored_sum: Vec<Stroke> = (0..winning_sc).map(|s| {
                    let denom = win_built.raw_n + cross_weight[s];
                    let mut mean_line: Stroke = (0..POINTS).map(|p| [
                        (win_built.raw_sum[s][p][0] + cross_sum[s][p][0]) / denom,
                        (win_built.raw_sum[s][p][1] + cross_sum[s][p][1]) / denom,
                    ]).collect();
                    if win_built.is_cyclic_canonical[s] {
                        mean_line = resample(&reconcile_periodic_seam_cross(&mean_line), POINTS);
                        mean_line[POINTS - 1] = mean_line[0];
                    }
                    mean_line.into_iter().map(|[x, y]| [tenth(x * stored_n), tenth(y * stored_n)]).collect()
                }).collect();
                win_group = StrokeGroup { n: stored_n, count: win_group.count, sum: stored_sum };
                mean_strokes = simplify_sum_to_strokes(&win_group.sum, stored_n);
            }
        }
    }

    let dom_key = winning_sc.to_string();
    let mut groups = OrderedMap::new();
    groups.insert(dom_key.clone(), win_group.clone());

    let mut alt_cands: Vec<(EvaluatedBucket, BuiltCanonicalGroup, usize)> = Vec::new();
    let mut alt_eval_cnt = 0usize;
    for (sc, items) in &sorted_buckets {
        if *sc == winning_sc || (items.len() < 2 && (items.len() as f64) < (valid.len() as f64) * ALT_GROUP_MIN_SHARE) { continue; }
        if alt_eval_cnt >= MAX_ALT_STROKE_GROUPS * 2 { break; }
        alt_eval_cnt += 1;
        let alt_b = evaluated_by_sc.get(sc).map(|&i| evaluated[i].clone()).unwrap_or_else(|| evaluate_candidate_bucket(*sc, items));
        let alt_built = build_canonical_group_from_bucket(&alt_b);
        let ok = if alt_b.m >= 2 { alt_built.canonical_inliers.len() >= 2 } else {
            (alt_b.m as f64) >= (valid.len() as f64) * ALT_GROUP_MIN_SHARE && !alt_b.medoid.is_scribble
                && alt_b.medoid.scribble_score <= SMALL_RECOVERY_MAX_SCRIBBLE && alt_b.medoid.max_sharp <= 1
        };
        if ok {
            let sup = alt_built.canonical_inliers.len().max(bucket_coherent_support(&alt_b));
            alt_cands.push((alt_b, alt_built, sup));
        }
    }
    alt_cands.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| b.0.m.cmp(&a.0.m)).then_with(|| b.0.stroke_count.cmp(&a.0.stroke_count)));

    let mut alt_side_orders: Vec<(String, OrderVariantRecord)> = Vec::new();
    let win_cnt = win_group.count.unwrap_or(win_built.canonical_inliers.len() as f64);
    for (alt_b, alt_built, _) in alt_cands.into_iter().take(MAX_ALT_STROKE_GROUPS) {
        let alt_key = alt_b.stroke_count.to_string();
        let mut alt_group = alt_built.group.clone();
        let mut test = groups.clone();
        test.insert(alt_key.clone(), alt_group.clone());
        if dominant_group_key(&test).as_deref() != Some(dom_key.as_str()) {
            if win_cnt <= 1.0 { continue; }
            alt_group.count = Some((win_cnt - 1.0).max(1.0));
            let mut test2 = groups.clone();
            test2.insert(alt_key.clone(), alt_group.clone());
            if dominant_group_key(&test2).as_deref() != Some(dom_key.as_str()) { continue; }
        }
        groups.insert(alt_key, alt_group);
        alt_side_orders.extend(collect_alt_order_variants(&alt_b, &alt_built, &fallback_now).into_iter().take(5));
    }

    let mean_grid = build_ink_grid_unit(&fit_box(&mean_strokes), false);
    let mean_coherence = win_built.canonical_inliers.iter()
        .map(|e| grid_dot(e.entry.item.grid.as_ref(), mean_grid.as_ref())).sum::<f64>() / win_built.canonical_inliers.len() as f64;

    let inlier_ids: HashSet<usize> = win_built.canonical_inliers.iter().map(|e| e.entry.item_idx).collect();
    let order_entries: Vec<(&ValidBucketItem, Vec<usize>)> = winning_bucket.aligned_entries.iter().filter(|e| {
        inlier_ids.contains(&e.item_idx)
            || (!e.item.is_scribble && e.sim >= MIN_SHAPE_SIM_LIVE && e.dist <= OUTLIER_SKIP_FAR && e.max_stroke_dist <= OUTLIER_SKIP_MAX_STROKE_FAR)
    }).map(|e| (&e.item, e.drawn_order_of_canonical.iter().map(|&o| win_built.inv_perm[o]).collect())).collect();

    let (mut order_variants, mut order_timeline) = (OrderedMap::new(), Vec::<OrderTimelineRecord>::new());
    let (mut consensus_order, mut dominant_share) = ((0..win_built.canonical_perm.len()).collect::<Vec<_>>(), 100i64);
    let timeline_max = if has_explicit_count { preserved_count } else { valid.len() };
    for (i, (item, mapped_order)) in order_entries.iter().enumerate() {
        let is_last = i + 1 == order_entries.len();
        let step_count = if is_last { timeline_max } else { (i + 1).max(js_round(((i + 1) as f64 / order_entries.len() as f64) * (timeline_max as f64)) as usize) };
        let key = order_key_from_array(mapped_order);
        let out = advance_order_state(&order_variants, &mut order_timeline, &AdvanceOrderInput {
            dom_stroke_count: winning_sc, recorded_stroke_count: winning_sc, order_key: &key,
            record_order: true, region: &item.region, now_iso: item.created_at.as_deref().unwrap_or(&fallback_now),
            pull, drawing_count: step_count, force_snapshot: is_last,
        });
        order_variants = out.pruned_variants;
        consensus_order = out.consensus_order;
        dominant_share = out.dominant_share;
    }
    for (k, v) in alt_side_orders.into_iter().take(24) {
        if !order_variants.contains_key(&k) { order_variants.insert(k, v); }
    }

    let inlier_count = win_built.canonical_inliers.len();
    RecomputedGlyphState {
        state: GlyphState {
            glyph_id, char: ch, drawing_count: preserved_count, stroke_count: winning_sc,
            dominant_group_key: Some(dom_key), groups, mean_strokes,
            consensus_order, dominant_share, order_variants, order_timeline,
            algo_version: ALGO_VERSION, updated_at: Some(fallback_now),
        },
        recompute_stats: RecomputeStats {
            total_raw: raw_drawings.len(), valid_count: valid.len(), duplicates_removed,
            winning_stroke_count: winning_sc, bucket_size: m, inlier_count,
            cross_stroke_fused_count: Some(cross_stroke_fused_count),
            order_tallied_count: Some(order_entries.len()),
            outliers_removed: valid.len() - inlier_count - cross_stroke_fused_count,
            bucket_outliers_removed: m - inlier_count,
            other_stroke_count_dropped: valid.len() - m - cross_stroke_fused_count,
            median_dist: tenth(winning_bucket.median_dist),
            mad: tenth(winning_bucket.mad), mean_coherence: round3(mean_coherence), medoid_index: medoid_idx as i64,
        },
    }
}
