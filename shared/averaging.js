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
const FAR_DIST = 95; // in 0..1000 box units
const MAX_STROKE_FAR = 160;
const REJECT_FAR = 165;
const REJECT_MAX_STROKE_FAR = 265;
const HUBER_DELTA = 72;
const HUBER_MIN_WEIGHT = 0.25;
const MAX_GROUP_WEIGHT = 60;
const MIN_SHAPE_SIM_LIVE = 0.42;
const MIN_SHAPE_SIM_BATCH = 0.48;
const BATCH_OUTLIER_DIST_FLOOR = 125;
const BATCH_OUTLIER_MAX_STROKE = 175;
const GRID_SIZE = 16;
const GRID_MIN = 110;
const GRID_SPAN = 780;
const MERGE_DIST = 65;
const MERGE_MAX_STROKE = 135;
const MAX_TIMELINE_POINTS = 36;
const MAX_ORDER_VARIANTS = 16;
const VALID_ORDER_REGIONS = new Set(['cn', 'jp', 'kr', 'tw', 'hk', 'tw_hk', 'other']);
const GEOM_STEP = 24;
const SHARP_TURN_RAD = 1.75; // > ~100° direction reversal
const SCRIBBLE_MAX_SHARP = 5;
const SCRIBBLE_COMBO_DEG = 1150;
const SCRIBBLE_COMBO_SHARP = 3;
const SCRIBBLE_MAX_DEG = 1450;
const SCRIBBLE_TIE_GAP = 40;

export function strokeLength(line) {
  let d = 0;
  for (let i = 1; i < line.length; i++) {
    d += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
  }
  return d;
}

function measureNormalizedStroke(stroke) {
  if (!Array.isArray(stroke) || stroke.length < 2) {
    return { len: 0, turnDeg: 0, sharpTurns: 0 };
  }
  const len = strokeLength(stroke);
  const pts = [stroke[0]];
  for (let i = 1; i < stroke.length; i++) {
    const prev = pts[pts.length - 1];
    if (Math.hypot(stroke[i][0] - prev[0], stroke[i][1] - prev[1]) >= GEOM_STEP) {
      pts.push(stroke[i]);
    }
  }
  let turnRad = 0;
  let sharpTurns = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const ax = pts[i][0] - pts[i - 1][0];
    const ay = pts[i][1] - pts[i - 1][1];
    const bx = pts[i + 1][0] - pts[i][0];
    const by = pts[i + 1][1] - pts[i][1];
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la < 1e-6 || lb < 1e-6) continue;
    const cos = Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb)));
    const angle = Math.acos(cos);
    turnRad += angle;
    if (angle > SHARP_TURN_RAD) sharpTurns++;
  }
  return { len, turnDeg: (turnRad * 180) / Math.PI, sharpTurns };
}

function analyzeNormalizedGeometry(normalized) {
  if (!Array.isArray(normalized) || normalized.length === 0) {
    return { maxLen: 0, maxDeg: 0, maxSharp: 0, avgDeg: 0, scribbleScore: 0, perStroke: [] };
  }
  let maxLen = 0;
  let maxDeg = 0;
  let maxSharp = 0;
  let sumDeg = 0;
  const perStroke = [];
  for (const s of normalized) {
    const m = measureNormalizedStroke(s);
    perStroke.push(m);
    if (m.len > maxLen) maxLen = m.len;
    if (m.turnDeg > maxDeg) maxDeg = m.turnDeg;
    if (m.sharpTurns > maxSharp) maxSharp = m.sharpTurns;
    sumDeg += m.turnDeg;
  }
  const avgDeg = sumDeg / normalized.length;
  const scribbleScore = avgDeg + maxDeg * 0.5 + maxSharp * 90;
  return { maxLen, maxDeg, maxSharp, avgDeg, scribbleScore, perStroke };
}

/**
 * Analyze normalized stroke geometry (arc length, cumulative turning angle, sharp reversals)
 * to detect multi-radical cursive scribbles without penalizing legitimate curvy Kana/Hangul.
 */
