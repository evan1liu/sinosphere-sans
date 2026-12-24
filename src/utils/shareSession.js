/**
 * Shareable 10-Character Stroke-Order Replay Encoder & PNG Card Renderer
 *
 * - Encodes a completed set of up to 10 drawings into a compact URL hash (#replay=...)
 *   so friends can tap a link and watch every stroke animate 1→2→3 in real time.
 * - Renders a crisp 1080x1350 PNG results card on an HTML5 <canvas> ready for
 *   native mobile Share (iMessage / LINE / Instagram / WeChat) or desktop download.
 */

import { CATALOG, CATALOG_BY_ID } from '../../shared/catalog.js';
import { fitBox, simplify } from '../../shared/averaging.js';
import { traceSmoothStroke } from '../../shared/strokePath.js';
import { t } from '../../shared/i18n.js';

export const ORIGIN_CHOICES = [
  { id: 'cn', backendRegion: 'cn', flag: '🇨🇳', label: 'China', native: '中国' },
  { id: 'jp', backendRegion: 'jp', flag: '🇯🇵', label: 'Japan', native: '日本' },
  { id: 'kr', backendRegion: 'kr', flag: '🇰🇷', label: 'Korea', native: '한국' },
  { id: 'tw', backendRegion: 'tw', flag: '🇹🇼', label: 'Taiwan', native: '臺灣' },
  { id: 'hk', backendRegion: 'hk', flag: '🇭🇰', label: 'Hong Kong', native: '香港' },
  { id: 'other', backendRegion: 'other', flag: '🌐', label: 'Global', native: 'Global' },
];

export const ORIGIN_BY_ID = Object.fromEntries(ORIGIN_CHOICES.map((o) => [o.id, o]));

const ALL_REGION_GROUPS = ['cn', 'jp', 'kr', 'tw', 'hk'];

// Pre-indexed static candidate pools so pickCrossRegionRound runs in <1ms over ~32.5k glyphs
const POOL_BY_GROUP = Object.fromEntries(
  ALL_REGION_GROUPS.map((grp) => [grp, CATALOG.filter((g) => g.groups.includes(grp))])
);
const KR_HANGUL_SYLLABLES = CATALOG.filter((g) => g.scriptType === 'hangul_syllable');
const KR_HANGUL_JAMO = CATALOG.filter((g) => g.scriptType === 'hangul_jamo');
const KR_HANGUL_ALL = [
  ...KR_HANGUL_SYLLABLES.filter((g) => g.tier !== 2),
  ...KR_HANGUL_JAMO,
  ...KR_HANGUL_SYLLABLES.filter((g) => g.tier === 2),
];
const BONUS_POOL_CACHE = new Map();
// Reusable scratch cumulative-weight buffer + precomputed Zipfian rank & count weights
const SCRATCH_CUM_WEIGHTS = new Float64Array(CATALOG.length);
const RANK_OFFSET = 450;
const RANK_EXP = -2.0;
const COUNT_EXP = -1.95;
const FRONTIER_TARGET_N = 20;
const FREQ_WEIGHTS = Float64Array.from(
  { length: CATALOG.length },
  (_, rank) => Math.pow(rank + RANK_OFFSET, RANK_EXP)
);
const COUNT_WEIGHTS = Float64Array.from({ length: 128 }, (_, n) => Math.pow(1 + n, COUNT_EXP));
const countWeight = (n) => (n < COUNT_WEIGHTS.length ? COUNT_WEIGHTS[n] : Math.pow(1 + n, COUNT_EXP));
const glyphCount = (atlas, id) => {
  const raw = atlas && typeof atlas === 'object' ? atlas[id] : 0;
  return raw ? (typeof raw === 'number' ? raw : raw.n || 0) : 0;
};

