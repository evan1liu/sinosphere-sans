//! Live Incremental V9 Glyph Averaging Engine (`averagingLive.ts`).

use crate::averaging::align::line_up_with_order;
use crate::averaging::cursive::{align_cross_stroke_drawing_to_canonical, prepare_cross_targets};
use crate::averaging::groups::{
    add_partial_to_group, add_to_group, dominant_group_key, extract_mean_strokes, group_support,
    mean_of_group, merge_near_groups, simplify_sum_to_strokes,
};
use crate::averaging::models::{GlyphState, LineUpResult, StrokeGroup};
use crate::averaging::order::{advance_order_state, order_key_from_array, AdvanceOrderInput};
use crate::averaging::types::{
    far_dist_for, huber_weight, lines_of, max_stroke_far_for, ALGO_VERSION, FAR_DIST,
    HIGH_AGREE_MIN_COS, HIGH_AGREE_SIM, HIGH_TANGENT_COS, HIGH_TANGENT_FAR_DIST,
    HIGH_TANGENT_MAX_SHARE_DIFF, HIGH_TANGENT_MAX_STROKE, MAX_FORMS, MAX_STROKE_FAR,
    MIN_SHAPE_SIM_BATCH, MIN_SHAPE_SIM_LIVE, MIN_STROKE_TANGENT_COS, OUTLIER_SKIP_FAR,
    OUTLIER_SKIP_MAX_STROKE_FAR, PULL, SPLIT_SHARE,
};
use crate::binary::{js_round_i64, tenth};
use crate::geometry::{
    ink_share_diff, is_scribble_geometry, resample, shape_similarity, stroke_tangent_stats,
    validate_and_normalize_value, Stroke, POINTS,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyDrawingOptions {
    pub region: Option<String>,
    pub now_iso: Option<String>,
    pub pull: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyDrawingSummary {
    pub matched_order: String,
    pub consensus_order: String,
    pub matched_consensus: bool,
    pub order_switched: bool,
    pub dominant_share: i64,
    pub avg_distance: i64,
    pub before_strokes: Vec<Stroke>,
    pub after_strokes: Vec<Stroke>,
    pub drawn_normalized: Vec<Stroke>,
    pub group_switched: bool,
    pub outlier_skipped_from_mean: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ApplyDrawingResult {
    Accepted {
        accepted: bool,
        state: GlyphState,
        summary: ApplyDrawingSummary,
    },
    Rejected {
        accepted: bool,
        reason: String,
        state: GlyphState,
    },
}

struct BestMatch {
    key: String,
    match_res: LineUpResult,
    far: f64,
    max_stroke_far: f64,
    alike: bool,
}

pub fn apply_drawing_to_glyph(
    state: &GlyphState,
    raw_strokes: &Value,
    opts: &ApplyDrawingOptions,
) -> ApplyDrawingResult {
    let (normalized, geom) = match validate_and_normalize_value(raw_strokes) {
        Ok(ok) => ok,
        Err(reason) => return ApplyDrawingResult::Rejected { accepted: false, reason, state: state.clone() },
    };

    let region = opts.region.as_deref().unwrap_or("other");
    let now_iso = opts.now_iso.as_deref().unwrap_or("");
    let pull = opts.pull.unwrap_or(PULL);

    let resampled: Vec<Stroke> = normalized.iter().map(|s| resample(s, POINTS)).collect();
    let mut groups = state.groups.clone();
    let order_variants = state.order_variants.clone();
    let mut order_timeline = state.order_timeline.clone();

    let prev_dom_key = dominant_group_key(&groups);
    let prev_dom_group = prev_dom_key.as_deref().and_then(|k| groups.get(k));
    let dom_count = group_support(prev_dom_group);
    let prev_strokes = state.mean_strokes.clone();
    let dom_mean_strokes = prev_dom_group.map(mean_of_group).unwrap_or_else(|| prev_strokes.clone());

    let sc = resampled.len();
    let scribble_against_existing = prev_dom_group.is_some() && is_scribble_geometry(&geom, sc);
    let low_shape_sim = prev_dom_group.is_some() && dom_count >= 4.0 && shape_similarity(&normalized, &dom_mean_strokes) < MIN_SHAPE_SIM_LIVE;

    let (far_gate, max_stroke_gate) = (far_dist_for(sc), max_stroke_far_for(sc));
    let same_count_keys: Vec<String> = groups.js_keys().into_iter().filter(|k| lines_of(k) == sc as i32).collect();
    let mut best: Option<BestMatch> = None;
    let mut max_same_support = 0.0f64;

    for key in &same_count_keys {
        let group = groups.get(key).unwrap();
        max_same_support = max_same_support.max(group_support(Some(group)));
        let mean = mean_of_group(group);
        let m = line_up_with_order(&resampled, &mean, false, false);
        let (far, max_sf) = (m.cost_dist, m.max_stroke_cost);
        let (min_cos, meas) = stroke_tangent_stats(&m.unwarped, &mean);
        let share_diff = ink_share_diff(&m.unwarped, &mean);
        let within_std = far <= far_gate && max_sf <= max_stroke_gate && min_cos >= MIN_STROKE_TANGENT_COS;
        let mut cached_sim: Option<f64> = None;
        let mut get_sim = || *cached_sim.get_or_insert_with(|| shape_similarity(&normalized, &mean));
        let within_high_agree = !within_std && far <= FAR_DIST && max_sf <= MAX_STROKE_FAR && min_cos >= HIGH_AGREE_MIN_COS && get_sim() >= HIGH_AGREE_SIM;
        let within_high_tan = !within_std && !within_high_agree && meas >= 1 && min_cos >= HIGH_TANGENT_COS
            && share_diff <= HIGH_TANGENT_MAX_SHARE_DIFF && far <= HIGH_TANGENT_FAR_DIST && max_sf <= HIGH_TANGENT_MAX_STROKE
            && get_sim() >= MIN_SHAPE_SIM_BATCH;
        let alike = share_diff <= SPLIT_SHARE && (within_std || within_high_agree || within_high_tan);
        let take = match &best {
            None => true,
            Some(cur) => (alike && !cur.alike) || (alike == cur.alike && far < cur.far),
        };
        if take { best = Some(BestMatch { key: key.clone(), match_res: m, far, max_stroke_far: max_sf, alike }); }
    }

    let is_extreme = best.as_ref().is_some_and(|b| {
        let b_sup = group_support(groups.get(&b.key));
        !b.alike && (b_sup.max(max_same_support) >= 3.0 || same_count_keys.len() >= MAX_FORMS)
            && (b.far > OUTLIER_SKIP_FAR || b.max_stroke_far > OUTLIER_SKIP_MAX_STROKE_FAR)
    });
    let is_cap_overflow = best.as_ref().is_some_and(|b| !b.alike && same_count_keys.len() >= MAX_FORMS);
    let outlier_skipped = scribble_against_existing || low_shape_sim || is_extreme || is_cap_overflow;

    let mut matched_group_key: Option<String> = None;
    let mut recorded_order: Vec<usize>;
    let avg_distance: i64;

    if outlier_skipped {
        recorded_order = best.as_ref().map_or_else(|| (0..sc).collect(), |b| b.match_res.drawn_order_of_canonical.clone());
        avg_distance = best.as_ref().map_or(0, |b| js_round_i64(b.far));
    } else if let Some(b) = best.as_ref().filter(|b| b.alike) {
        recorded_order = b.match_res.drawn_order_of_canonical.clone();
        avg_distance = js_round_i64(b.far);
        add_to_group(groups.get_mut(&b.key).unwrap(), &b.match_res.aligned, huber_weight(b.far), 1.0);
        matched_group_key = Some(merge_near_groups(&mut groups, &b.key));
    } else {
        let mut key = sc.to_string();
        let mut i = 1usize;
        while groups.contains_key(&key) { key = format!("{sc}.{i}"); i += 1; }
        matched_group_key = Some(key.clone());
        recorded_order = (0..sc).collect();
        avg_distance = best.as_ref().map_or(0, |b| js_round_i64(b.far));
        let sum = resampled.iter().map(|l| l.iter().map(|&[x, y]| [tenth(x), tenth(y)]).collect()).collect();
        groups.insert(key, StrokeGroup { n: 1.0, count: Some(1.0), sum });
    }

    let (new_dom_key, mut mean_strokes) = extract_mean_strokes(&groups);
    let new_drawing_count = state.drawing_count + 1;
    let dom_sc = mean_strokes.len();
    let is_scribble = is_scribble_geometry(&geom, sc);

    if !outlier_skipped && !is_scribble && sc != dom_sc && dom_sc > 0 {
        if let Some(ref dom_k) = new_dom_key {
            if let Some(dom_grp) = groups.get(dom_k) {
                let dom_mean = mean_of_group(dom_grp);
                if shape_similarity(&normalized, &dom_mean) >= MIN_SHAPE_SIM_BATCH {
                    let cross = align_cross_stroke_drawing_to_canonical(&normalized, &prepare_cross_targets(&dom_mean, None));
                    if cross.accepted {
                        let dom_mut = groups.get_mut(dom_k).unwrap();
                        add_partial_to_group(dom_mut, &cross.matches);
                        mean_strokes = simplify_sum_to_strokes(&dom_mut.sum, dom_mut.n);
                    }
                }
            }
        }
    }

    let contributed = matched_group_key.is_some() && matched_group_key == new_dom_key && sc == dom_sc;

    let mut record_order = false;
    if sc == dom_sc {
        if let Some(ref dom_k) = new_dom_key {
            if let Some(dom_grp) = groups.get(dom_k) {
                if contributed && best.as_ref().is_none_or(|b| b.key == *dom_k) {
                    record_order = recorded_order.len() == dom_sc;
                } else {
                    let dom_mean = mean_of_group(dom_grp);
                    let fresh_match;
                    let dom_match = match &best {
                        Some(b) if b.key == *dom_k => &b.match_res,
                        _ => { fresh_match = line_up_with_order(&resampled, &dom_mean, false, true); &fresh_match }
                    };
                    let allow_order = contributed
                        || (!is_scribble
                            && shape_similarity(&normalized, &dom_mean) >= MIN_SHAPE_SIM_LIVE
                            && dom_match.cost_dist <= OUTLIER_SKIP_FAR
                            && dom_match.max_stroke_cost <= OUTLIER_SKIP_MAX_STROKE_FAR);
                    if allow_order {
                        recorded_order = dom_match.drawn_order_of_canonical.clone();
                        record_order = recorded_order.len() == dom_sc;
                    }
                }
            }
        }
    } else if let Some(ref mk) = matched_group_key {
        let mk_lines = lines_of(mk);
        if mk_lines != dom_sc as i32 && recorded_order.len() as i32 == mk_lines { record_order = true; }
    }

    let order_key = order_key_from_array(&recorded_order);
    let adv = advance_order_state(&order_variants, &mut order_timeline, &AdvanceOrderInput {
        dom_stroke_count: dom_sc, recorded_stroke_count: recorded_order.len(), order_key: &order_key,
        record_order, region, now_iso, pull, drawing_count: new_drawing_count, force_snapshot: false,
    });

    let group_switched = prev_dom_key.is_some() && prev_dom_key != new_dom_key;
    let next_state = GlyphState {
        glyph_id: state.glyph_id.clone(), char: state.char.clone(), drawing_count: new_drawing_count,
        stroke_count: dom_sc, dominant_group_key: new_dom_key, groups, mean_strokes: mean_strokes.clone(),
        consensus_order: adv.consensus_order, dominant_share: adv.dominant_share,
        order_variants: adv.pruned_variants, order_timeline,
        algo_version: if state.drawing_count > 0 { state.algo_version } else { ALGO_VERSION },
        updated_at: Some(now_iso.to_string()),
    };

    ApplyDrawingResult::Accepted {
        accepted: true,
        state: next_state,
        summary: ApplyDrawingSummary {
            matched_consensus: !outlier_skipped && contributed && order_key == adv.dominant_key,
            matched_order: order_key, consensus_order: adv.dominant_key, order_switched: adv.order_switched,
            dominant_share: adv.dominant_share, avg_distance, before_strokes: prev_strokes,
            after_strokes: mean_strokes, drawn_normalized: normalized, group_switched,
            outlier_skipped_from_mean: outlier_skipped,
        },
    }
}
