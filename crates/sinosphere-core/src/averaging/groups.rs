//! Stroke Group Aggregation, Dominance Selection, Merging & Simplification (`averagingGroups.ts`).

use crate::averaging::align::line_up_with_order;
use crate::averaging::models::StrokeGroup;
use crate::averaging::types::{
    lines_of, merge_dist_for, merge_max_stroke_for, OrderedMap, CONSISTENT_CURSIVE_MAX_SHARP,
    CONSISTENT_CURSIVE_MIN_TIGHT, MAX_GROUP_WEIGHT, MAX_SUB_CLUSTERS, MIN_STROKE_TANGENT_COS,
    SCRIBBLE_TIE_GAP, SPLIT_SHARE,
};
use crate::binary::{round4, tenth};
use crate::geometry::{
    analyze_stroke_geometry, ink_share_diff, min_stroke_tangent_cos, simplify, stroke_length,
    Stroke, DOT_LEN,
};
use std::collections::BTreeMap;

#[inline]
pub fn group_support(group: Option<&StrokeGroup>) -> f64 {
    let Some(g) = group else { return 0.0; };
    match g.count {
        Some(c) if c.is_finite() => c,
        _ => if g.n.is_finite() { g.n } else { 0.0 },
    }
}

pub fn mean_of_group(group: &StrokeGroup) -> Vec<Stroke> {
    group.sum.iter().map(|line| line.iter().map(|&[x, y]| [x / group.n, y / group.n]).collect()).collect()
}

pub fn add_to_group(group: &mut StrokeGroup, lines: &[Stroke], weight: f64, count_delta: f64) {
    let prev_count = group_support(Some(group));
    for (i, line) in group.sum.iter_mut().enumerate() {
        for (j, pt) in line.iter_mut().enumerate() {
            pt[0] = tenth(pt[0] + lines[i][j][0] * weight);
            pt[1] = tenth(pt[1] + lines[i][j][1] * weight);
        }
    }
    group.n = round4(group.n + weight);
    group.count = Some(round4(prev_count + count_delta));
    if group.n > MAX_GROUP_WEIGHT {
        let scale = MAX_GROUP_WEIGHT / group.n;
        for line in &mut group.sum {
            for pt in line {
                pt[0] = tenth(pt[0] * scale);
                pt[1] = tenth(pt[1] * scale);
            }
        }
        group.n = MAX_GROUP_WEIGHT;
    }
}

pub fn add_partial_to_group(group: &mut StrokeGroup, matches: &[Option<crate::averaging::cursive::CrossStrokeMatch>]) {
    let old_n = group.n;
    if !(old_n > 0.0) || matches.len() != group.sum.len() { return; }
    let weight_sum: f64 = matches.iter().filter_map(|m| m.as_ref().map(|x| x.weight)).sum();
    if weight_sum <= 0.0 { return; }
    let avg_w = weight_sum / matches.len() as f64;
    let new_n = MAX_GROUP_WEIGHT.min(round4(old_n + avg_w));
    let scale_unmatched = new_n / old_n;
    for (line, m) in group.sum.iter_mut().zip(matches.iter()) {
        if let Some(cm) = m {
            let w = cm.weight;
            let inv = new_n / (old_n + w);
            for (pt, &ap) in line.iter_mut().zip(cm.aligned.iter()) {
                pt[0] = tenth((pt[0] + ap[0] * w) * inv);
                pt[1] = tenth((pt[1] + ap[1] * w) * inv);
            }
        } else if scale_unmatched != 1.0 {
            for pt in line.iter_mut() {
                pt[0] = tenth(pt[0] * scale_unmatched);
                pt[1] = tenth(pt[1] * scale_unmatched);
            }
        }
    }
    group.n = new_n;
}

pub fn fade_groups(groups: &mut OrderedMap<StrokeGroup>, pull: f64) {
    let keep = 1.0 - pull;
    let keys = groups.js_keys();
    for key in keys {
        let remove = {
            let g = groups.get_mut(&key).unwrap();
            g.n = round4(g.n * keep);
            if g.n < 0.02 {
                true
            } else {
                for line in &mut g.sum {
                    for pt in line {
                        pt[0] = tenth(pt[0] * keep);
                        pt[1] = tenth(pt[1] * keep);
                    }
                }
                false
            }
        };
        if remove { groups.remove(&key); }
    }
}