export function analyzeStrokeGeometry(strokes) {
  if (!Array.isArray(strokes) || strokes.length === 0) {
    return { maxLen: 0, maxDeg: 0, maxSharp: 0, avgDeg: 0, scribbleScore: 0 };
  }
  const validStrokes = strokes.filter((s) => Array.isArray(s) && s.length > 0);
  if (validStrokes.length === 0) {
    return { maxLen: 0, maxDeg: 0, maxSharp: 0, avgDeg: 0, scribbleScore: 0 };
  }
  const { maxLen, maxDeg, maxSharp, avgDeg, scribbleScore } = analyzeNormalizedGeometry(fitBox(validStrokes));
  return { maxLen, maxDeg, maxSharp, avgDeg, scribbleScore };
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
  const { perStroke } = analyzeNormalizedGeometry(fitBox(strokes));
  for (const { turnDeg, sharpTurns } of perStroke) {
    if (
      sharpTurns >= SCRIBBLE_MAX_SHARP ||
      (turnDeg > SCRIBBLE_COMBO_DEG && sharpTurns >= SCRIBBLE_COMBO_SHARP) ||
      turnDeg > SCRIBBLE_MAX_DEG
    ) {
      return {
        ok: false,
        reason: 'Please lift your finger between strokes instead of connecting multiple strokes into one scribble.',
      };
    }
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
  const unwarped = new Array(k);
  const aligned = canonicalToDrawn.map((drawnIdx, canonicalIdx) => {
    drawnOrderOfCanonical[drawnIdx] = canonicalIdx;
    reversedFlags[canonicalIdx] = best[canonicalIdx][drawnIdx].reversed;
    const matchedLine = best[canonicalIdx][drawnIdx].line;
    unwarped[canonicalIdx] = matchedLine;
    return asDrawn ? matchedLine : warp(matchedLine, to[canonicalIdx]);
  });

  return { aligned, unwarped, drawnOrderOfCanonical, canonicalToDrawn, reversedFlags };
}

const tenth = (n) => Math.round(n * 10) / 10;
const linesOf = (key) => parseInt(key, 10);

function meanApart(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += pointGap(a[i], b[i]);
  return sum / (a.length * POINTS);
}

function maxStrokeApart(a, b) {
  let worst = 0;
  for (let i = 0; i < a.length; i++) {
    const d = pointGap(a[i], b[i]) / POINTS;
    if (d > worst) worst = d;
  }
  return worst;
}

function huberWeight(dist) {
  return dist <= HUBER_DELTA ? 1 : Math.max(HUBER_MIN_WEIGHT, Math.pow(HUBER_DELTA / dist, 2));
}

function groupSupport(group) {
  if (!group) return 0;
  return typeof group.count === 'number' && Number.isFinite(group.count) ? group.count : Number(group.n) || 0;
}

function median(values) {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Rasterize `fitBox`-normalized strokes into a unit 16×16 blurred ink grid ([1,2,1] radius-1 kernel). */
function buildInkGridUnit(normalizedStrokes) {
  if (!Array.isArray(normalizedStrokes) || normalizedStrokes.length === 0) return null;
  const N = GRID_SIZE;
  const raw = new Float32Array(N * N);
  for (const s of normalizedStrokes) {
    if (!Array.isArray(s) || s.length === 0) continue;
    const len = strokeLength(s);
    const pts = resample(s, Math.max(8, Math.min(64, Math.ceil(len / 20))));
    const w = Math.max(DOT_LEN, len) / pts.length;
    for (let i = 0; i < pts.length; i++) {
      const gx = Math.max(0, Math.min(N - 1, Math.floor(((pts[i][0] - GRID_MIN) / GRID_SPAN) * N)));
      const gy = Math.max(0, Math.min(N - 1, Math.floor(((pts[i][1] - GRID_MIN) / GRID_SPAN) * N)));
      raw[gy * N + gx] += w;
    }
  }
  const tmp = new Float32Array(N * N);
  for (let y = 0; y < N; y++) {
    const row = y * N;
    for (let x = 0; x < N; x++) {
      tmp[row + x] = (x > 0 ? raw[row + x - 1] : 0) + 2 * raw[row + x] + (x < N - 1 ? raw[row + x + 1] : 0);
    }
  }
  const out = new Float32Array(N * N);
  let normSq = 0;
  for (let y = 0; y < N; y++) {
    const row = y * N;
    for (let x = 0; x < N; x++) {
      const v = (y > 0 ? tmp[row - N + x] : 0) + 2 * tmp[row + x] + (y < N - 1 ? tmp[row + N + x] : 0);
      out[row + x] = v;
      normSq += v * v;
    }
  }
  if (normSq <= 0) return null;
  const inv = 1 / Math.sqrt(normSq);
  for (let i = 0; i < out.length; i++) out[i] *= inv;
  return out;
}

function gridDot(a, b) {
  if (!a || !b) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return Math.max(0, Math.min(1, dot));
}

/** Fast (<0.1ms) stroke-count-independent 16×16 blurred ink-grid cosine similarity in [0, 1]. */
export function shapeSimilarity(strokesA, strokesB) {
  if (!Array.isArray(strokesA) || !Array.isArray(strokesB) || !strokesA.length || !strokesB.length) return 0;
  return gridDot(buildInkGridUnit(fitBox(strokesA)), buildInkGridUnit(fitBox(strokesB)));
}

function alignedPairDistance(linesA, linesB) {
  const k = linesA.length;
  if (k === 0) return 0;
  const costMatrix = linesB.map((target) => {
    const closedT = isClosed(target);
    return linesA.map((line) => {
      let least = Infinity;
      for (const r of readings(line, closedT && isClosed(line))) {
        const g = pointGap(r.line, target);
        if (g < least) least = g;
      }
      return least;
    });
  });
  const assign = hungarianMatch(costMatrix);
  let total = 0;
  for (let r = 0; r < k; r++) total += costMatrix[r][assign[r]];
  return total / (k * POINTS);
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

function addToGroup(group, lines, weight, countDelta = 1) {
  const prevCount = groupSupport(group);
  group.sum = group.sum.map((line, i) =>
    line.map(([x, y], j) => [tenth(x + lines[i][j][0] * weight), tenth(y + lines[i][j][1] * weight)])
  );
  group.n = Math.round((group.n + weight) * 10000) / 10000;
  group.count = Math.round((prevCount + countDelta) * 10000) / 10000;
  if (group.n > MAX_GROUP_WEIGHT) {
    const scale = MAX_GROUP_WEIGHT / group.n;
    group.sum = group.sum.map((line) => line.map(([x, y]) => [tenth(x * scale), tenth(y * scale)]));
    group.n = MAX_GROUP_WEIGHT;
  }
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
  if (!groups[key]) return key;
  for (const other of Object.keys(groups)) {
    if (other === key || linesOf(other) !== linesOf(key)) continue;
    const sk = groupSupport(groups[key]);
    const so = groupSupport(groups[other]);
    const [big, small] = sk > so || (sk === so && groups[key].n >= groups[other].n) ? [key, other] : [other, key];
    const to = meanOfGroup(groups[big]);
    const { aligned, unwarped } = lineUpWithOrder(meanOfGroup(groups[small]), to);
    if (
      meanApart(unwarped, to) > MERGE_DIST ||
      maxStrokeApart(unwarped, to) > MERGE_MAX_STROKE ||
      inkShareDiff(unwarped, to) > SPLIT_SHARE / 2
    ) continue;
    addToGroup(groups[big], aligned, groups[small].n, groupSupport(groups[small]));
    delete groups[small];
    return mergeNearGroups(groups, big);
  }
  return key;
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
  if (!groups || typeof groups !== 'object') return null;
  const keys = Object.keys(groups).filter((k) => groups[k] && groups[k].n > 0);
  if (keys.length === 0) return null;
  if (keys.length === 1) return keys[0];

  let maxSup = -Infinity;
  for (const k of keys) {
    const s = groupSupport(groups[k]);
    if (s > maxSup) maxSup = s;
  }
  const topSup = keys.filter((k) => groupSupport(groups[k]) === maxSup);
  if (topSup.length === 1) return topSup[0];

  let maxN = -Infinity;
  for (const k of topSup) {
    if (groups[k].n > maxN) maxN = groups[k].n;
  }
  const tied = topSup.filter((k) => Math.abs(groups[k].n - maxN) < 1e-6);
  if (tied.length === 1) return tied[0];

  const scored = tied.map((key) => {
    const g = groups[key];
    const meanCurl =
      Array.isArray(g.sum) && g.sum.length > 0 ? analyzeStrokeGeometry(meanOfGroup(g)).scribbleScore : 0;
    return { key, meanCurl, lines: linesOf(key), num: Number(key) };
  });
  const minCurl = Math.min(...scored.map((s) => s.meanCurl));
  return scored
    .filter((s) => s.meanCurl <= minCurl + SCRIBBLE_TIE_GAP)
    .sort((a, b) => b.lines - a.lines || a.num - b.num)[0].key;
}

function simplifySumToStrokes(sum, n) {
  return sum.map((line) => {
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
}

export function extractMeanStrokes(groups) {
  const pick = dominantGroupKey(groups);
  if (!pick) return { key: null, strokes: [] };
  const { n, sum } = groups[pick];
  return { key: pick, strokes: simplifySumToStrokes(sum, n) };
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

function advanceOrderState(orderVariants, orderTimeline, { domStrokeCount, recordedStrokeCount = domStrokeCount, orderKey, contributed, recordOrder = contributed, region, nowIso, pull, drawingCount, strokes, forceSnapshot = false }) {
  const allVariants = {};
  for (const [k, v] of Object.entries(orderVariants)) {
    const kLen = parseOrderKey(k).length;
    if (kLen <= 0) continue;
    allVariants[k] = recordOrder && kLen === recordedStrokeCount
      ? { ...v, weight: Math.round((v.weight || v.count || 1) * (1 - pull * 0.5) * 1000) / 1000 }
      : { ...v };
  }
  if (recordOrder && orderKey) {
    const existing = allVariants[orderKey] || {
      count: 0,
      weight: 0,
      regions: { cn: 0, jp: 0, kr: 0, tw: 0, hk: 0, other: 0 },
      firstSeenAt: nowIso,
      lastSeenAt: nowIso,
    };
    existing.count += 1;
    existing.weight = Math.round((existing.weight + 1) * 1000) / 1000;
    existing.lastSeenAt = nowIso;
    const regKey = VALID_ORDER_REGIONS.has(region) ? region : 'other';
    existing.regions = { ...(existing.regions || {}), [regKey]: (existing.regions?.[regKey] || 0) + 1 };
    allVariants[orderKey] = existing;
  }

  const domEntries = Object.entries(allVariants)
    .filter(([k]) => parseOrderKey(k).length === domStrokeCount)
    .sort((a, b) => b[1].weight - a[1].weight || b[1].count - a[1].count)
    .slice(0, MAX_ORDER_VARIANTS);
  const sideEntries = Object.entries(allVariants)
    .filter(([k]) => parseOrderKey(k).length !== domStrokeCount)
    .sort((a, b) => b[1].count - a[1].count || b[1].weight - a[1].weight)
    .slice(0, 6);
  const prunedVariants = Object.fromEntries([...domEntries, ...sideEntries]);
  const totalCount = domEntries.reduce((s, [, v]) => s + v.count, 0) || 1;
  const top = domEntries[0];
  const consensusOrder = top ? parseOrderKey(top[0]) : Array.from({ length: domStrokeCount }, (_, idx) => idx);
  const dominantShare = top ? Math.round((top[1].count / totalCount) * 100) : 100;
  const topOrders = domEntries.slice(0, 4).map(([k, v]) => ({ key: k, count: v.count, share: Math.round((v.count / totalCount) * 100) }));

  const lastSnap = orderTimeline[orderTimeline.length - 1];
  const dominantKey = orderKeyFromArray(consensusOrder);
  const orderSwitched = Boolean(lastSnap && lastSnap.dominantOrder !== dominantKey);
  const shouldSnap =
    forceSnapshot ||
    !lastSnap ||
    drawingCount <= 8 ||
    orderSwitched ||
    Math.abs((lastSnap.dominantShare || 0) - dominantShare) >= 4 ||
    drawingCount - (lastSnap.drawingCount || 0) >= 3 ||
    String(lastSnap.at || '').slice(0, 10) !== nowIso.slice(0, 10);

  if (shouldSnap) {
    orderTimeline.push({ at: nowIso, drawingCount, dominantOrder: dominantKey, dominantShare, topOrders, strokes });
    if (orderTimeline.length > MAX_TIMELINE_POINTS) {
      const head = orderTimeline[0];
      const tail = orderTimeline.slice(-(MAX_TIMELINE_POINTS - 1));
      orderTimeline.length = 0;
      orderTimeline.push(head, ...tail);
    }
  }
  return { prunedVariants, consensusOrder, dominantKey, dominantShare, orderSwitched };
}

/**
 * Update a glyph's complete state (groups + meanStrokes + stroke order variants + order timeline)
 * when a new contributor drawing arrives!
 */
export function applyDrawingToGlyph(state, rawStrokes, { region = 'other', nowIso = new Date().toISOString(), pull = PULL } = {}) {
  const check = validateStrokes(rawStrokes);
  if (!check.ok) return { accepted: false, reason: check.reason, state };

  const normalized = fitBox(rawStrokes);
  const resampled = normalized.map((s) => resample(s, POINTS));
  const groups = structuredClone(state.groups || {});
  const orderVariants = structuredClone(state.orderVariants || {});
  const orderTimeline = Array.isArray(state.orderTimeline) ? structuredClone(state.orderTimeline) : [];

  const prevDomKey = dominantGroupKey(groups);
  const prevDomGroup = prevDomKey ? groups[prevDomKey] : null;
  const domCount = groupSupport(prevDomGroup);
  const prevStrokes = state.meanStrokes || [];
  const domMeanStrokes = prevDomGroup ? meanOfGroup(prevDomGroup) : prevStrokes;

  if (prevDomGroup && domCount >= 4 && shapeSimilarity(normalized, domMeanStrokes) < MIN_SHAPE_SIM_LIVE) {
    return {
      accepted: false,
      reason: 'That looked very different from the crowd’s strokes for this character. Try following the guide lightly!',
      state,
    };
  }

  const sameCountKeys = Object.keys(groups).filter((k) => linesOf(k) === resampled.length);
  let best = null;
  let maxSameCountSupport = 0;
  for (const key of sameCountKeys) {
    const group = groups[key];
    maxSameCountSupport = Math.max(maxSameCountSupport, groupSupport(group));
    const mean = meanOfGroup(group);
    const match = lineUpWithOrder(resampled, mean, false);
    const far = meanApart(match.unwarped, mean);
    const maxStrokeFar = maxStrokeApart(match.unwarped, mean);
    const alike = inkShareDiff(match.unwarped, mean) <= SPLIT_SHARE && far <= FAR_DIST && maxStrokeFar <= MAX_STROKE_FAR;
    if (!best || (alike && !best.alike) || (alike === best.alike && far < best.far)) {
      best = { key, group, match, far, maxStrokeFar, alike };
    }
  }

  if (best && !best.alike) {
    const established = Math.max(groupSupport(best.group), maxSameCountSupport) >= 3;
    if ((established || sameCountKeys.length >= MAX_FORMS) && (best.far > REJECT_FAR || best.maxStrokeFar > REJECT_MAX_STROKE_FAR)) {
      return {
        accepted: false,
        reason: 'That looked very far from the crowd’s strokes for this character. Try following the guide lightly!',
        state,
      };
    }
  }

  let matchedGroupKey = null;
  let recordedOrder;
  let avgDistance = 0;

  if (best && best.alike) {
    recordedOrder = best.match.drawnOrderOfCanonical;
    avgDistance = Math.round(best.far);
    addToGroup(best.group, best.match.aligned, huberWeight(best.far), 1);
    matchedGroupKey = mergeNearGroups(groups, best.key);
  } else if (best && sameCountKeys.length >= MAX_FORMS) {
    recordedOrder = best.match.drawnOrderOfCanonical;
    avgDistance = Math.round(best.far);
  } else {
    let key = String(resampled.length);
    for (let i = 1; key in groups; i++) key = `${resampled.length}.${i}`;
    matchedGroupKey = key;
    recordedOrder = resampled.map((_, idx) => idx);
    avgDistance = best ? Math.round(best.far) : 0;
    groups[key] = {
      n: 1,
      count: 1,
      sum: resampled.map((line) => line.map(([x, y]) => [tenth(x), tenth(y)])),
    };
  }

  const { key: newDomKey, strokes: meanStrokes } = extractMeanStrokes(groups);
  const newDrawingCount = (state.drawingCount || 0) + 1;
  const domStrokeCount = meanStrokes.length;
  const orderKey = orderKeyFromArray(recordedOrder);
  const contributed = Boolean(matchedGroupKey && matchedGroupKey === newDomKey && recordedOrder.length === domStrokeCount);
  const recordOrder = Boolean(matchedGroupKey && recordedOrder.length === linesOf(matchedGroupKey));

  const { prunedVariants, consensusOrder, dominantKey, dominantShare, orderSwitched } = advanceOrderState(
    orderVariants,
    orderTimeline,
    { domStrokeCount, recordedStrokeCount: recordedOrder.length, orderKey, contributed, recordOrder, region, nowIso, pull, drawingCount: newDrawingCount, strokes: meanStrokes }
  );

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
      matchedConsensus: orderKey === dominantKey,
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

function bucketMedianPairwiseSim(items) {
  const m = items.length;
  if (m < 2) return 0;
  const sample = m <= 40 ? items : Array.from({ length: 40 }, (_, i) => items[Math.floor((i * (m - 1)) / 39)]);
  const sims = [];
  for (let i = 0; i < sample.length; i++) {
    for (let j = i + 1; j < sample.length; j++) sims.push(gridDot(sample[i].grid, sample[j].grid));
  }
  return median(sims);
}

function findBucketMedoid(bucket) {
  const m = bucket.length;
  if (m < 2) return 0;
  const medSims = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    const sims = [];
    for (let j = 0; j < m; j++) if (i !== j) sims.push(gridDot(bucket[i].grid, bucket[j].grid));
    medSims[i] = median(sims);
  }
  const peers = m <= 60 ? Array.from({ length: m }, (_, i) => i) : Array.from({ length: 40 }, (_, k) => Math.floor((k * (m - 1)) / 39));
  const cands = m <= 60 ? peers : Array.from({ length: m }, (_, i) => i).sort((a, b) => medSims[b] - medSims[a]).slice(0, 40);
  const cache = new Map();
  const pairDist = (a, b) => {
    const key = a < b ? a * m + b : b * m + a;
    if (!cache.has(key)) cache.set(key, alignedPairDistance(bucket[a].resampled, bucket[b].resampled));
    return cache.get(key);
  };
  let medoidIdx = 0;
  let bestDist = Infinity;
  let bestSim = -1;
  for (const i of cands) {
    const peerDists = [];
    for (const j of peers) if (i !== j) peerDists.push(pairDist(i, j));
    const md = median(peerDists);
    if (md < bestDist - 1e-6 || (Math.abs(md - bestDist) <= 1e-6 && medSims[i] > bestSim)) {
      bestDist = md;
      bestSim = medSims[i];
      medoidIdx = i;
    }
  }
  return medoidIdx;
}

/**
 * Recompute a clean, outlier-trimmed glyph state from raw historical drawings via
 * majority stroke-count bucketing, geometric medoid selection, MAD outlier trimming,
 * and Huber-weighted averaging (immune to bad/troll first drawings).
 */
export function recomputeGlyphFromDrawings(meta, rawDrawings, opts = {}) {
  const glyphId = meta?.id || meta?.glyphId || '';
  const char = meta?.char || '';
  const pull = typeof opts.pull === 'number' ? opts.pull : PULL;
  const rawList = Array.isArray(rawDrawings) ? rawDrawings : [];
  const preservedCount = typeof opts.drawingCount === 'number' && opts.drawingCount >= 0 ? opts.drawingCount : rawList.length;

  const valid = [];
  let latestIso = null;
  for (let idx = 0; idx < rawList.length; idx++) {
    const rec = rawList[idx];
    if (!rec) continue;
    let strokes = rec.strokes;
    if (!strokes && typeof (rec.strokesJson ?? rec.strokes_json) === 'string') {
      try { strokes = JSON.parse(rec.strokesJson ?? rec.strokes_json); } catch { strokes = null; }
    }
    const createdAt = rec.createdAt || rec.created_at || null;
    if (createdAt && (!latestIso || String(createdAt) > String(latestIso))) latestIso = String(createdAt);
    if (!validateStrokes(strokes).ok) continue;
    const normalized = fitBox(strokes);
    const resampled = normalized.map((s) => resample(s, POINTS));
    const { scribbleScore } = analyzeNormalizedGeometry(normalized);
    valid.push({
      idx, normalized, resampled, grid: buildInkGridUnit(normalized),
      strokeCount: resampled.length,
      scribbleScore,
      region: VALID_ORDER_REGIONS.has(rec.region) ? rec.region : 'other',
      createdAt: createdAt ? String(createdAt) : null,
    });
  }

  const fallbackNow = latestIso || new Date().toISOString();
  if (valid.length === 0) {
    return {
      glyphId, char, drawingCount: preservedCount, strokeCount: 0, dominantGroupKey: '0',
      groups: {}, meanStrokes: [], consensusOrder: [], dominantShare: 100,
      orderVariants: {}, orderTimeline: [], updatedAt: fallbackNow,
      recomputeStats: {
        totalRaw: rawList.length, validCount: 0, winningStrokeCount: 0, bucketSize: 0,
        inlierCount: 0, outliersRemoved: 0, bucketOutliersRemoved: 0, otherStrokeCountDropped: 0,
        medianDist: 0, mad: 0, meanCoherence: 0, medoidIndex: -1,
      },
    };
  }

  valid.sort((a, b) => (a.createdAt && b.createdAt && a.createdAt !== b.createdAt ? (a.createdAt < b.createdAt ? -1 : 1) : a.idx - b.idx));

  const buckets = new Map();
  for (const item of valid) {
    if (!buckets.has(item.strokeCount)) buckets.set(item.strokeCount, []);
    buckets.get(item.strokeCount).push(item);
  }
  const maxSize = Math.max(...Array.from(buckets.values(), (b) => b.length));
  const topBuckets = Array.from(buckets.entries())
    .filter(([, items]) => items.length >= maxSize - 1)
    .map(([strokeCount, items]) => ({
      strokeCount,
      items,
      size: items.length,
      coherence: bucketMedianPairwiseSim(items),
      scribbleScore: median(items.map((it) => it.scribbleScore)),
    }));
  const bestCoherence = Math.max(...topBuckets.map((b) => b.coherence));
  const cohTied = topBuckets.filter((b) => Math.abs(b.coherence - bestCoherence) <= 1e-6);
  const minScribble = Math.min(...cohTied.map((b) => b.scribbleScore));
  const winner = cohTied
    .filter((b) => b.scribbleScore <= minScribble + SCRIBBLE_TIE_GAP)
    .sort((a, b) => b.size - a.size || b.strokeCount - a.strokeCount)[0];

  const bucket = winner.items;
  const m = bucket.length;
  const winningStrokeCount = winner.strokeCount;
  const medoidIdx = findBucketMedoid(bucket);
  const medoid = bucket[medoidIdx];

  const alignedEntries = bucket.map((item, i) => {
    if (i === medoidIdx) {
      return { item, aligned: medoid.resampled, drawnOrderOfCanonical: medoid.resampled.map((_, k) => k), dist: 0, maxStrokeDist: 0, sim: 1 };
    }
    const match = lineUpWithOrder(item.resampled, medoid.resampled, false);
    return {
      item, aligned: match.aligned, drawnOrderOfCanonical: match.drawnOrderOfCanonical,
      dist: meanApart(match.unwarped, medoid.resampled),
      maxStrokeDist: maxStrokeApart(match.unwarped, medoid.resampled),
      sim: gridDot(item.grid, medoid.grid),
    };
  });

  const allDists = alignedEntries.map((e) => e.dist);
  const medianDist = median(allDists);
  const mad = median(allDists.map((d) => Math.abs(d - medianDist)));
  let inliers = alignedEntries;
  if (m >= 4) {
    const distCutoff = Math.max(BATCH_OUTLIER_DIST_FLOOR, medianDist + 2.0 * Math.max(12, mad));
    const kept = alignedEntries.filter(
      (e) => e.sim >= MIN_SHAPE_SIM_BATCH && e.dist <= distCutoff && e.maxStrokeDist <= BATCH_OUTLIER_MAX_STROKE
    );
    const minKeep = Math.ceil(m / 2);
    if (kept.length >= minKeep) {
      inliers = kept;
    } else {
      const keepSet = new Set([...alignedEntries].sort((a, b) => a.dist - b.dist || b.sim - a.sim).slice(0, minKeep));
      inliers = alignedEntries.filter((e) => keepSet.has(e));
    }
  }

  // Canonicalize stroke indices to the clean inliers' majority stroke order
  const orderTallies = new Map();
  for (const e of inliers) {
    const k = orderKeyFromArray(e.drawnOrderOfCanonical);
    orderTallies.set(k, (orderTallies.get(k) || 0) + 1);
  }
  const canonicalPerm = parseOrderKey([...orderTallies.entries()].sort((a, b) => b[1] - a[1])[0][0]);
  const invPerm = new Array(winningStrokeCount);
  canonicalPerm.forEach((oldIdx, newIdx) => { invPerm[oldIdx] = newIdx; });

  const canonicalInliers = inliers.map((e) => ({
    ...e,
    aligned: canonicalPerm.map((oldIdx) => e.aligned[oldIdx]),
    drawnOrderOfCanonical: e.drawnOrderOfCanonical.map((oldIdx) => invPerm[oldIdx]),
    weight: huberWeight(e.dist),
  }));

  const domKey = String(winningStrokeCount);
  const runningSum = Array.from({ length: winningStrokeCount }, () => Array.from({ length: POINTS }, () => [0, 0]));
  let runningN = 0;
  let orderVariants = {};
  const orderTimeline = [];
  let lastOrderSummary = { prunedVariants: {}, consensusOrder: canonicalPerm.map((_, i) => i), dominantShare: 100 };

  for (let i = 0; i < canonicalInliers.length; i++) {
    const entry = canonicalInliers[i];
    const w = entry.weight;
    for (let s = 0; s < winningStrokeCount; s++) {
      for (let p = 0; p < POINTS; p++) {
        runningSum[s][p][0] += entry.aligned[s][p][0] * w;
        runningSum[s][p][1] += entry.aligned[s][p][1] * w;
      }
    }
    runningN = Math.round((runningN + w) * 10000) / 10000;
    const isLast = i === canonicalInliers.length - 1;
    const stepCount = isLast ? preservedCount : Math.max(i + 1, Math.round(((i + 1) / canonicalInliers.length) * preservedCount));
    lastOrderSummary = advanceOrderState(orderVariants, orderTimeline, {
      domStrokeCount: winningStrokeCount,
      orderKey: orderKeyFromArray(entry.drawnOrderOfCanonical),
      contributed: true,
      region: entry.item.region,
      nowIso: entry.item.createdAt || fallbackNow,
      pull,
      drawingCount: stepCount,
      strokes: simplifySumToStrokes(runningSum, runningN),
      forceSnapshot: isLast,
    });
    orderVariants = lastOrderSummary.prunedVariants;
  }

  let storedN = runningN;
  let storedSum = runningSum.map((line) => line.map(([x, y]) => [tenth(x), tenth(y)]));
  if (storedN > MAX_GROUP_WEIGHT) {
    const scale = MAX_GROUP_WEIGHT / storedN;
    storedSum = storedSum.map((line) => line.map(([x, y]) => [tenth(x * scale), tenth(y * scale)]));
    storedN = MAX_GROUP_WEIGHT;
  }

  const groups = { [domKey]: { n: storedN, count: canonicalInliers.length, sum: storedSum } };
  const { strokes: meanStrokes } = extractMeanStrokes(groups);
  const meanGrid = buildInkGridUnit(fitBox(meanStrokes));
  const meanCoherence = canonicalInliers.reduce((acc, e) => acc + gridDot(e.item.grid, meanGrid), 0) / canonicalInliers.length;

  return {
    glyphId, char, drawingCount: preservedCount, strokeCount: winningStrokeCount, dominantGroupKey: domKey,
    groups, meanStrokes, consensusOrder: lastOrderSummary.consensusOrder, dominantShare: lastOrderSummary.dominantShare,
    orderVariants, orderTimeline, updatedAt: fallbackNow,
    recomputeStats: {
      totalRaw: rawList.length, validCount: valid.length, winningStrokeCount, bucketSize: m,
      inlierCount: canonicalInliers.length, outliersRemoved: valid.length - canonicalInliers.length,
      bucketOutliersRemoved: m - canonicalInliers.length, otherStrokeCountDropped: valid.length - m,
      medianDist: Math.round(medianDist * 10) / 10, mad: Math.round(mad * 10) / 10,
      meanCoherence: Math.round(meanCoherence * 1000) / 1000, medoidIndex: medoidIdx,
    },
  };
}
