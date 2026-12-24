/**
 * Sinosphere Sans — Point-by-Point Stroke Averaging & Stroke Order Over Time Engine
 *
 * Inspired by Clément Rog's Community Sans (MIT License), adapted for multi-stroke
 * East Asian scripts (Hanzi, Kanji, Hanja, Kana, Bopomofo, Hangul):
 *   1. Validates and normalizes drawings into a 0..1000 em-box (preserving narrow/wide stroke proportions).
 *   2. Resamples every stroke to `POINTS` evenly spaced points along arc length.
 *   3. Aligns incoming strokes to the crowd's canonical strokes via exact Hungarian optimal
 *      bipartite matching (order-invariant shape alignment!) + Dynamic Time Warping (`warp`).
 *   4. Extracts the EXACT stroke order permutation the contributor used, updates exponential
 *      and cumulative stroke-order tallies (`orderVariants`), tracks regional habits, and appends
 *      chronological `orderTimeline` snapshots so users can inspect how both character shape and
 *      consensus stroke order evolve over time!
 */

export const BOX_SIZE = 1000;
export const POINTS = 48;
export const PULL = 0.2;
const BAND = 10;
const DOT_LEN = 26;
const CLOSED_RATIO = 0.16;
const SPLIT_SHARE = 0.34;
const MAX_FORMS = 4;
const FAR_DIST = 115; // in 0..1000 box units
const MERGE_DIST = 75;
const MAX_TIMELINE_POINTS = 36;
const MAX_ORDER_VARIANTS = 16;

export function strokeLength(line) {
  let d = 0;
  for (let i = 1; i < line.length; i++) {
    d += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
  }
  return d;
}

/**
 * Validate raw strokes from client input (reject empty, huge, out-of-bounds, or scribbles).
 */
export function validateStrokes(strokes) {
  if (!Array.isArray(strokes) || strokes.length < 1 || strokes.length > 32) {
    return { ok: false, reason: 'Draw between 1 and 32 strokes.' };
  }
  let totalPoints = 0;
  let totalInk = 0;
  for (const s of strokes) {
    if (!Array.isArray(s) || s.length < 1 || s.length > 600) {
      return { ok: false, reason: 'Invalid stroke geometry.' };
    }
    totalPoints += s.length;
    if (totalPoints > 3000) {
      return { ok: false, reason: 'Too many stroke points.' };
    }
    for (const pt of s) {
      if (
        !Array.isArray(pt) ||
        pt.length < 2 ||
        !Number.isFinite(pt[0]) ||
        !Number.isFinite(pt[1]) ||
        pt[0] < -50 ||
        pt[0] > BOX_SIZE + 50 ||
        pt[1] < -50 ||
        pt[1] > BOX_SIZE + 50
      ) {
        return { ok: false, reason: 'Stroke point out of drawing bounds.' };
      }
    }
    totalInk += Math.max(DOT_LEN * 0.5, strokeLength(s));
  }
  if (totalInk < 35) {
    return { ok: false, reason: 'Drawing is too small — draw clearly inside the square.' };
  }
  if (totalInk > 16000) {
    return { ok: false, reason: 'Too much ink — please draw just the requested character.' };
  }
  return { ok: true };
}

/**
 * Normalize raw strokes into a balanced 0..1000 square em-box with comfortable calligraphy margins.
 * Preserves aspect ratio and avoids over-stretching single flat/thin strokes like 一 or ー.
 */
export function fitBox(strokes) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const s of strokes) {
    for (const [x, y] of s) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  const w = Math.max(1, maxX - minX);
  const h = Math.max(1, maxY - minY);
  const targetSpan = 740;
  const maxDim = Math.max(w, h, 260);
  const scale = targetSpan / maxDim;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  return strokes.map((s) =>
    s.map(([x, y]) => [
      Math.round((500 + (x - cx) * scale) * 10) / 10,
      Math.round((500 + (y - cy) * scale) * 10) / 10,
    ])
  );
}

/** Resample a stroke polyline to `count` evenly spaced points along arc length. */
export function resample(line, count = POINTS) {
  const total = strokeLength(line);
  if (line.length < 2 || total < 1) {
    return Array.from({ length: count }, () => [line[0][0], line[0][1]]);
  }
  const out = [];
  let i = 1;
  let walked = 0;
  for (let k = 0; k < count; k++) {
    const want = (total * k) / (count - 1);
    let seg = Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
    while (i < line.length - 1 && walked + seg < want) {
      walked += seg;
      i++;
      seg = Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
    }
    const t = seg > 0 ? Math.min(1, Math.max(0, (want - walked) / seg)) : 0;
    const a = line[i - 1];
    const b = line[i];
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}

function pointGap(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    s += Math.hypot(a[i][0] - b[i][0], a[i][1] - b[i][1]);
  }
  return s;
}