pub fn merge_near_groups(groups: &mut OrderedMap<StrokeGroup>, key: &str) -> String {
    if !groups.contains_key(key) { return key.to_string(); }
    let sc = lines_of(key);
    if sc <= 0 { return key.to_string(); }
    let (merge_dist, merge_max) = (merge_dist_for(sc as usize), merge_max_stroke_for(sc as usize));
    let keys = groups.js_keys();
    for other in keys {
        if other == key || lines_of(&other) != sc { continue; }
        let gk = groups.get(key).unwrap();
        let go = groups.get(&other).unwrap();
        let (sk, so) = (group_support(Some(gk)), group_support(Some(go)));
        let (big, small) = if sk > so || (sk == so && gk.n >= go.n) {
            (key.to_string(), other)
        } else {
            (other, key.to_string())
        };
        let to = mean_of_group(groups.get(&big).unwrap());
        let from = mean_of_group(groups.get(&small).unwrap());
        let m = line_up_with_order(&from, &to, false, false);
        if m.cost_dist > merge_dist
            || m.max_stroke_cost > merge_max
            || min_stroke_tangent_cos(&m.unwarped, &to) < MIN_STROKE_TANGENT_COS
            || ink_share_diff(&m.unwarped, &to) > SPLIT_SHARE / 2.0
        {
            continue;
        }
        let small_grp = groups.remove(&small).unwrap();
        let small_sup = group_support(Some(&small_grp));
        add_to_group(groups.get_mut(&big).unwrap(), &m.aligned, small_grp.n, small_sup);
        return merge_near_groups(groups, &big);
    }
    key.to_string()
}

#[derive(Clone)]
struct GroupEntry {
    key: String,
    sup: f64,
    eff_sup: f64,
    n: f64,
    lines: i32,
    num: f64,
    scribble: f64,
    max_sharp: usize,
}

fn pick_best_entry(pool: &[&GroupEntry]) -> GroupEntry {
    let best_eff = pool.iter().fold(f64::NEG_INFINITY, |m, e| m.max(e.eff_sup));
    let top_eff: Vec<&GroupEntry> = pool.iter().copied().filter(|e| (e.eff_sup - best_eff).abs() < 1e-6).collect();
    if top_eff.len() == 1 { return top_eff[0].clone(); }
    let best_n = top_eff.iter().fold(f64::NEG_INFINITY, |m, e| m.max(e.n));
    let tied: Vec<&GroupEntry> = top_eff.into_iter().filter(|e| (e.n - best_n).abs() < 1e-6).collect();
    if tied.len() == 1 { return tied[0].clone(); }
    let min_curl = tied.iter().fold(f64::INFINITY, |m, e| m.min(e.scribble));
    let mut cands: Vec<&GroupEntry> = tied.into_iter().filter(|e| e.scribble <= min_curl + SCRIBBLE_TIE_GAP).collect();
    cands.sort_by(|a, b| b.lines.cmp(&a.lines).then_with(|| a.num.total_cmp(&b.num)));
    cands[0].clone()
}

