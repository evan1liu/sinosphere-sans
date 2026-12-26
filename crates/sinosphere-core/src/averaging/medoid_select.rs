//! Winning Stroke-Count Bucket Selection & Inter-Human Consistency Guard (`averagingMedoid.ts`).

use super::medoid::{bucket_coherent_support, EvaluatedBucket};
use crate::averaging::types::{
    far_dist_for, CONSISTENT_CURSIVE_DIST_RATIO, CONSISTENT_CURSIVE_MAX_SHARP,
    CONSISTENT_CURSIVE_MIN_TIGHT, MIN_SHAPE_SIM_BATCH, SCRIBBLE_TIE_GAP, TIGHT_DIST_TIE_GAP,
};

pub fn has_strong_inter_human_consistency(b: &EvaluatedBucket) -> bool {
    if b.tight_size < CONSISTENT_CURSIVE_MIN_TIGHT { return false; }
    if !b.tight_median_dist.is_finite() { return false; }
    if b.tight_median_dist > far_dist_for(b.stroke_count) * CONSISTENT_CURSIVE_DIST_RATIO { return false; }
    if b.tight_max_sharp > CONSISTENT_CURSIVE_MAX_SHARP as f64 { return false; }
    if b.tight_size.saturating_sub(b.tight_scribble_count) < CONSISTENT_CURSIVE_MIN_TIGHT { return false; }
    if b.tight_ref_sim.is_some_and(|r| r < MIN_SHAPE_SIM_BATCH) { return false; }
    true
}

fn pick_best_bucket<'a>(pool: &[&'a EvaluatedBucket], ref_sc: usize) -> &'a EvaluatedBucket {
    let consistent: Vec<&EvaluatedBucket> = pool.iter().copied().filter(|b| has_strong_inter_human_consistency(b)).collect();
    let base: &[&EvaluatedBucket] = if !consistent.is_empty() { &consistent } else { pool };
    let min_scribble = base.iter().fold(f64::INFINITY, |m, b| m.min(b.tight_scribble));
    let clean: Vec<&EvaluatedBucket> = base.iter().copied().filter(|b| b.tight_scribble <= min_scribble + SCRIBBLE_TIE_GAP).collect();
    let min_dist = clean.iter().fold(f64::INFINITY, |m, b| m.min(b.tight_median_dist));
    let mut tight: Vec<&EvaluatedBucket> = if min_dist.is_finite() {
        clean.into_iter().filter(|b| b.tight_median_dist <= min_dist + TIGHT_DIST_TIE_GAP).collect()
    } else {
        clean
    };
    tight.sort_by(|a, b| {
        if let (Some(ra), Some(rb)) = (a.tight_ref_sim, b.tight_ref_sim) {
            if (ra - rb).abs() > 0.08 { return rb.total_cmp(&ra); }
        }
        if ref_sc > 0 {
            let da = a.stroke_count.abs_diff(ref_sc);
            let db = b.stroke_count.abs_diff(ref_sc);
            if da != db { return da.cmp(&db); }
        }
        b.stroke_count.cmp(&a.stroke_count)
            .then_with(|| b.tight_size.cmp(&a.tight_size))
            .then_with(|| a.tight_median_dist.total_cmp(&b.tight_median_dist))
            .then_with(|| a.tight_scribble.total_cmp(&b.tight_scribble))
            .then_with(|| b.m.cmp(&a.m))
    });
    tight[0]
}

pub fn select_winning_bucket(evaluated: &[EvaluatedBucket], max_support: usize, ref_sc: usize) -> usize {
    let top_pool: Vec<&EvaluatedBucket> = evaluated.iter().filter(|b| bucket_coherent_support(b) == max_support).collect();
    let mut winner = pick_best_bucket(&top_pool, ref_sc);

    if max_support == 3 && !has_strong_inter_human_consistency(winner) {
        let runners: Vec<&EvaluatedBucket> = evaluated.iter().filter(|b| {
            bucket_coherent_support(b) == max_support - 1
                && ((b.tight_scribble + SCRIBBLE_TIE_GAP * 2.0 <= winner.tight_scribble
                    && b.tight_median_dist <= winner.tight_median_dist)
                    || (b.tight_median_dist <= winner.tight_median_dist * 0.72
                        && b.tight_scribble <= winner.tight_scribble + SCRIBBLE_TIE_GAP))
        }).collect();
        if !runners.is_empty() { winner = pick_best_bucket(&runners, ref_sc); }
    }

    let winner_support = bucket_coherent_support(winner);
    let winner_is_cursive = winner.tight_max_sharp >= 3.0
        || winner.tight_scribble > 650.0
        || (ref_sc >= 3 && winner.stroke_count <= ref_sc - 3 && winner.tight_scribble > 480.0);
    let winner_is_merged_messy = !winner_is_cursive && winner.tight_size <= 3 && (winner.tight_scribble > 360.0 || winner.tight_max_sharp >= 1.0);

    if max_support <= 4 && !has_strong_inter_human_consistency(winner) && (winner_is_cursive || winner_is_merged_messy) {
        let clean_higher: Vec<&EvaluatedBucket> = evaluated.iter().filter(|b| {
            !std::ptr::eq(*b, winner)
                && b.stroke_count > winner.stroke_count
                && b.tight_scribble <= 420.0
                && b.tight_max_sharp <= 1.0
                && if winner_is_cursive {
                    b.tight_scribble + 200.0 <= winner.tight_scribble
                } else {
                    b.tight_scribble <= 360.0
                        && b.tight_max_sharp <= winner.tight_max_sharp
                        && b.tight_scribble + 120.0 <= winner.tight_scribble
                        && (bucket_coherent_support(b) >= 2 || b.m >= winner.m)
                }
        }).collect();
        let strong_clean: Vec<&EvaluatedBucket> = clean_higher.iter().copied().filter(|b| bucket_coherent_support(b) >= 2).collect();
        let clean_higher_total: usize = clean_higher.iter().map(|b| b.m).sum();
        let severe_cursive = winner.tight_max_sharp >= 3.0 || winner.tight_scribble > 900.0;

        if !strong_clean.is_empty() {
            let max_clean_sup = strong_clean.iter().map(|b| bucket_coherent_support(b)).max().unwrap();
            let pool: Vec<&EvaluatedBucket> = strong_clean.into_iter().filter(|b| bucket_coherent_support(b) == max_clean_sup).collect();
            winner = pick_best_bucket(&pool, ref_sc);
        } else if winner_is_cursive && !clean_higher.is_empty() && (clean_higher_total >= winner_support || (severe_cursive && clean_higher_total >= 1)) {
            let max_m = clean_higher.iter().map(|b| b.m).max().unwrap();
            let pool: Vec<&EvaluatedBucket> = clean_higher.into_iter().filter(|b| b.m == max_m).collect();
            winner = pick_best_bucket(&pool, ref_sc);
        } else if winner_is_merged_messy && winner_support <= 2 {
            let eq_clean: Vec<&EvaluatedBucket> = clean_higher.into_iter().filter(|b| b.m >= winner.m && b.tight_scribble + 140.0 <= winner.tight_scribble).collect();
            if !eq_clean.is_empty() {
                let max_m = eq_clean.iter().map(|b| b.m).max().unwrap();
                let pool: Vec<&EvaluatedBucket> = eq_clean.into_iter().filter(|b| b.m == max_m).collect();
                winner = pick_best_bucket(&pool, ref_sc);
            }
        }
    }

    evaluated.iter().position(|b| std::ptr::eq(b, winner)).unwrap_or(0)
}