function isClosed(line) {
  const total = strokeLength(line);
  return (
    total > DOT_LEN * 3 &&
    Math.hypot(line[0][0] - line[line.length - 1][0], line[0][1] - line[line.length - 1][1]) < total * CLOSED_RATIO
  );
}

function readings(line, closed) {
  const back = [...line].reverse();
  if (!closed) {
    return [
      { line, reversed: false },
      { line: back, reversed: true },
    ];
  }
  const out = [];
  const ring = line.slice(0, -1);
  const dirs = [
    { arr: ring, reversed: false },
    { arr: [...ring].reverse(), reversed: true },
  ];
  for (const { arr, reversed } of dirs) {
    for (let s = 0; s < arr.length; s += 3) {
      const turned = [...arr.slice(s), ...arr.slice(0, s)];
      out.push({ line: [...turned, turned[0]], reversed });
    }
  }
  return out;
}

/**
 * Exact Hungarian algorithm (Kuhn-Munkres) for minimum-cost bipartite matching on n x n cost matrix.
 * Runs in O(n^3) — sub-millisecond even for 24-stroke traditional Hanzi!
 * Returns array `assign` where `assign[row] = col`.
 */
export function hungarianMatch(costMatrix) {
  const n = costMatrix.length;
  if (n === 0) return [];
  const u = new Float64Array(n + 1);
  const v = new Float64Array(n + 1);
  const p = new Int32Array(n + 1);
  const way = new Int32Array(n + 1);

  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(n + 1).fill(Infinity);
    const used = new Uint8Array(n + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (!used[j]) {
          const cur = costMatrix[i0 - 1][j - 1] - u[i0] - v[j];
          if (cur < minv[j]) {
            minv[j] = cur;
            way[j] = j0;
          }
          if (minv[j] < delta) {
            delta = minv[j];
            j1 = j;
          }
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0 !== 0);
  }

  const assign = new Array(n);
  for (let j = 1; j <= n; j++) {
    if (p[j] > 0) assign[p[j] - 1] = j - 1;
  }
  return assign;
}

/**
 * Dynamic time warping within `BAND` so corresponding sub-segments align cleanly.
 */
export function warp(line, to) {
  const n = to.length;
  const cost = new Float64Array(n * n).fill(Infinity);
  const from = new Int8Array(n * n);

  for (let i = 0; i < n; i++) {
    const jStart = Math.max(0, i - BAND);
    const jEnd = Math.min(n - 1, i + BAND);
    for (let j = jStart; j <= jEnd; j++) {
      const dist = Math.hypot(line[i][0] - to[j][0], line[i][1] - to[j][1]);
      if (i === 0 && j === 0) {
        cost[0] = dist;
        continue;
      }
      const diag = i && j ? cost[(i - 1) * n + j - 1] : Infinity;
      const up = i ? cost[(i - 1) * n + j] : Infinity;
      const left = j ? cost[i * n + j - 1] : Infinity;
      let k = 0;
      let best = diag;
      if (up < best) {
        best = up;
        k = 1;
      }
      if (left < best) {
        best = left;
        k = 2;
      }
      cost[i * n + j] = best + dist;
      from[i * n + j] = k;
    }
  }

  const sum = Array.from({ length: n }, () => [0, 0, 0]);
  let i = n - 1;
  let j = n - 1;
  while (true) {
    sum[j][0] += line[i][0];
    sum[j][1] += line[i][1];
    sum[j][2] += 1;
    if (i === 0 && j === 0) break;
    const k = from[i * n + j];
    if (k === 0) {
      i--;
      j--;
    } else if (k === 1) {
      i--;
    } else {
      j--;
    }
  }
  return sum.map(([x, y, c]) => [x / c, y / c]);
}

/**
 * Align incoming `lines` (in contributor's drawn chronological order) to canonical `to`.
 * Returns:
 *   - aligned: strokes ordered to match canonical indices 0..k-1
 *   - drawnOrderOfCanonical: array where index `step` = which canonical stroke was drawn at chronological `step`!
 *   - canonicalToDrawn: array where index `c` = chronological step at which canonical stroke `c` was drawn
 *   - reversedFlags: boolean[] per canonical stroke
 */