pub fn dominant_group_key(groups: &OrderedMap<StrokeGroup>) -> Option<String> {
    let keys: Vec<String> = groups.js_keys().into_iter().filter(|k| groups.get(k).is_some_and(|g| g.n > 0.0)).collect();
    if keys.is_empty() { return None; }
    if keys.len() == 1 { return Some(keys[0].clone()); }

    let mut entries: Vec<GroupEntry> = keys.into_iter().map(|key| {
        let g = groups.get(&key).unwrap();
        let sup = group_support(Some(g));
        let (scribble, max_sharp) = if !g.sum.is_empty() {
            let geom = analyze_stroke_geometry(&mean_of_group(g));
            (geom.scribble_score, geom.max_sharp)
        } else {
            (0.0, 0)
        };
        let num = key.parse::<f64>().unwrap_or(f64::NAN);
        GroupEntry { lines: lines_of(&key), key, sup, eff_sup: sup, n: g.n, num, scribble, max_sharp }
    }).collect();

    let snapshot = entries.clone();
    for (idx, e) in entries.iter_mut().enumerate() {
        let uncorroborated = e.sup < CONSISTENT_CURSIVE_MIN_TIGHT as f64 || e.max_sharp > CONSISTENT_CURSIVE_MAX_SHARP;
        if uncorroborated && (e.max_sharp >= 3 || e.scribble > 1000.0 || (e.scribble > 650.0 && e.max_sharp >= 2)) {
            let has_clean_higher = snapshot.iter().enumerate().any(|(j, r)| {
                j != idx && r.lines > e.lines && r.scribble <= 420.0 && r.max_sharp <= 1 && r.scribble + 250.0 <= e.scribble
            });
            if has_clean_higher {
                e.eff_sup = e.sup * if e.max_sharp >= 3 || e.scribble > 1000.0 { 0.25 } else { 0.45 };
            }
        }
    }

    let mut by_sc: BTreeMap<i32, Vec<&GroupEntry>> = BTreeMap::new();
    for e in &entries { by_sc.entry(e.lines).or_default().push(e); }

    let bucket_winners: Vec<(GroupEntry, f64)> = by_sc.values().map(|bucket_entries| {
        let primary = pick_best_entry(bucket_entries);
        let mut coherent: Vec<&GroupEntry> = bucket_entries.iter().copied().filter(|e| e.sup >= 2.0 && e.eff_sup >= 1.5).collect();
        coherent.sort_by(|a, b| b.eff_sup.total_cmp(&a.eff_sup).then_with(|| b.n.total_cmp(&a.n)));
        let coherent_sum: f64 = coherent.into_iter().take(MAX_SUB_CLUSTERS).map(|e| e.eff_sup).sum();
        let sup = primary.eff_sup.max(coherent_sum);
        (primary, sup)
    }).collect();

    let max_sup = bucket_winners.iter().fold(f64::NEG_INFINITY, |m, (_, s)| m.max(*s));
    let top_sup: Vec<&GroupEntry> = bucket_winners.iter().filter(|(_, s)| (*s - max_sup).abs() < 1e-6).map(|(p, _)| p).collect();
    if top_sup.len() == 1 { return Some(top_sup[0].key.clone()); }

    let max_n = top_sup.iter().fold(f64::NEG_INFINITY, |m, e| m.max(e.n));
    let tied: Vec<&GroupEntry> = top_sup.into_iter().filter(|e| (e.n - max_n).abs() < 1e-6).collect();
    if tied.len() == 1 { return Some(tied[0].key.clone()); }

    let min_curl = tied.iter().fold(f64::INFINITY, |m, e| m.min(e.scribble));
    let mut cands: Vec<&GroupEntry> = tied.into_iter().filter(|e| e.scribble <= min_curl + SCRIBBLE_TIE_GAP).collect();
    cands.sort_by(|a, b| b.lines.cmp(&a.lines).then_with(|| a.num.total_cmp(&b.num)));
    Some(cands[0].key.clone())
}

pub fn simplify_sum_to_strokes(sum: &[Stroke], n: f64) -> Vec<Stroke> {
    sum.iter().map(|line| {
        let mean: Stroke = line.iter().map(|&[x, y]| [tenth(x / n), tenth(y / n)]).collect();
        if stroke_length(&mean) < DOT_LEN {
            let (mut cx, mut cy) = (0.0, 0.0);
            let inv = 1.0 / (mean.len() as f64);
            for &[x, y] in &mean { cx += x * inv; cy += y * inv; }
            vec![[tenth(cx), tenth(cy)], [tenth(cx + 1.5), tenth(cy + 1.5)]]
        } else {
            simplify(&mean, 1.8).into_iter().map(|[x, y]| [tenth(x), tenth(y)]).collect()
        }
    }).collect()
}

pub fn extract_mean_strokes(groups: &OrderedMap<StrokeGroup>) -> (Option<String>, Vec<Stroke>) {
    let Some(pick) = dominant_group_key(groups) else { return (None, Vec::new()); };
    let Some(g) = groups.get(&pick) else { return (None, Vec::new()); };
    let strokes = simplify_sum_to_strokes(&g.sum, g.n);
    (Some(pick), strokes)
}