function getBonusPool(otherGrp, excludeOwnGroup) {
  const key = `${otherGrp}:${excludeOwnGroup || ''}`;
  let cached = BONUS_POOL_CACHE.get(key);
  if (cached) return cached;

  const regionPool = POOL_BY_GROUP[otherGrp] || [];
  const strictExclusive =
    otherGrp === 'kr'
      ? KR_HANGUL_ALL
      : regionPool.filter((g) => g.groups.length === 1 && g.groups[0] === otherGrp);
  const anyNotInOwn = excludeOwnGroup
    ? regionPool.filter((g) => !g.groups.includes(excludeOwnGroup))
    : [];
  const tradDistinct =
    otherGrp === 'tw' || otherGrp === 'hk'
      ? regionPool.filter((g) => !g.groups.includes('cn'))
      : [];

  let pool;
  if (otherGrp === 'cn' || otherGrp === 'jp' || otherGrp === 'kr') {
    pool = strictExclusive.length > 0 ? strictExclusive : anyNotInOwn.length > 0 ? anyNotInOwn : regionPool;
  } else if (otherGrp === 'tw' && excludeOwnGroup === 'hk') {
    pool = strictExclusive.length > 0 ? strictExclusive : anyNotInOwn.length > 0 ? anyNotInOwn : regionPool;
  } else {
    pool = anyNotInOwn.length > 0 ? anyNotInOwn : tradDistinct.length > 0 ? tradDistinct : regionPool;
  }
  BONUS_POOL_CACHE.set(key, pool);
  return pool;
}

function shuffleArray(arr, rng = Math.random) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Picks a 10-character round balancing two complementary goals:
 *   1. Progressive rising-floor frontier (4 of 10 slots: 3 own-region + 1 bonus) walks the
 *      lowest drawing count in the pool (n=0 -> n=1 -> n=2 -> n=3 -> n=4 -> n=5 -> ... up to 20),
 *      ordered by real-world frequency so every glyph builds real multi-hand averages without stalling.
 *   2. Everyday Zipfian curve W(rank, n) = (rank + 450)^-2.0 * (1 + n)^-1.95 fills the other 6 slots
 *      so rounds always include recognizable, fun everyday characters.
 */