export function lineUpWithOrder(lines, to, asDrawn = false) {
  const k = lines.length;
  const best = to.map((target) => {
    const closed = isClosed(target);
    return lines.map((line) => {
      let pick = line;
      let least = Infinity;
      let reversed = false;
      const cand = readings(line, !asDrawn && closed && isClosed(line));
      for (const r of cand) {
        const g = pointGap(r.line, target);
        if (g < least) {
          least = g;
          pick = r.line;
          reversed = r.reversed;
        }
      }
      return { line: pick, cost: least, reversed };
    });
  });

  const costMatrix = best.map((row) => row.map((cell) => cell.cost));
  const canonicalToDrawn = hungarianMatch(costMatrix);

  const drawnOrderOfCanonical = new Array(k);
  const reversedFlags = new Array(k);
  const aligned = canonicalToDrawn.map((drawnIdx, canonicalIdx) => {
    drawnOrderOfCanonical[drawnIdx] = canonicalIdx;
    reversedFlags[canonicalIdx] = best[canonicalIdx][drawnIdx].reversed;
    const matchedLine = best[canonicalIdx][drawnIdx].line;
    return asDrawn ? matchedLine : warp(matchedLine, to[canonicalIdx]);
  });

  return { aligned, drawnOrderOfCanonical, canonicalToDrawn, reversedFlags };
}

const tenth = (n) => Math.round(n * 10) / 10;
const linesOf = (key) => parseInt(key, 10);

function meanApart(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += pointGap(a[i], b[i]);
  }
  return sum / (a.length * POINTS);
}

function inkShareDiff(a, b) {
  const shares = (lines) => {
    const lens = lines.map((l) => Math.max(DOT_LEN, strokeLength(l)));
    const total = lens.reduce((s, v) => s + v, 0) || 1;
    return lens.map((v) => v / total);
  };
  const sa = shares(a);
  const sb = shares(b);
  let worst = 0;
  for (let i = 0; i < sa.length; i++) {
    const d = Math.abs(sa[i] - sb[i]);
    if (d > worst) worst = d;
  }
  return worst;
}

function meanOfGroup(group) {
  return group.sum.map((line) => line.map(([x, y]) => [x / group.n, y / group.n]));
}

function addToGroup(group, lines, count) {
  group.sum = group.sum.map((line, i) =>
    line.map(([x, y], j) => [tenth(x + lines[i][j][0] * count), tenth(y + lines[i][j][1] * count)])
  );
  group.n = Math.round((group.n + count) * 10000) / 10000;
}

export function fadeGroups(groups, pull = PULL) {
  const keep = 1 - pull;
  for (const key of Object.keys(groups)) {
    const g = groups[key];
    g.n = Math.round(g.n * keep * 10000) / 10000;
    if (g.n < 0.02) {
      delete groups[key];
      continue;
    }
    g.sum = g.sum.map((line) => line.map(([x, y]) => [tenth(x * keep), tenth(y * keep)]));
  }
}

function mergeNearGroups(groups, key) {
  if (!groups[key]) return;
  for (const other of Object.keys(groups)) {
    if (other === key || linesOf(other) !== linesOf(key)) continue;
    const [big, small] = groups[key].n >= groups[other].n ? [key, other] : [other, key];
    const to = meanOfGroup(groups[big]);
    const { aligned } = lineUpWithOrder(meanOfGroup(groups[small]), to);
    if (meanApart(aligned, to) > MERGE_DIST || inkShareDiff(aligned, to) > SPLIT_SHARE / 2) continue;
    addToGroup(groups[big], aligned, groups[small].n);
    delete groups[small];
    return mergeNearGroups(groups, big);
  }
}

/** Ramer-Douglas-Peucker simplification for crisp, compact SVG polylines. */
export function simplify(points, tolerance = 1.6) {
  if (points.length < 3) return points;
  const [ax, ay] = points[0];
  const [bx, by] = points[points.length - 1];
  const len = Math.hypot(bx - ax, by - ay);
  let worst = 0;
  let index = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i];
    const d = len
      ? Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len
      : Math.hypot(px - ax, py - ay);
    if (d > worst) {
      worst = d;
      index = i;
    }
  }
  if (worst <= tolerance) return [points[0], points[points.length - 1]];
  return [
    ...simplify(points.slice(0, index + 1), tolerance).slice(0, -1),
    ...simplify(points.slice(index), tolerance),
  ];
}

export function dominantGroupKey(groups) {
  let pick = null;
  for (const key of Object.keys(groups)) {
    if (
      !pick ||
      groups[key].n > groups[pick].n ||
      (groups[key].n === groups[pick].n && Number(key) < Number(pick))
    ) {
      pick = key;
    }
  }
  return pick;
}

