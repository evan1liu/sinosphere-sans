//! Stroke-Order Variant Tracking, Overflow Pruning & Timeline Snapshots (`averagingGroups.ts`).

use crate::averaging::models::{OrderTimelineRecord, OrderVariantRecord};
use crate::averaging::types::{
    is_valid_order_region, OrderedMap, MAX_ORDER_VARIANTS, MAX_TIMELINE_POINTS, OVERFLOW_ORDER_KEY,
};
use crate::binary::{js_round_i64, round3};
use std::collections::BTreeMap;

pub fn order_key_from_array(order: &[usize]) -> String {
    order.iter().map(ToString::to_string).collect::<Vec<_>>().join("-")
}

pub fn parse_order_key(key: &str) -> Vec<usize> {
    if key.is_empty() || key == OVERFLOW_ORDER_KEY { return Vec::new(); }
    key.split('-').filter_map(|v| {
        let trimmed = v.trim_start();
        let end = trimmed.bytes().take_while(|b| b.is_ascii_digit()).count();
        if end == 0 { None } else { trimmed[..end].parse::<usize>().ok() }
    }).collect()
}

pub fn default_regions() -> BTreeMap<String, u64> {
    let mut m = BTreeMap::new();
    for k in ["cn", "jp", "kr", "tw", "hk", "other"] { m.insert(k.to_string(), 0); }
    m
}

fn merge_region_counts(target: &mut BTreeMap<String, u64>, source: &BTreeMap<String, u64>) {
    for (k, &v) in source {
        if v > 0 { *target.entry(k.clone()).or_insert(0) += v; }
    }
}

pub struct AdvanceOrderInput<'a> {
    pub dom_stroke_count: usize,
    pub recorded_stroke_count: usize,
    pub order_key: &'a str,
    pub record_order: bool,
    pub region: &'a str,
    pub now_iso: &'a str,
    pub pull: f64,
    pub drawing_count: usize,
    pub force_snapshot: bool,
}

pub struct AdvanceOrderOutput {
    pub pruned_variants: OrderedMap<OrderVariantRecord>,
    pub consensus_order: Vec<usize>,
    pub dominant_key: String,
    pub dominant_share: i64,
    pub order_switched: bool,
}

