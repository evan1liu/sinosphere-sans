/**
 * Shareable 10-Character Stroke-Order Replay Encoder & PNG Card Renderer
 *
 * - Encodes a completed set of up to 10 drawings into a compact URL hash (#replay=...)
 *   so friends can tap a link and watch every stroke animate 1→2→3 in real time.
 * - Renders a crisp 1080x1350 PNG results card on an HTML5 <canvas> ready for
 *   native mobile Share (iMessage / LINE / Instagram / WeChat) or desktop download.
 */

import { CATALOG, CATALOG_BY_ID, EXTENDED_CJK_BLOCKS, lookupGlyphById } from '../../shared/catalog.js';
import { fitBox, simplify } from '../../shared/averaging.js';
import { traceSmoothStroke } from '../../shared/strokePath.js';
import { t } from '../../shared/i18n.js';
import { canRenderGlyph } from './tofuGuard.js';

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

// Pre-indexed static candidate pools + typed-array scratch buffers so pickCrossRegionRound runs in <2ms over ~32.5k glyphs
const GLYPH_IDX_BY_ID = new Map(CATALOG.map((g, i) => [g.id, i]));
const indexPool = (glyphs) => ({
  glyphs,
  idxs: Int32Array.from(glyphs, (g) => GLYPH_IDX_BY_ID.get(g.id) ?? -1),
});
const CATALOG_POOL = indexPool(CATALOG);
const POOL_BY_GROUP = Object.fromEntries(
  ALL_REGION_GROUPS.map((grp) => [grp, CATALOG.filter((g) => g.groups.includes(grp))])
);
const KR_HANGUL_SYLLABLES = CATALOG.filter((g) => g.scriptType === 'hangul_syllable');
const KR_HANGUL_JAMO = CATALOG.filter((g) => g.scriptType === 'hangul_jamo');
// Unified Korean Hangul pool: 2,350 Tier-1 syllables first, 51 Jamo alongside, 8,822 Tier-2 syllables after
const KR_HANGUL_ALL = [
  ...KR_HANGUL_SYLLABLES.filter((g) => g.tier !== 2),
  ...KR_HANGUL_JAMO,
  ...KR_HANGUL_SYLLABLES.filter((g) => g.tier === 2),
];
const OWN_POOL_BY_GROUP = Object.fromEntries(
  ALL_REGION_GROUPS.map((grp) => [
    grp,
    indexPool(grp === 'kr' ? KR_HANGUL_ALL : POOL_BY_GROUP[grp] || CATALOG),
  ])
);
const BONUS_POOL_CACHE = new Map();
// Reusable scratch buffers + precomputed Zipfian rank & count weights
const SCRATCH_CUM_WEIGHTS = new Float64Array(CATALOG.length);
const SCRATCH_COUNTS = new Int32Array(CATALOG.length);
const SCRATCH_USED = new Uint8Array(CATALOG.length);
const SCRATCH_SEEN = new Uint8Array(CATALOG.length);
const RANK_OFFSET = 450;
const RANK_EXP = -2.0;
const COUNT_EXP = -1.35;
const SATURATION_N = 20;
const SATURATION_TAPER_EXP = 3.0;
const MAX_SATURATED_PER_ROUND = 2;
const FRONTIER_TARGET_N = 20;
const EXT_FRONTIER_MIN_N = 2;
const SURPLUS_HANDOFF_MIN_N = 5;
const SURPLUS_HANDOFF_LEAD = 1;
const EXT_BLOCK_TOTAL_SPAN = EXTENDED_CJK_BLOCKS.reduce((sum, b) => sum + (b.end - b.start + 1), 0);

/**
 * Samples a single renderable Tier-3 Extension B–I glyph from EXTENDED_CJK_BLOCKS in O(1),
 * trying up to `maxAttempts` (default 12) random draws while skipping materialized CATALOG
 * glyphs, excluded IDs, already-drawn glyphs (>= maxExistingN), and unrenderable tofu boxes.
 */