export function extractMeanStrokes(groups) {
  const pick = dominantGroupKey(groups);
  if (!pick) return { key: null, strokes: [] };
  const { n, sum } = groups[pick];
  const strokes = sum.map((line) => {
    const mean = line.map(([x, y]) => [tenth(x / n), tenth(y / n)]);
    if (strokeLength(mean) < DOT_LEN) {
      const [cx, cy] = mean.reduce(
        ([ax, ay], p) => [ax + p[0] / mean.length, ay + p[1] / mean.length],
        [0, 0]
      );
      return [[tenth(cx), tenth(cy)], [tenth(cx + 1.5), tenth(cy + 1.5)]];
    }
    return simplify(mean, 1.8).map(([x, y]) => [tenth(x), tenth(y)]);
  });
  return { key: pick, strokes };
}

export function orderKeyFromArray(order) {
  return order.join('-');
}

export function parseOrderKey(key) {
  return String(key)
    .split('-')
    .map((v) => parseInt(v, 10))
    .filter((v) => Number.isFinite(v));
}

/**
 * Update a glyph's complete state (groups + meanStrokes + stroke order variants + order timeline)
 * when a new contributor drawing arrives!
 */
export function applyDrawingToGlyph(state, rawStrokes, { region = 'other', nowIso = new Date().toISOString(), pull = PULL } = {}) {
  const check = validateStrokes(rawStrokes);
  if (!check.ok) {
    return { accepted: false, reason: check.reason, state };
  }

  const normalized = fitBox(rawStrokes);
  const resampled = normalized.map((s) => resample(s, POINTS));
  const groups = structuredClone(state.groups || {});
  const orderVariants = structuredClone(state.orderVariants || {});
  const orderTimeline = Array.isArray(state.orderTimeline) ? structuredClone(state.orderTimeline) : [];

  const prevDomKey = dominantGroupKey(groups);
  const prevStrokes = state.meanStrokes || [];

  // Fade older drawings before adding new one (Community Sans 20% pull)
  if (Object.keys(groups).length > 0) {
    fadeGroups(groups, pull);
  }

  const sameCountKeys = Object.keys(groups).filter((k) => linesOf(k) === resampled.length);
  let best = null;
  for (const key of sameCountKeys) {
    const group = groups[key];
    const mean = meanOfGroup(group);
    const match = lineUpWithOrder(resampled, mean, false);
    const far = meanApart(match.aligned, mean);
    const alike = inkShareDiff(match.aligned, mean) <= SPLIT_SHARE && far <= FAR_DIST;
    if (!best || (alike && !best.alike) || (alike === best.alike && far < best.far)) {
      best = { key, group, match, far, alike };
    }
  }

  // Outlier guard: if there's an established glyph with >= 5 drawings and same stroke count,
  // reject extreme random scribbles far beyond reasonable writing variance.
  if (best && !best.alike && (state.drawingCount || 0) >= 5 && best.far > FAR_DIST * 2.1) {
    return {
      accepted: false,
      reason: 'That looked very far from the crowd’s strokes for this character. Try following the guide lightly!',
      state,
    };
  }

  let matchedGroupKey;
  let recordedOrder;
  let avgDistance = 0;

  if (best && (best.alike || sameCountKeys.length >= MAX_FORMS)) {
    matchedGroupKey = best.key;
    recordedOrder = best.match.drawnOrderOfCanonical;
    avgDistance = Math.round(best.far);
    addToGroup(best.group, best.match.aligned, 1);
    mergeNearGroups(groups, matchedGroupKey);
  } else {
    let key = String(resampled.length);
    for (let i = 1; key in groups; i++) key = `${resampled.length}.${i}`;
    matchedGroupKey = key;
    recordedOrder = resampled.map((_, idx) => idx);
    groups[key] = {
      n: 1,
      sum: resampled.map((line) => line.map(([x, y]) => [tenth(x), tenth(y)])),
    };
  }

  const { key: newDomKey, strokes: meanStrokes } = extractMeanStrokes(groups);
  const newDrawingCount = (state.drawingCount || 0) + 1;

  // Record stroke order into variants if this drawing belongs to the dominant stroke count
  const domStrokeCount = meanStrokes.length;
  const orderKey = orderKeyFromArray(recordedOrder);

  // Decay recency weights of existing order variants matching dominant stroke count
  const relevantVariants = {};
  for (const [k, v] of Object.entries(orderVariants)) {
    if (parseOrderKey(k).length === domStrokeCount) {
      relevantVariants[k] = {
        ...v,
        weight: Math.round((v.weight || v.count || 1) * (1 - pull * 0.5) * 1000) / 1000,
      };
    }
  }

  if (recordedOrder.length === domStrokeCount) {
    const existing = relevantVariants[orderKey] || {
      count: 0,
      weight: 0,
      regions: { cn: 0, jp: 0, kr: 0, tw: 0, hk: 0, other: 0 },
      firstSeenAt: nowIso,
      lastSeenAt: nowIso,
    };
    existing.count += 1;
    existing.weight = Math.round((existing.weight + 1) * 1000) / 1000;
    existing.lastSeenAt = nowIso;
    const regKey = ['cn', 'jp', 'kr', 'tw', 'hk', 'tw_hk', 'other'].includes(region) ? region : 'other';
    existing.regions = {
      ...(existing.regions || {}),
      [regKey]: (existing.regions?.[regKey] || 0) + 1,
    };
    relevantVariants[orderKey] = existing;
  }

  // Keep top MAX_ORDER_VARIANTS by count + weight
  const sortedVariantEntries = Object.entries(relevantVariants)
    .sort((a, b) => b[1].weight - a[1].weight || b[1].count - a[1].count)
    .slice(0, MAX_ORDER_VARIANTS);

  const prunedVariants = Object.fromEntries(sortedVariantEntries);

  // Determine consensus stroke order (highest recent weight, tie-broken by count)
  const totalVariantCount = sortedVariantEntries.reduce((s, [, v]) => s + v.count, 0) || 1;
  const topVariant = sortedVariantEntries[0];
  const consensusOrder = topVariant
    ? parseOrderKey(topVariant[0])
    : meanStrokes.map((_, idx) => idx);
  const dominantShare = topVariant
    ? Math.round((topVariant[1].count / totalVariantCount) * 100)
    : 100;

  const topOrdersSummary = sortedVariantEntries.slice(0, 4).map(([k, v]) => ({
    key: k,
    count: v.count,
    share: Math.round((v.count / totalVariantCount) * 100),
  }));

  // Record a Stroke Order Over Time snapshot when:
  // - timeline is empty, OR
  // - drawing count <= 10, OR
  // - consensus order changed, OR
  // - dominantShare shifted by >= 4%, OR
  // - every 3 drawings (or new day)
  const lastSnap = orderTimeline[orderTimeline.length - 1];
  const dominantKey = orderKeyFromArray(consensusOrder);
  const shouldSnapshot =
    !lastSnap ||
    newDrawingCount <= 8 ||
    lastSnap.dominantOrder !== dominantKey ||
    Math.abs((lastSnap.dominantShare || 0) - dominantShare) >= 4 ||
    newDrawingCount - (lastSnap.drawingCount || 0) >= 3 ||
    String(lastSnap.at || '').slice(0, 10) !== nowIso.slice(0, 10);

  if (shouldSnapshot) {
    orderTimeline.push({
      at: nowIso,
      drawingCount: newDrawingCount,
      dominantOrder: dominantKey,
      dominantShare,
      topOrders: topOrdersSummary,
      strokes: meanStrokes,
    });
    if (orderTimeline.length > MAX_TIMELINE_POINTS) {
      // Preserve earliest point + evenly thin oldest middle points while keeping latest 24 points
      const head = orderTimeline[0];
      const tail = orderTimeline.slice(-(MAX_TIMELINE_POINTS - 1));
      orderTimeline.length = 0;
      orderTimeline.push(head, ...tail);
    }
  }

  const matchedConsensus = orderKey === dominantKey;
  const orderSwitched = Boolean(lastSnap && lastSnap.dominantOrder !== dominantKey);

  const nextState = {
    glyphId: state.glyphId,
    char: state.char,
    drawingCount: newDrawingCount,
    strokeCount: domStrokeCount,
    dominantGroupKey: newDomKey,
    groups,
    meanStrokes,
    consensusOrder,
    dominantShare,
    orderVariants: prunedVariants,
    orderTimeline,
    updatedAt: nowIso,
  };

  return {
    accepted: true,
    state: nextState,
    summary: {
      matchedOrder: orderKey,
      consensusOrder: dominantKey,
      matchedConsensus,
      orderSwitched,
      dominantShare,
      avgDistance,
      beforeStrokes: prevStrokes,
      afterStrokes: meanStrokes,
      drawnNormalized: normalized,
      groupSwitched: Boolean(prevDomKey && prevDomKey !== newDomKey),
    },
  };
}