export function pickCrossRegionRound(originId = 'other', optsOrRng = {}) {
  const opts = typeof optsOrRng === 'function' ? { rng: optsOrRng } : optsOrRng || {};
  const rng = opts.rng || Math.random;
  const atlas = opts.atlas || {};
  const seenSet =
    Array.isArray(opts.seenIds) && opts.seenIds.length > 0 ? new Set(opts.seenIds) : null;
  const origin = ORIGIN_BY_ID[originId] || ORIGIN_BY_ID.other;
  const userGroup = origin.backendRegion;
  const usedIds = new Set();

  const pickWeightedSubset = (candidates, count, { onlyCount = null, skipSeen = false } = {}) => {
    const len = candidates.length;
    if (len === 0 || count <= 0) return [];

    const cumWeights = len <= SCRATCH_CUM_WEIGHTS.length ? SCRATCH_CUM_WEIGHTS : new Float64Array(len);
    const hasUsed = usedIds.size > 0;
    let totalW = 0;
    let eligibleCount = 0;
    let rank = 0;

    for (let i = 0; i < len; i++) {
      const g = candidates[i];
      if ((hasUsed && usedIds.has(g.id)) || (skipSeen && seenSet.has(g.id))) {
        cumWeights[i] = totalW;
        continue;
      }
      const n = glyphCount(atlas, g.id);
      if (onlyCount !== null && n !== onlyCount) {
        cumWeights[i] = totalW;
        rank++;
        continue;
      }
      const freqW = rank < FREQ_WEIGHTS.length ? FREQ_WEIGHTS[rank] : Math.pow(rank + RANK_OFFSET, RANK_EXP);
      totalW += onlyCount !== null ? freqW : freqW * countWeight(n);
      cumWeights[i] = totalW;
      eligibleCount++;
      rank++;
    }

    if (eligibleCount === 0 || totalW <= 0) return [];

    const picked = [];
    const target = Math.min(count, eligibleCount);
    let attempts = 0;
    const maxAttempts = target * 16 + 32;

    while (picked.length < target && attempts < maxAttempts) {
      attempts++;
      const r = rng() * totalW;
      let lo = 0;
      let hi = len - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (cumWeights[mid] <= r) lo = mid + 1;
        else hi = mid;
      }
      const chosen = candidates[lo];
      if (
        chosen &&
        !usedIds.has(chosen.id) &&
        (!skipSeen || !seenSet.has(chosen.id)) &&
        (onlyCount === null || glyphCount(atlas, chosen.id) === onlyCount)
      ) {
        usedIds.add(chosen.id);
        picked.push(chosen);
      }
    }

    if (picked.length < target) {
      for (let i = 0; i < len && picked.length < target; i++) {
        const chosen = candidates[i];
        if (
          !usedIds.has(chosen.id) &&
          (!skipSeen || !seenSet.has(chosen.id)) &&
          (onlyCount === null || glyphCount(atlas, chosen.id) === onlyCount)
        ) {
          usedIds.add(chosen.id);
          picked.push(chosen);
        }
      }
    }
    return picked;
  };

  const pickBalancedWeighted = (candidates, count, frontierCount = 0) => {
    const len = candidates.length;
    if (len === 0 || count <= 0) return [];

    let skipSeen = false;
    if (seenSet) {
      let unseenCount = 0;
      for (let i = 0; i < len; i++) {
        const id = candidates[i].id;
        if (!usedIds.has(id) && !seenSet.has(id) && ++unseenCount >= count) {
          skipSeen = true;
          break;
        }
      }
    }

    const picked = [];
    const wantFrontier = Math.min(count, frontierCount);
    if (wantFrontier > 0) {
      // Walk lowest existing n (0 -> 1 -> 2 -> 3 -> 4 -> 5 -> ...) until wantFrontier slots are filled
      let guard = 0;
      while (picked.length < wantFrontier && guard++ < 6) {
        let minN = Infinity;
        for (let i = 0; i < len; i++) {
          const id = candidates[i].id;
          if ((usedIds.size > 0 && usedIds.has(id)) || (skipSeen && seenSet.has(id))) continue;
          const n = glyphCount(atlas, id);
          if (n < minN) {
            minN = n;
            if (minN === 0) break;
          }
        }
        if (minN >= FRONTIER_TARGET_N) break;
        const batch = pickWeightedSubset(candidates, wantFrontier - picked.length, { onlyCount: minN, skipSeen });
        if (batch.length === 0) break;
        picked.push(...batch);
      }
    }

    if (picked.length < count) {
      picked.push(...pickWeightedSubset(candidates, count - picked.length, { skipSeen }));
    }
    return shuffleArray(picked, rng);
  };

  const poolTotalWeight = (pool) => {
    const step = pool.length > 600 ? Math.ceil(pool.length / 400) : 1;
    let sum = 0;
    for (let i = 0; i < pool.length; i += step) {
      const freqW = i < FREQ_WEIGHTS.length ? FREQ_WEIGHTS[i] : Math.pow(i + RANK_OFFSET, RANK_EXP);
      sum += freqW * countWeight(glyphCount(atlas, pool[i].id));
    }
    return sum * step;
  };

  const pickWeightedRegions = (candidates, count, excludeOwnGroup) => {
    const remaining = candidates.map((grp) => ({
      grp,
      w: Math.max(1e-12, poolTotalWeight(getBonusPool(grp, excludeOwnGroup))),
    }));
    const chosen = [];
    while (chosen.length < count && remaining.length > 0) {
      let tot = 0;
      for (const item of remaining) tot += item.w;
      let r = rng() * tot;
      let idx = remaining.length - 1;
      for (let i = 0; i < remaining.length; i++) {
        r -= remaining[i].w;
        if (r <= 0) {
          idx = i;
          break;
        }
      }
      chosen.push(remaining.splice(idx, 1)[0].grp);
    }
    return chosen;
  };

  const pickForBonusRegion = (otherGrp, excludeOwnGroup, useFrontier = false) => {
    const pool = getBonusPool(otherGrp, excludeOwnGroup);
    return pickBalancedWeighted(pool, 1, useFrontier ? 1 : 0)[0] || null;
  };

  if (ALL_REGION_GROUPS.includes(userGroup)) {
    let firstSeven;
    if (userGroup === 'kr') {
      const pickedSyllables = pickBalancedWeighted(KR_HANGUL_SYLLABLES, 6, 3);
      const pickedJamo = pickBalancedWeighted(KR_HANGUL_JAMO, 7 - pickedSyllables.length, 0);
      firstSeven = shuffleArray([...pickedSyllables, ...pickedJamo], rng).map((g) => ({
        ...g,
        isCrossRegion: false,
      }));
    } else {
      const ownPool = POOL_BY_GROUP[userGroup] || CATALOG;
      firstSeven = pickBalancedWeighted(ownPool, 7, 3).map((g) => ({ ...g, isCrossRegion: false }));
    }

    const otherGroups = pickWeightedRegions(
      ALL_REGION_GROUPS.filter((g) => g !== userGroup),
      3,
      userGroup
    );
    const lastThree = [];
    otherGroups.forEach((otherGrp, idx) => {
      const chosen = pickForBonusRegion(otherGrp, userGroup, idx === 0);
      if (chosen) {
        lastThree.push({ ...chosen, isCrossRegion: true, crossGroup: otherGrp });
      }
    });
    return [...firstSeven, ...shuffleArray(lastThree, rng)];
  }

  const firstSeven = pickBalancedWeighted(CATALOG, 7, 3).map((g) => ({ ...g, isCrossRegion: false }));
  const threeGroups = pickWeightedRegions(ALL_REGION_GROUPS, 3, null);
  const lastThree = [];
  threeGroups.forEach((grp, idx) => {
    const chosen = pickForBonusRegion(grp, null, idx === 0);
    if (chosen) {
      lastThree.push({ ...chosen, isCrossRegion: true, crossGroup: grp });
    }
  });
  return [...firstSeven, ...shuffleArray(lastThree, rng)];
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_INV = Object.fromEntries([...B64].map((c, i) => [c, i]));