export function sampleExtendedCjkGlyph({
  rng = Math.random,
  atlas = null,
  excludeIds = null,
  maxAttempts = 12,
  maxExistingN = 1,
  renderCheck = canRenderGlyph,
} = {}) {
  if (EXT_BLOCK_TOTAL_SPAN <= 0) return null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let offset = Math.floor(rng() * EXT_BLOCK_TOTAL_SPAN);
    let cp = -1;
    for (let i = 0; i < EXTENDED_CJK_BLOCKS.length; i++) {
      const b = EXTENDED_CJK_BLOCKS[i];
      const span = b.end - b.start + 1;
      if (offset < span) {
        cp = b.start + offset;
        break;
      }
      offset -= span;
    }
    if (cp < 0) continue;
    const id = 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
    if (GLYPH_IDX_BY_ID.has(id)) continue;
    if (excludeIds && excludeIds.has(id)) continue;
    if (atlas && typeof atlas === 'object') {
      const raw = atlas[id];
      const existingN = raw ? (typeof raw === 'number' ? raw : raw.n || 0) : 0;
      if (existingN >= maxExistingN) continue;
    }
    const meta = lookupGlyphById(id);
    if (!meta) continue;
    if (renderCheck && !renderCheck(meta.char)) continue;
    return meta;
  }
  return null;
}
const FREQ_WEIGHTS = Float64Array.from(
  { length: CATALOG.length },
  (_, rank) => Math.pow(rank + RANK_OFFSET, RANK_EXP)
);
const calcCountWeight = (n) => {
  const base = Math.pow(1 + n, COUNT_EXP);
  return n >= SATURATION_N
    ? base * Math.pow((SATURATION_N + 1) / (1 + n), SATURATION_TAPER_EXP)
    : base;
};
const COUNT_WEIGHTS = Float64Array.from({ length: 256 }, (_, n) => calcCountWeight(n));
const countWeight = (n) => (n < COUNT_WEIGHTS.length ? COUNT_WEIGHTS[n] : calcCountWeight(n));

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
  const indexed = indexPool(pool);
  BONUS_POOL_CACHE.set(key, indexed);
  return indexed;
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
 *   1. Default 6 own-region (3 rising-floor lowest-n + 3 everyday Zipf) +
 *      4 neighboring-region (2 rising-floor lowest-n + 2 everyday Zipf), ALL 10 shuffled together.
 *      Rising-floor slots walk lowest existing n (n=0 -> 1 -> 2 -> 3 -> 4 -> 5 -> ... up to 20),
 *      ordered by real-world frequency so every glyph builds multi-hand averages without stalling.
 *   2. Generalized dynamic surplus handoff: for any regional user, whenever ownMinN >= 5 and
 *      ownMinN > bestNeighborMinN + 1, 1 own rising-floor slot automatically shifts to an extra
 *      neighboring rising-floor slot (5 own [2+3] + 5 neighbor [3+2], still all 10 shuffled).
 *      Neighboring rising-floor slots target the lowest-min(n) neighboring region(s) weighted by
 *      their Zipfian rising-floor mass.
 *   3. Everyday Zipfian curve W(rank, n) = (rank + 450)^-2.0 * (1 + n)^-1.35 (with steep continuous
 *      taper (21 / (1 + n))^3.0 for n >= 20) + round-wide hard cap of <= 2 glyphs with n >= 20
 *      (preferring n < 20 once cap is reached, falling back only if no n < 20 remain).
 */
