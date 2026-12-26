//! Hungarian optimal bipartite assignment and Sakoe-Chiba banded DTW warp.

use crate::averaging::types::BAND;
use crate::geometry::{Point, Stroke, POINTS};

pub fn hungarian_match(cost_matrix: &[Vec<f64>]) -> Vec<usize> {
    let n = cost_matrix.len();
    if n == 0 { return Vec::new(); }
    let mut flat = Vec::with_capacity(n * n);
    for row in cost_matrix { flat.extend_from_slice(row); }
    hungarian_match_flat(&flat, n)
}

pub fn hungarian_match_flat(cost_flat: &[f64], n: usize) -> Vec<usize> {
    if n == 0 { return Vec::new(); }
    let (mut u, mut v) = (vec![0.0f64; n + 1], vec![0.0f64; n + 1]);
    let (mut p, mut way) = (vec![0usize; n + 1], vec![0usize; n + 1]);
    let (mut minv, mut used) = (vec![0.0f64; n + 1], vec![false; n + 1]);

    for i in 1..=n {
        p[0] = i;
        let mut j0 = 0usize;
        minv.fill(f64::INFINITY);
        used.fill(false);
        loop {
            used[j0] = true;
            let i0 = p[j0];
            let (mut delta, mut j1) = (f64::INFINITY, 0usize);
            let row = &cost_flat[(i0 - 1) * n..i0 * n];
            for j in 1..=n {
                if !used[j] {
                    let cur = row[j - 1] - u[i0] - v[j];
                    if cur < minv[j] { minv[j] = cur; way[j] = j0; }
                    if minv[j] < delta { delta = minv[j]; j1 = j; }
                }
            }
            for j in 0..=n {
                if used[j] { u[p[j]] += delta; v[j] -= delta; } else { minv[j] -= delta; }
            }
            j0 = j1;
            if p[j0] == 0 { break; }
        }
        loop {
            let j1 = way[j0];
            p[j0] = p[j1];
            j0 = j1;
            if j0 == 0 { break; }
        }
    }
    let mut assign = vec![0usize; n];
    for j in 1..=n {
        if p[j] > 0 { assign[p[j] - 1] = j - 1; }
    }
    assign
}

type WarpBufs<'a> = (&'a mut [f64], &'a mut [u8], &'a mut [f64], &'a mut [f64], &'a mut [u16]);

pub fn warp(line: &[Point], to: &[Point]) -> Stroke {
    let n = to.len();
    let (mut cost_s, mut from_s) = ([0.0f64; POINTS * POINTS], [0u8; POINTS * POINTS]);
    let (mut sx_s, mut sy_s, mut sc_s) = ([0.0f64; POINTS], [0.0f64; POINTS], [0u16; POINTS]);
    let (mut cost_v, mut from_v, mut sx_v, mut sy_v, mut sc_v);
    let (cost, from, sx, sy, sc): WarpBufs<'_> = if n <= POINTS {
        (&mut cost_s[..n * n], &mut from_s[..n * n], &mut sx_s[..n], &mut sy_s[..n], &mut sc_s[..n])
    } else {
        cost_v = vec![0.0f64; n * n];
        from_v = vec![0u8; n * n];
        sx_v = vec![0.0f64; n];
        sy_v = vec![0.0f64; n];
        sc_v = vec![0u16; n];
        (&mut cost_v, &mut from_v, &mut sx_v, &mut sy_v, &mut sc_v)
    };

    for i in 0..n {
        let row = i * n;
        let j_start = i.saturating_sub(BAND);
        let j_end = (i + BAND).min(n - 1);
        let (lx, ly) = (line[i][0], line[i][1]);
        for j in j_start..=j_end {
            let (dx, dy) = (lx - to[j][0], ly - to[j][1]);
            let dist = (dx * dx + dy * dy).sqrt();
            if i == 0 && j == 0 { cost[0] = dist; continue; }
            let diag = if i > 0 && j > 0 { cost[(i - 1) * n + j - 1] } else { f64::INFINITY };
            let up = if i > 0 && j <= i - 1 + BAND { cost[(i - 1) * n + j] } else { f64::INFINITY };
            let left = if j > 0 && j - 1 + BAND >= i { cost[row + j - 1] } else { f64::INFINITY };
            let (mut k, mut best) = (0u8, diag);
            if up < best { best = up; k = 1; }
            if left < best { best = left; k = 2; }
            cost[row + j] = best + dist;
            from[row + j] = k;
        }
    }
    let (mut i, mut j) = (n - 1, n - 1);
    loop {
        sx[j] += line[i][0];
        sy[j] += line[i][1];
        sc[j] += 1;
        if i == 0 && j == 0 { break; }
        match from[i * n + j] {
            0 => { i -= 1; j -= 1; }
            1 => { i -= 1; }
            _ => { j -= 1; }
        }
    }
    (0..n).map(|p| [sx[p] / sc[p] as f64, sy[p] / sc[p] as f64]).collect()
}