function clamp63(v) {
  return Math.max(0, Math.min(63, Math.round((v / 1000) * 63)));
}

function unclamp63(q) {
  return Math.round((q / 63) * 1000);
}

function encodeUtf8Url(str) {
  const clean = String(str || '').trim().slice(0, 32);
  if (!clean) return '';
  const bytes = new TextEncoder().encode(clean);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeUtf8Url(b64u) {
  if (!b64u) return '';
  try {
    const pad = b64u.length % 4 === 0 ? '' : '='.repeat(4 - (b64u.length % 4));
    const bin = atob(b64u.replace(/-/g, '+').replace(/_/g, '/') + pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes).trim().slice(0, 32);
  } catch {
    return '';
  }
}

/**
 * Compactly encodes a session ({ originId, nickname, items: [{ glyphId, strokes }] })
 * into a URL-safe string for `#replay=<payload>`.
 */
export function encodeReplayPayload({ originId = 'other', nickname = '', items = [] }) {
  const safeOrigin = ORIGIN_BY_ID[originId] ? originId : 'other';
  const namePart = encodeUtf8Url(nickname);
  const encodedItems = items.slice(0, 10).map((item) => {
    const fitted = fitBox(item.strokes || []);
    const strokeParts = fitted.slice(0, 24).map((st) => {
      const simp = simplify(st, 22);
      const pts = simp.length > 8 ? downsamplePoints(simp, 8) : simp;
      let s = '';
      for (const [x, y] of pts) {
        s += B64[clamp63(x)] + B64[clamp63(y)];
      }
      return s;
    });
    const cpHex = (item.glyphId || '').replace(/^U\+/i, '');
    return `${cpHex}.${strokeParts.join(',')}`;
  });
  return `v2~${safeOrigin}~${namePart}~${encodedItems.join(';')}`;
}

function downsamplePoints(pts, maxPts) {
  if (pts.length <= maxPts) return pts;
  const out = [];
  for (let i = 0; i < maxPts; i++) {
    const idx = Math.round((i / (maxPts - 1)) * (pts.length - 1));
    out.push(pts[idx]);
  }
  return out;
}

/**
 * Decodes `#replay=<payload>` back into `{ originId, origin, nickname, items }`.
 * Supports both v2 (with nickname) and v1 payloads. Returns null if malformed.
 */
export function decodeReplayPayload(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const clean = raw.replace(/^#?replay=/, '').trim();
    const parts = clean.split('~');
    const ver = parts[0];
    if ((ver !== 'v1' && ver !== 'v2') || (ver === 'v1' && parts.length < 3) || (ver === 'v2' && parts.length < 4)) {
      return null;
    }
    const originId = ORIGIN_BY_ID[parts[1]] ? parts[1] : 'other';
    const nickname = ver === 'v2' ? decodeUtf8Url(parts[2]) : '';
    const rawItemsStr = ver === 'v2' ? parts[3] : parts[2];
    const rawItems = rawItemsStr.split(';').filter(Boolean);
    const items = [];
    for (const chunk of rawItems.slice(0, 10)) {
      const dotIdx = chunk.indexOf('.');
      if (dotIdx <= 0) continue;
      const hex = chunk.slice(0, dotIdx).toUpperCase();
      const glyphId = `U+${hex}`;
      const meta = CATALOG_BY_ID[glyphId];
      if (!meta) continue;
      const strokeStrs = chunk.slice(dotIdx + 1).split(',').filter(Boolean);
      const strokes = [];
      for (const ss of strokeStrs) {
        if (ss.length < 2 || ss.length % 2 !== 0) continue;
        const pts = [];
        for (let i = 0; i < ss.length; i += 2) {
          const qx = B64_INV[ss[i]];
          const qy = B64_INV[ss[i + 1]];
          if (qx === undefined || qy === undefined) continue;
          pts.push([unclamp63(qx), unclamp63(qy)]);
        }
        if (pts.length > 0) strokes.push(pts);
      }
      if (strokes.length > 0) {
        items.push({ glyphId, meta, strokes });
      }
    }
    if (items.length === 0) return null;
    return {
      originId,
      origin: ORIGIN_BY_ID[originId],
      nickname,
      items,
    };
  } catch {
    return null;
  }
}

export function buildReplayUrl(payloadObj) {
  const encoded = encodeReplayPayload(payloadObj);
  if (typeof window === 'undefined') return `#replay=${encoded}`;
  return `${window.location.origin}${window.location.pathname}#replay=${encoded}`;
}

/**
 * Stroke-order color gradient from Sumi ink (#161614) to Cinnabar seal (#b8372c)
 */
function strokeColor(idx, total) {
  if (total <= 1) return '#161614';
  const t = idx / (total - 1);
  const r = Math.round(22 + (184 - 22) * t);
  const g = Math.round(22 + (55 - 22) * t);
  const b = Math.round(20 + (44 - 20) * t);
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * Draws a crisp 1080x1350 PNG summary card of all 10 hand-drawn characters
 * with stroke-order colors, stroke numbers, nickname, chosen country badge, and site URL.
 */
export async function renderSessionCardBlob({
  originId = 'other',
  nickname = '',
  items = [],
  lang = 'en',
}) {
  const W = 1080;
  const H = 1350;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const uiFont =
    'Inter, "Noto Sans TC", "Noto Sans SC", "Noto Sans JP", "Noto Sans KR", -apple-system, sans-serif';

  // Xuan paper background
  ctx.fillStyle = '#f7f5f0';
  ctx.fillRect(0, 0, W, H);

  // Subtle top bar
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, 112);
  ctx.fillStyle = '#e4dfd4';
  ctx.fillRect(0, 112, W, 2);

  // Brand wordmark
  ctx.fillStyle = '#161614';
  ctx.font = '600 34px "Noto Serif TC", Georgia, serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(t(lang, 'brandNative'), 56, 57);

  // Origin pill on right
  const origin = ORIGIN_BY_ID[originId] || ORIGIN_BY_ID.other;
  const badgeText = `${origin.flag} ${t(lang, `region_${origin.id}`)}`;
  ctx.font = `600 24px ${uiFont}`;
  const tw = ctx.measureText(badgeText).width;
  const bw = tw + 40;
  ctx.fillStyle = '#f1ede4';
  ctx.strokeStyle = '#d4cdc0';
  ctx.lineWidth = 2;
  roundRect(ctx, W - 56 - bw, 33, bw, 46, 23);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#161614';
  ctx.textAlign = 'center';
  ctx.fillText(badgeText, W - 56 - bw / 2, 57);

  // Headline with nickname
  const cleanNick = String(nickname || '').trim().slice(0, 32);
  const headline = cleanNick
    ? t(lang, 'whoseTenHands', { name: cleanNick })
    : t(lang, 'myTenHands');
  ctx.fillStyle = '#161614';
  ctx.font = `700 40px ${uiFont}`;
  ctx.textAlign = 'center';
  ctx.fillText(headline, W / 2, 186);

  ctx.fillStyle = '#6f6a60';
  ctx.font = `400 21px ${uiFont}`;
  ctx.fillText(t(lang, 'replaySubtitle'), W / 2, 232);

  // Balanced 4 + 4 + 2 centered grid (each cell 224x272)
  const rows = [items.slice(0, 4), items.slice(4, 8), items.slice(8, 10)];
  const cellW = 224;
  const cellH = 272;
  const gapX = 22;
  const gapY = 22;
  const startY = 278;

  rows.forEach((rowItems, rIdx) => {
    if (rowItems.length === 0) return;
    const rowWidth = rowItems.length * cellW + (rowItems.length - 1) * gapX;
    const startX = (W - rowWidth) / 2;
    const y = startY + rIdx * (cellH + gapY);

    rowItems.forEach((item, cIdx) => {
      const x = startX + cIdx * (cellW + gapX);
      const meta = item.meta || CATALOG_BY_ID[item.glyphId];
      const strokes = fitBox(item.strokes || []);

      // Card box
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#dfd9cd';
      ctx.lineWidth = 2;
      roundRect(ctx, x, y, cellW, cellH, 16);
      ctx.fill();
      ctx.stroke();

      // Flags top
      ctx.fillStyle = '#161614';
      ctx.font = '400 18px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(meta?.flags || '', x + cellW / 2, y + 26);

      // Subtle inner guide cross
      const boxPad = 24;
      const gSize = cellW - boxPad * 2;
      const gx = x + boxPad;
      const gy = y + 46;
      ctx.save();
      ctx.strokeStyle = '#efece4';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(gx + gSize / 2, gy);
      ctx.lineTo(gx + gSize / 2, gy + gSize);
      ctx.moveTo(gx, gy + gSize / 2);
      ctx.lineTo(gx + gSize, gy + gSize / 2);
      ctx.stroke();
      ctx.restore();

      // Draw strokes colored by exact stroke order
      strokes.forEach((pts, sIdx) => {
        if (!pts || pts.length === 0) return;
        const col = strokeColor(sIdx, strokes.length);
        ctx.strokeStyle = col;
        ctx.fillStyle = col;
        ctx.lineWidth = 8.5;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        if (pts.length === 1) {
          const sx = gx + (pts[0][0] / 1000) * gSize;
          const sy = gy + (pts[0][1] / 1000) * gSize;
          ctx.beginPath();
          ctx.arc(sx, sy, 4.2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          traceSmoothStroke(ctx, pts, (px) => gx + (px / 1000) * gSize, (py) => gy + (py / 1000) * gSize);
          ctx.stroke();
        }

        // Start dot with stroke number for clarity (compact)
        const [x0, y0] = pts[0];
        const sx0 = gx + (x0 / 1000) * gSize;
        const sy0 = gy + (y0 / 1000) * gSize;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(sx0, sy0, 9.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.8;
        ctx.stroke();
        ctx.fillStyle = col;
        ctx.font = '700 10.5px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(sIdx + 1), sx0, sy0 + 0.5);
      });

      // Reference character + optional romanization + stroke count bottom
      const roman = (meta?.reading || '').split('/')[0].trim();
      const refChar = meta?.char || '';
      const strokesTxt = t(lang, 'strokesUnit', { n: strokes.length });
      ctx.fillStyle = '#161614';
      ctx.font = `700 20px ${uiFont}`;
      ctx.textAlign = 'center';
      ctx.fillText(
        roman ? `${refChar}  ${roman}  ${strokesTxt}` : `${refChar}  ${strokesTxt}`,
        x + cellW / 2,
        y + cellH - 22
      );
    });
  });

  // Footer strip with live URL
  ctx.fillStyle = '#161614';
  roundRect(ctx, 170, 1210, W - 340, 82, 41);
  ctx.fill();
  ctx.fillStyle = '#d4cdc0';
  ctx.font = `400 19px ${uiFont}`;
  ctx.textAlign = 'center';
  ctx.fillText(t(lang, 'drawYourOwnTen'), W / 2, 1237);
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 22px "JetBrains Mono", monospace';
  const host = typeof window !== 'undefined' ? window.location.host : 'sinosphere-sans.com';
  ctx.fillText(host, W / 2, 1268);

  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/png');
  });
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