pub fn advance_order_state(
    order_variants: &OrderedMap<OrderVariantRecord>,
    order_timeline: &mut Vec<OrderTimelineRecord>,
    opts: &AdvanceOrderInput<'_>,
) -> AdvanceOrderOutput {
    let mut all_variants: OrderedMap<OrderVariantRecord> = OrderedMap::new();
    let mut overflow_record: Option<OrderVariantRecord> = None;

    for key in order_variants.js_keys() {
        let v = order_variants.get(&key).unwrap();
        if key == OVERFLOW_ORDER_KEY {
            if v.count > 0 && v.stroke_count.is_none_or(|sc| sc == opts.dom_stroke_count) {
                overflow_record = Some(OrderVariantRecord {
                    key: Some(OVERFLOW_ORDER_KEY.to_string()),
                    stroke_count: Some(opts.dom_stroke_count),
                    count: v.count,
                    weight: 0.0,
                    regions: v.regions.clone(),
                    first_seen_at: v.first_seen_at.clone(),
                    last_seen_at: v.last_seen_at.clone(),
                });
            }
            continue;
        }
        let k_len = parse_order_key(&key).len();
        if k_len == 0 { continue; }
        let mut copy = v.clone();
        if opts.record_order && k_len == opts.recorded_stroke_count {
            let base_w = if copy.weight != 0.0 { copy.weight } else if copy.count != 0 { copy.count as f64 } else { 1.0 };
            copy.weight = round3(base_w * (1.0 - opts.pull * 0.5));
        }
        all_variants.insert(key, copy);
    }

    if opts.record_order && !opts.order_key.is_empty() && opts.order_key != OVERFLOW_ORDER_KEY {
        let mut existing = all_variants.get(opts.order_key).cloned().unwrap_or_else(|| OrderVariantRecord {
            count: 0,
            weight: 0.0,
            regions: default_regions(),
            first_seen_at: Some(opts.now_iso.to_string()),
            last_seen_at: Some(opts.now_iso.to_string()),
            key: None,
            stroke_count: None,
        });
        existing.count += 1;
        existing.weight = round3(existing.weight + 1.0);
        existing.last_seen_at = Some(opts.now_iso.to_string());
        let reg_key = if is_valid_order_region(opts.region) { opts.region } else { "other" };
        *existing.regions.entry(reg_key.to_string()).or_insert(0) += 1;
        all_variants.insert(opts.order_key.to_string(), existing);
    }

    let mut all_dom: Vec<(String, OrderVariantRecord)> = all_variants.js_keys().into_iter()
        .filter(|k| parse_order_key(k).len() == opts.dom_stroke_count)
        .map(|k| (k.clone(), all_variants.get(&k).unwrap().clone()))
        .collect();
    all_dom.sort_by(|a, b| b.1.count.cmp(&a.1.count).then_with(|| b.1.weight.total_cmp(&a.1.weight)));

    let split_at = all_dom.len().min(MAX_ORDER_VARIANTS);
    let dropped_dom = all_dom.split_off(split_at);
    let dom_entries = all_dom;

    if !dropped_dom.is_empty() {
        let ov = overflow_record.get_or_insert_with(|| OrderVariantRecord {
            key: Some(OVERFLOW_ORDER_KEY.to_string()),
            stroke_count: Some(opts.dom_stroke_count),
            count: 0,
            weight: 0.0,
            regions: default_regions(),
            first_seen_at: Some(opts.now_iso.to_string()),
            last_seen_at: Some(opts.now_iso.to_string()),
        });
        for (_, dropped) in dropped_dom {
            ov.count += dropped.count;
            merge_region_counts(&mut ov.regions, &dropped.regions);
            if let Some(fs) = dropped.first_seen_at {
                if ov.first_seen_at.as_ref().is_none_or(|cur| fs < *cur) { ov.first_seen_at = Some(fs); }
            }
            if let Some(ls) = dropped.last_seen_at {
                if ov.last_seen_at.as_ref().is_none_or(|cur| ls > *cur) { ov.last_seen_at = Some(ls); }
            }
        }
    }

    let mut side_entries: Vec<(String, OrderVariantRecord)> = all_variants.js_keys().into_iter()
        .filter(|k| parse_order_key(k).len() != opts.dom_stroke_count)
        .map(|k| (k.clone(), all_variants.get(&k).unwrap().clone()))
        .collect();
    side_entries.sort_by(|a, b| b.1.count.cmp(&a.1.count).then_with(|| b.1.weight.total_cmp(&a.1.weight)));
    side_entries.truncate(24);

    let mut pruned_variants = OrderedMap::new();
    for (k, v) in &dom_entries { pruned_variants.insert(k.clone(), v.clone()); }
    for (k, v) in side_entries { pruned_variants.insert(k, v); }
    let overflow_count = overflow_record.as_ref().map_or(0, |o| o.count);
    if let Some(ov) = overflow_record {
        if ov.count > 0 { pruned_variants.insert(OVERFLOW_ORDER_KEY.to_string(), ov); }
    }

    let dom_sum: u64 = dom_entries.iter().map(|(_, v)| v.count).sum::<u64>() + overflow_count;
    let total_count = if dom_sum > 0 { dom_sum } else { 1 };
    let (consensus_order, dominant_share) = if let Some((top_k, top_v)) = dom_entries.first() {
        (parse_order_key(top_k), js_round_i64((top_v.count as f64 / total_count as f64) * 100.0))
    } else {
        ((0..opts.dom_stroke_count).collect(), 100)
    };

    let dominant_key = order_key_from_array(&consensus_order);
    let day_key: String = opts.now_iso.chars().take(10).collect();
    let (order_switched, should_snap) = if let Some(last) = order_timeline.last() {
        let switched = last.dominant_order != dominant_key;
        let last_day: String = last.at.as_deref().unwrap_or("").chars().take(10).collect();
        let snap = opts.force_snapshot
            || opts.drawing_count <= 8
            || switched
            || (last.dominant_share - dominant_share).abs() >= 4
            || opts.drawing_count.saturating_sub(last.drawing_count) >= 3
            || last_day != day_key;
        (switched, snap)
    } else {
        (false, true)
    };

    if should_snap {
        order_timeline.push(OrderTimelineRecord {
            at: Some(day_key),
            drawing_count: opts.drawing_count,
            dominant_order: dominant_key.clone(),
            dominant_share,
            top_orders: None,
            strokes: None,
        });
        if order_timeline.len() > MAX_TIMELINE_POINTS {
            let head = order_timeline[0].clone();
            let tail = order_timeline[order_timeline.len() - (MAX_TIMELINE_POINTS - 1)..].to_vec();
            order_timeline.clear();
            order_timeline.push(head);
            order_timeline.extend(tail);
        }
    }

    AdvanceOrderOutput { pruned_variants, consensus_order, dominant_key, dominant_share, order_switched }
}