export function pickCrossRegionRound(originId = 'other', optsOrRng = {}) {
  const opts = typeof optsOrRng === 'function' ? { rng: optsOrRng } : optsOrRng || {};
  const rng = opts.rng || Math.random;
  const atlas = opts.atlas;
  const seenIds = Array.isArray(opts.seenIds) && opts.seenIds.length > 0 ? opts.seenIds : null;
  const renderCheck = typeof opts.canRenderGlyph === 'function' ? opts.canRenderGlyph : canRenderGlyph;
  const origin = ORIGIN_BY_ID[originId] || ORIGIN_BY_ID.other;
  const userGroup = origin.backendRegion;

  // Hydrate typed-array lookup tables once per round (avoids V8 prototype-chain misses on sparse atlas objects)
  const counts = SCRATCH_COUNTS;
  const used = SCRATCH_USED;
  const seen = SCRATCH_SEEN;
  counts.fill(0);
  used.fill(0);
  if (atlas && typeof atlas === 'object') {
    const keys = Object.keys(atlas);
    for (let i = 0; i < keys.length; i++) {
      const id = keys[i];
      const idx = GLYPH_IDX_BY_ID.get(id);
      if (idx !== undefined) {
        const raw = atlas[id];
        counts[idx] = raw ? (typeof raw === 'number' ? raw : raw.n || 0) : 0;
      }
    }
  }
  let hasSeen = false;
  if (seenIds) {
    seen.fill(0);
    for (let i = 0; i < seenIds.length; i++) {
      const idx = GLYPH_IDX_BY_ID.get(seenIds[i]);
      if (idx !== undefined) {
        seen[idx] = 1;
        hasSeen = true;
      }
    }
  }

  let satPicked = 0;

  const hasUnseenInPool = (pool, needed = 1) => {
    if (!hasSeen) return false;
    const idxs = pool.idxs;
    let unseenCount = 0;
    for (let i = 0; i < idxs.length; i++) {
      const idx = idxs[i];
      if (!used[idx] && !seen[idx] && ++unseenCount >= needed) return true;
    }
    return false;
  };

  const poolMinN = (pool) => {
    const idxs = pool.idxs;
    let minN = Infinity;
    for (let i = 0; i < idxs.length; i++) {
      const n = counts[idxs[i]];
      if (n < minN) {
        minN = n;
        if (minN === 0) return 0;
      }
    }
    return minN;
  };

  const computeFrontierStats = (pool, skipSeen) => {
    const idxs = pool.idxs;
    const len = idxs.length;
    let minN = Infinity;
    let atMinWeight = 0;
    let atMinCount = 0;
    let rank = 0;

    for (let i = 0; i < len; i++) {
      const idx = idxs[i];
      if (used[idx] || (skipSeen && seen[idx])) continue;
      const n = counts[idx];
      const freqW =
        rank < FREQ_WEIGHTS.length ? FREQ_WEIGHTS[rank] : Math.pow(rank + RANK_OFFSET, RANK_EXP);
      rank++;
      if (n < minN) {
        minN = n;
        atMinWeight = freqW;
        atMinCount = 1;
      } else if (n === minN) {
        atMinWeight += freqW;
        atMinCount++;
      }
    }
    return { minN, atMinWeight, atMinCount };
  };

  const pickWeightedIndex = (weights) => {
    let tot = 0;
    for (let i = 0; i < weights.length; i++) tot += weights[i];
    if (tot <= 0) return -1;
    let r = rng() * tot;
    for (let i = 0; i < weights.length; i++) {
      r -= weights[i];
      if (r <= 0) return i;
    }
    return weights.length - 1;
  };

  const pickWeightedSubset = (
    pool,
    count,
    { onlyCount = null, skipSeen = false, excludeSaturated = false, maxSaturated = Infinity } = {}
  ) => {
    const glyphs = pool.glyphs;
    const idxs = pool.idxs;
    const len = glyphs.length;
    if (len === 0 || count <= 0) return [];

    const cumWeights =
      len <= SCRATCH_CUM_WEIGHTS.length ? SCRATCH_CUM_WEIGHTS : new Float64Array(len);
    let totalW = 0;
    let eligibleCount = 0;
    let rank = 0;

    for (let i = 0; i < len; i++) {
      const idx = idxs[i];
      if (used[idx] || (skipSeen && seen[idx])) {
        cumWeights[i] = totalW;
        continue;
      }
      const n = counts[idx];
      if ((onlyCount !== null && n !== onlyCount) || (excludeSaturated && n >= SATURATION_N)) {
        cumWeights[i] = totalW;
        rank++;
        continue;
      }
      const freqW =
        rank < FREQ_WEIGHTS.length ? FREQ_WEIGHTS[rank] : Math.pow(rank + RANK_OFFSET, RANK_EXP);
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
    let satInCall = 0;
    let hitSatCap = false;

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
      const idx = idxs[lo];
      if (used[idx] || (skipSeen && seen[idx])) continue;
      const n = counts[idx];
      if (onlyCount !== null && n !== onlyCount) continue;
      if (excludeSaturated && n >= SATURATION_N) continue;
      if (n >= SATURATION_N && satInCall >= maxSaturated) {
        hitSatCap = true;
        break;
      }
      used[idx] = 1;
      picked.push(glyphs[lo]);
      if (n >= SATURATION_N) {
        satPicked++;
        satInCall++;
        if (picked.length < target && satInCall >= maxSaturated) {
          hitSatCap = true;
          break;
        }
      }
    }

    if (!hitSatCap && picked.length < target) {
      for (let i = 0; i < len && picked.length < target; i++) {
        const idx = idxs[i];
        if (used[idx] || (skipSeen && seen[idx])) continue;
        const n = counts[idx];
        if (onlyCount !== null && n !== onlyCount) continue;
        if (excludeSaturated && n >= SATURATION_N) continue;
        if (n >= SATURATION_N && satInCall >= maxSaturated) break;
        used[idx] = 1;
        picked.push(glyphs[i]);
        if (n >= SATURATION_N) {
          satPicked++;
          satInCall++;
        }
      }
    }
    return picked;
  };

  const pickCappedEveryday = (pool, count, skipSeen) => {
    const picked = [];
    const fill = (useSkipSeen) => {
      let guard = 0;
      while (picked.length < count && guard++ < 4) {
        const need = count - picked.length;
        if (satPicked < MAX_SATURATED_PER_ROUND) {
          const batch = pickWeightedSubset(pool, need, {
            skipSeen: useSkipSeen,
            maxSaturated: MAX_SATURATED_PER_ROUND - satPicked,
          });
          picked.push(...batch);
          if (batch.length === 0) break;
        } else {
          const batch = pickWeightedSubset(pool, need, {
            skipSeen: useSkipSeen,
            excludeSaturated: true,
          });
          picked.push(...batch);
          break;
        }
      }
    };

    fill(skipSeen);
    if (picked.length < count && skipSeen) {
      fill(false);
    }
    // Fall back to saturated candidates ONLY if no n < 20 candidates remain in the pool
    if (picked.length < count) {
      picked.push(...pickWeightedSubset(pool, count - picked.length, { skipSeen }));
    }
    if (picked.length < count && skipSeen) {
      picked.push(...pickWeightedSubset(pool, count - picked.length, { skipSeen: false }));
    }
    return picked;
  };

  const pickBalancedWeighted = (pool, count, frontierCount = 0) => {
    const idxs = pool.idxs;
    const len = idxs.length;
    if (len === 0 || count <= 0) return [];

    const skipSeen = hasUnseenInPool(pool, count);
    const picked = [];
    const wantFrontier = Math.min(count, frontierCount);
    if (wantFrontier > 0) {
      // Walk lowest existing n (0 -> 1 -> 2 -> 3 -> 4 -> 5 -> ...) until wantFrontier slots are filled
      let guard = 0;
      while (picked.length < wantFrontier && guard++ < 6) {
        let minN = Infinity;
        for (let i = 0; i < len; i++) {
          const idx = idxs[i];
          if (used[idx] || (skipSeen && seen[idx])) continue;
          const n = counts[idx];
          if (n < minN) {
            minN = n;
            if (minN === 0) break;
          }
        }
        if (minN >= FRONTIER_TARGET_N) break;
        const batch = pickWeightedSubset(pool, wantFrontier - picked.length, {
          onlyCount: minN,
          skipSeen,
        });
        if (batch.length === 0) break;
        picked.push(...batch);
      }
    }

    if (picked.length < count) {
      picked.push(...pickCappedEveryday(pool, count - picked.length, skipSeen));
    }
    return picked;
  };

  const poolTotalWeight = (pool, preferBelowSat = false) => {
    const idxs = pool.idxs;
    const len = idxs.length;
    const step = len > 600 ? Math.ceil(len / 400) : 1;
    let sum = 0;
    let sumBelowSat = 0;
    for (let i = 0; i < len; i += step) {
      const n = counts[idxs[i]];
      const freqW = i < FREQ_WEIGHTS.length ? FREQ_WEIGHTS[i] : Math.pow(i + RANK_OFFSET, RANK_EXP);
      const w = freqW * countWeight(n);
      sum += w;
      if (n < SATURATION_N) sumBelowSat += w;
    }
    if (preferBelowSat) return sumBelowSat * step;
    return sum * step;
  };

  const pickNeighborChars = (neighborGroups, excludeOwnGroup, totalCount, frontierCount) => {
    const entries = neighborGroups.map((grp) => {
      const pool = getBonusPool(grp, excludeOwnGroup);
      const skipSeen = hasUnseenInPool(pool, 1);
      return {
        grp,
        pool,
        skipSeen,
        stats: computeFrontierStats(pool, skipSeen),
      };
    });

    const neighborChars = [];
    const frontierPickedGroups = new Set();
    const allPickedGroups = new Set();

    // Rising-floor neighbor slots: target whichever neighboring region(s) have lowest min(n),
    // weighted purely by Zipfian rising-floor mass at that lowest floor.
    let guard = 0;
    while (neighborChars.length < frontierCount && guard++ < frontierCount * 4 + 4) {
      let bestMinN = Infinity;
      for (const e of entries) {
        if (e.stats.atMinCount > 0 && e.stats.minN < bestMinN) {
          bestMinN = e.stats.minN;
        }
      }
      if (bestMinN >= FRONTIER_TARGET_N) break;

      const tied = entries.filter((e) => e.stats.minN === bestMinN && e.stats.atMinCount > 0);
      if (tied.length === 0) break;

      const unpickedTied = tied.filter((e) => !frontierPickedGroups.has(e.grp));
      const candidates = unpickedTied.length > 0 ? unpickedTied : tied;

      const idx = pickWeightedIndex(candidates.map((e) => Math.max(1e-12, e.stats.atMinWeight)));
      const entry = candidates[idx >= 0 ? idx : 0];

      const batch = pickWeightedSubset(entry.pool, 1, {
        onlyCount: bestMinN,
        skipSeen: entry.skipSeen,
      });
      if (batch.length > 0) {
        neighborChars.push({ ...batch[0], isCrossRegion: true, crossGroup: entry.grp });
        frontierPickedGroups.add(entry.grp);
        allPickedGroups.add(entry.grp);
        if (neighborChars.length < frontierCount) {
          entry.skipSeen = hasUnseenInPool(entry.pool, 1);
          entry.stats = computeFrontierStats(entry.pool, entry.skipSeen);
        } else {
          entry.stats.atMinCount--;
        }
      } else {
        entry.skipSeen = hasUnseenInPool(entry.pool, 1);
        entry.stats = computeFrontierStats(entry.pool, entry.skipSeen);
      }
    }

    // Everyday Zipfian neighbor slots: fill remaining slots up to totalCount, gently preferring
    // neighboring regions not yet chosen this round and honoring the <= 2 saturation cap.
    const everydayPickedGroups = new Set();
    let evGuard = 0;
    while (neighborChars.length < totalCount && evGuard++ < totalCount * 4 + 4) {
      const preferBelowSat = satPicked >= MAX_SATURATED_PER_ROUND;
      let eligible = entries.filter((e) => !everydayPickedGroups.has(e.grp));
      if (eligible.length === 0) eligible = entries;

      if (preferBelowSat) {
        const withBelowSat = eligible.filter((e) => e.stats.minN < SATURATION_N);
        if (withBelowSat.length > 0) {
          eligible = withBelowSat;
        } else {
          const anyWithBelowSat = entries.filter((e) => e.stats.minN < SATURATION_N);
          if (anyWithBelowSat.length > 0) {
            eligible = anyWithBelowSat;
          } else {
            const anyUnfilteredBelowSat = entries.filter((e) => poolMinN(e.pool) < SATURATION_N);
            if (anyUnfilteredBelowSat.length > 0) eligible = anyUnfilteredBelowSat;
          }
        }
      }

      const weights = eligible.map((e) => {
        let w = poolTotalWeight(e.pool, preferBelowSat);
        if (preferBelowSat && w <= 0 && e.stats.minN < SATURATION_N) {
          w = e.stats.atMinWeight * countWeight(e.stats.minN);
        } else if (preferBelowSat && w <= 0) {
          w = poolTotalWeight(e.pool, false);
        }
        const diversityFactor = allPickedGroups.has(e.grp) ? 0.25 : 1.0;
        return Math.max(1e-12, w * diversityFactor);
      });

      const idx = pickWeightedIndex(weights);
      const entry = eligible[idx >= 0 ? idx : 0];
      const chosen = pickCappedEveryday(entry.pool, 1, hasUnseenInPool(entry.pool, 1))[0];
      if (chosen) {
        neighborChars.push({ ...chosen, isCrossRegion: true, crossGroup: entry.grp });
        everydayPickedGroups.add(entry.grp);
        allPickedGroups.add(entry.grp);
        const chosenIdx = GLYPH_IDX_BY_ID.get(chosen.id);
        if (chosenIdx !== undefined && entry.stats.minN === counts[chosenIdx]) {
          entry.stats.atMinCount--;
          if (entry.stats.atMinCount <= 0 && neighborChars.length < totalCount) {
            entry.skipSeen = hasUnseenInPool(entry.pool, 1);
            entry.stats = computeFrontierStats(entry.pool, entry.skipSeen);
          }
        }
      } else {
        everydayPickedGroups.add(entry.grp);
      }
    }

    return neighborChars;
  };

  const pickExtFrontierChars = (ownMinN, maxSlots) => {
    if (ownMinN < EXT_FRONTIER_MIN_N || maxSlots <= 0) return [];
    const want = ownMinN >= FRONTIER_TARGET_N ? maxSlots : 1;
    const excludeIds = new Set(seenIds || []);
    const picked = [];
    for (let i = 0; i < want; i++) {
      let g = sampleExtendedCjkGlyph({
        rng,
        atlas,
        excludeIds,
        maxAttempts: 12,
        maxExistingN: 1,
        renderCheck,
      });
      if (!g && ownMinN >= FRONTIER_TARGET_N) {
        g = sampleExtendedCjkGlyph({
          rng,
          atlas,
          excludeIds,
          maxAttempts: 12,
          maxExistingN: FRONTIER_TARGET_N,
          renderCheck,
        });
      }
      if (!g) break;
      excludeIds.add(g.id);
      picked.push({ ...g, isCrossRegion: false });
    }
    return picked;
  };

  if (ALL_REGION_GROUPS.includes(userGroup)) {
    const ownPool = OWN_POOL_BY_GROUP[userGroup] || CATALOG_POOL;
    const otherGroups = ALL_REGION_GROUPS.filter((g) => g !== userGroup);

    const ownMinN = poolMinN(ownPool);
    let bestNeighborMinN = Infinity;
    for (const otherGrp of otherGroups) {
      const m = poolMinN(getBonusPool(otherGrp, userGroup));
      if (m < bestNeighborMinN) {
        bestNeighborMinN = m;
        if (bestNeighborMinN === 0) break;
      }
    }

    const surplusHandoff =
      ownMinN >= SURPLUS_HANDOFF_MIN_N && ownMinN > bestNeighborMinN + SURPLUS_HANDOFF_LEAD;
    const ownTotal = surplusHandoff ? 5 : 6;
    const ownFrontier = surplusHandoff ? 2 : 3;
    const neighborTotal = surplusHandoff ? 5 : 4;
    const neighborFrontier = surplusHandoff ? 3 : 2;

    // Korean ownPool is purely Hangul (syllables + Jamo); Ext B–I Hanzi belong to CN/JP/TW/HK pools
    const extChars = userGroup === 'kr' ? [] : pickExtFrontierChars(ownMinN, ownFrontier);
    const bmpOwnChars = pickBalancedWeighted(
      ownPool,
      ownTotal - extChars.length,
      ownMinN >= FRONTIER_TARGET_N ? 0 : ownFrontier
    ).map((g) => ({
      ...g,
      isCrossRegion: false,
    }));
    const ownChars = [...bmpOwnChars, ...extChars];
    const neighborChars = pickNeighborChars(otherGroups, userGroup, neighborTotal, neighborFrontier);
    return shuffleArray([...ownChars, ...neighborChars], rng);
  }

  const catalogMinN = poolMinN(CATALOG_POOL);
  const extChars = pickExtFrontierChars(catalogMinN, 3);
  const ownChars = [
    ...pickBalancedWeighted(
      CATALOG_POOL,
      6 - extChars.length,
      catalogMinN >= FRONTIER_TARGET_N ? 0 : 3
    ).map((g) => ({
      ...g,
      isCrossRegion: false,
    })),
    ...extChars,
  ];
  const neighborChars = pickNeighborChars(ALL_REGION_GROUPS, null, 4, 2);
  return shuffleArray([...ownChars, ...neighborChars], rng);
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
        ctx.lineWidth = 9.8;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        if (pts.length === 1) {
          const sx = gx + (pts[0][0] / 1000) * gSize;
          const sy = gy + (pts[0][1] / 1000) * gSize;
          ctx.beginPath();
          ctx.arc(sx, sy, 4.9, 0, Math.PI * 2);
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
