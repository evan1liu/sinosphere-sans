import { CATALOG } from './catalog';
import { ORIGIN_BY_ID, ORIGIN_CHOICES } from '$lib/constants';
import { normalizeHistoricalScript, type HistoricalScriptId } from '$lib/domain/catalogRanges';
import { canRenderGlyph } from '$lib/domain/tofuGuard';
import type { AtlasEntry, GlyphMeta } from '$lib/types';
import {
  ALL_REGION_GROUPS, CATALOG_IDS, CATALOG_POOL, EXT_CJK_LAZY_COUNT, EXT_FRONTIER_MIN_N, FREQ_WEIGHTS,
  FRONTIER_TARGET_N, GLYPH_IDX_BY_ID, HARD_SATURATION_N, HISTORICAL_SCRIPT_ORDER, MAX_HIGH_SAT_PER_ROUND,
  MAX_SATURATED_PER_ROUND, OWN_POOL_BY_GROUP, RANK_EXP, RANK_OFFSET, ROUND_SIZE, SATURATION_HARD_CAP,
  SATURATION_N, SATURATION_SOFT_CAP, computeSlotPlan, everydayCountWeight, findMinExtN,
  findMinHistoricalN, getBonusPool, sampleExtendedCjkGlyph, sampleHistoricalScriptGlyph, shuffleArray,
  type IndexedPool, type SlotPlan, type SlotPlanInput,
} from './roundPickerPools';

export {
  MAX_HIGH_SAT_PER_ROUND, ORIGIN_BY_ID, ORIGIN_CHOICES, SATURATION_HARD_CAP,
  SATURATION_SOFT_CAP, computeSlotPlan, everydayCountWeight, sampleExtendedCjkGlyph,
};
export type { SlotPlan, SlotPlanInput };

const SCRATCH_CUM_WEIGHTS = new Float64Array(CATALOG.length);
const SCRATCH_COUNTS = new Int32Array(CATALOG.length);
const SCRATCH_USED = new Uint8Array(CATALOG.length);
const SCRATCH_SEEN = new Uint8Array(CATALOG.length);
const FALLBACK_CAPS = [HARD_SATURATION_N, SATURATION_SOFT_CAP, SATURATION_HARD_CAP, Infinity] as const;

export interface PickRoundOptions {
  rng?: () => number;
  atlas?: Record<string, number | AtlasEntry | undefined>;
  seenIds?: string[];
  canRenderGlyph?: (ch: string) => boolean;
}

interface PoolProgress { len: number; minN: number; meanN: number; under20Count: number; under40Count: number; satShare: number; remainingHands: number; }

export function pickCrossRegionRound(originId = 'other', optsOrRng: PickRoundOptions | (() => number) = {}): GlyphMeta[] {
  const opts: PickRoundOptions = typeof optsOrRng === 'function' ? { rng: optsOrRng } : optsOrRng || {};
  const rng = opts.rng || Math.random;
  const atlas = opts.atlas;
  const seenIds = Array.isArray(opts.seenIds) && opts.seenIds.length > 0 ? opts.seenIds : null;
  const renderCheck = typeof opts.canRenderGlyph === 'function' ? opts.canRenderGlyph : canRenderGlyph;
  const userGroup = (ORIGIN_BY_ID[originId] || ORIGIN_BY_ID.other).backendRegion;

  const counts = SCRATCH_COUNTS, used = SCRATCH_USED, seen = SCRATCH_SEEN;
  used.fill(0);
  if (atlas && typeof atlas === 'object') {
    for (let i = 0; i < CATALOG_IDS.length; i++) {
      const raw = atlas[CATALOG_IDS[i]];
      counts[i] = raw ? (typeof raw === 'number' ? raw : raw.n || 0) : 0;
    }
  } else counts.fill(0);
  let atlasKeyCount = -1;
  const getAtlasKeyCount = (): number => (atlasKeyCount < 0 ? (atlasKeyCount = atlas && typeof atlas === 'object' ? Object.keys(atlas).length : 0) : atlasKeyCount);

  let hasSeen = false;
  if (seenIds) {
    seen.fill(0);
    for (let i = 0; i < seenIds.length; i++) { const idx = GLYPH_IDX_BY_ID.get(seenIds[i]); if (idx !== undefined) { seen[idx] = 1; hasSeen = true; } }
  }
  let satPicked = 0;

  const hasUnseenInPool = (pool: IndexedPool, needed = 1): boolean => {
    if (!hasSeen) return false;
    let c = 0;
    for (let i = 0; i < pool.idxs.length; i++) if (!used[pool.idxs[i]] && !seen[pool.idxs[i]] && ++c >= needed) return true;
    return false;
  };
  const computePoolProgress = (pool: IndexedPool): PoolProgress => {
    const { idxs } = pool, len = idxs.length;
    if (len === 0) return { len: 0, minN: Infinity, meanN: 0, under20Count: 0, under40Count: 0, satShare: 1, remainingHands: 0 };
    let minN = Infinity, sumN = 0, under20Count = 0, under40Count = 0, remainingHands = 0;
    for (let i = 0; i < len; i++) {
      const n = counts[idxs[i]];
      if (n < minN) minN = n;
      sumN += n;
      if (n < SATURATION_N) { under20Count++; remainingHands += SATURATION_N - n; }
      if (n < HARD_SATURATION_N) under40Count++;
    }
    return { len, minN, meanN: sumN / len, under20Count, under40Count, satShare: 1 - under20Count / len, remainingHands };
  };
  const computeFrontierStats = (pool: IndexedPool, skipSeen: boolean) => {
    let minN = Infinity, atMinWeight = 0, atMinCount = 0, rank = 0;
    for (let i = 0; i < pool.idxs.length; i++) {
      const idx = pool.idxs[i];
      if (used[idx] || (skipSeen && seen[idx])) continue;
      const n = counts[idx], freqW = rank < FREQ_WEIGHTS.length ? FREQ_WEIGHTS[rank] : Math.pow(rank + RANK_OFFSET, RANK_EXP);
      rank++;
      if (n < minN) { minN = n; atMinWeight = freqW; atMinCount = 1; } else if (n === minN) { atMinWeight += freqW; atMinCount++; }
    }
    return { minN, atMinWeight, atMinCount };
  };
  const pickWeightedIndex = (weights: number[]): number => {
    let tot = 0;
    for (let i = 0; i < weights.length; i++) tot += weights[i];
    if (tot <= 0) return -1;
    let r = rng() * tot;
    for (let i = 0; i < weights.length; i++) { r -= weights[i]; if (r <= 0) return i; }
    return weights.length - 1;
  };
  const pickWeightedSubset = (
    pool: IndexedPool, count: number,
    { onlyCount = null as number | null, skipSeen = false, maxCountExclusive = Infinity, maxSaturated = Infinity } = {}
  ): GlyphMeta[] => {
    const { glyphs, idxs } = pool, len = glyphs.length;
    if (len === 0 || count <= 0) return [];
    const cumWeights = len <= SCRATCH_CUM_WEIGHTS.length ? SCRATCH_CUM_WEIGHTS : new Float64Array(len);
    let totalW = 0, eligibleCount = 0, rank = 0;
    for (let i = 0; i < len; i++) {
      const idx = idxs[i];
      if (used[idx] || (skipSeen && seen[idx])) { cumWeights[i] = totalW; continue; }
      const n = counts[idx];
      if ((onlyCount !== null && n !== onlyCount) || n >= maxCountExclusive) { cumWeights[i] = totalW; rank++; continue; }
      const freqW = rank < FREQ_WEIGHTS.length ? FREQ_WEIGHTS[rank] : Math.pow(rank + RANK_OFFSET, RANK_EXP);
      totalW += onlyCount !== null ? freqW : freqW * everydayCountWeight(n);
      cumWeights[i] = totalW; eligibleCount++; rank++;
    }
    if (eligibleCount === 0 || totalW <= 0) return [];
    const picked: GlyphMeta[] = [], target = Math.min(count, eligibleCount), maxAttempts = target * 16 + 32;
    let attempts = 0, satInCall = 0, hitSatCap = false;
    while (picked.length < target && attempts < maxAttempts) {
      attempts++;
      const r = rng() * totalW;
      let lo = 0, hi = len - 1;
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (cumWeights[mid] <= r) lo = mid + 1; else hi = mid; }
      const idx = idxs[lo];
      if (used[idx] || (skipSeen && seen[idx])) continue;
      const n = counts[idx];
      if ((onlyCount !== null && n !== onlyCount) || n >= maxCountExclusive) continue;
      if (n >= SATURATION_N && satInCall >= maxSaturated) { hitSatCap = true; break; }
      used[idx] = 1; picked.push(glyphs[lo]);
      if (n >= SATURATION_N) { satPicked++; satInCall++; if (picked.length < target && satInCall >= maxSaturated) { hitSatCap = true; break; } }
    }
    if (!hitSatCap && picked.length < target) {
      for (let i = 0; i < len && picked.length < target; i++) {
        const idx = idxs[i];
        if (used[idx] || (skipSeen && seen[idx])) continue;
        const n = counts[idx];
        if ((onlyCount !== null && n !== onlyCount) || n >= maxCountExclusive) continue;
        if (n >= SATURATION_N && satInCall >= maxSaturated) break;
        used[idx] = 1; picked.push(glyphs[i]);
        if (n >= SATURATION_N) { satPicked++; satInCall++; }
      }
    }
    return picked;
  };
  const pickCappedEveryday = (pool: IndexedPool, count: number, skipSeen: boolean): GlyphMeta[] => {
    const picked: GlyphMeta[] = [];
    const fillWithinCaps = (useSkipSeen: boolean) => {
      let guard = 0;
      while (picked.length < count && guard++ < 4) {
        const need = count - picked.length;
        if (satPicked < MAX_SATURATED_PER_ROUND) {
          const batch = pickWeightedSubset(pool, need, { skipSeen: useSkipSeen, maxCountExclusive: HARD_SATURATION_N, maxSaturated: MAX_SATURATED_PER_ROUND - satPicked });
          picked.push(...batch); if (batch.length === 0) break;
        } else { picked.push(...pickWeightedSubset(pool, need, { skipSeen: useSkipSeen, maxCountExclusive: SATURATION_N })); break; }
      }
    };
    fillWithinCaps(skipSeen);
    if (picked.length < count && skipSeen) fillWithinCaps(false);
    for (const cap of FALLBACK_CAPS) {
      if (picked.length >= count) break;
      picked.push(...pickWeightedSubset(pool, count - picked.length, { skipSeen, maxCountExclusive: cap }));
      if (picked.length < count && skipSeen) picked.push(...pickWeightedSubset(pool, count - picked.length, { skipSeen: false, maxCountExclusive: cap }));
    }
    return picked;
  };
  const pickBalancedWeighted = (pool: IndexedPool, count: number, frontierCount = 0): GlyphMeta[] => {
    const { idxs } = pool, len = idxs.length;
    if (len === 0 || count <= 0) return [];
    const skipSeen = hasUnseenInPool(pool, count), picked: GlyphMeta[] = [], wantFrontier = Math.min(count, frontierCount);
    let guard = 0;
    while (picked.length < wantFrontier && guard++ < 6) {
      let minN = Infinity;
      for (let i = 0; i < len; i++) { const idx = idxs[i]; if (!used[idx] && !(skipSeen && seen[idx]) && counts[idx] < minN) { minN = counts[idx]; if (minN === 0) break; } }
      if (minN >= FRONTIER_TARGET_N) break;
      const batch = pickWeightedSubset(pool, wantFrontier - picked.length, { onlyCount: minN, skipSeen });
      if (batch.length === 0) break;
      picked.push(...batch);
    }
    if (picked.length < count) picked.push(...pickCappedEveryday(pool, count - picked.length, skipSeen));
    return picked;
  };
  const poolTotalWeight = (pool: IndexedPool, maxCountExclusive = Infinity): number => {
    const { idxs } = pool, len = idxs.length, step = len > 600 ? Math.ceil(len / 400) : 1;
    let sum = 0;
    for (let i = 0; i < len; i += step) {
      const n = counts[idxs[i]];
      if (n >= maxCountExclusive) continue;
      sum += (i < FREQ_WEIGHTS.length ? FREQ_WEIGHTS[i] : Math.pow(i + RANK_OFFSET, RANK_EXP)) * everydayCountWeight(n);
    }
    return sum * step;
  };
  const pickNeighborChars = (neighborEntries: Array<{ grp: string; pool: IndexedPool; progress: PoolProgress }>, totalCount: number, frontierCount: number): GlyphMeta[] => {
    if (totalCount <= 0 || neighborEntries.length === 0) return [];
    const entries = neighborEntries.map((ne) => { const skipSeen = hasUnseenInPool(ne.pool, 1); return { ...ne, skipSeen, stats: computeFrontierStats(ne.pool, skipSeen), pickedCount: 0 }; });
    const neighborChars: GlyphMeta[] = [];
    let guard = 0;
    while (neighborChars.length < frontierCount && guard++ < frontierCount * 4 + 4) {
      let bestMinN = Infinity;
      for (const e of entries) if (e.stats.atMinCount > 0 && e.stats.minN < bestMinN) bestMinN = e.stats.minN;
      if (bestMinN >= FRONTIER_TARGET_N) break;
      const tied = entries.filter((e) => e.stats.minN === bestMinN && e.stats.atMinCount > 0);
      if (tied.length === 0) break;
      const entry = tied[Math.max(0, pickWeightedIndex(tied.map((e) => Math.max(1e-12, e.stats.atMinWeight * Math.pow(0.45, e.pickedCount)))))];
      const batch = pickWeightedSubset(entry.pool, 1, { onlyCount: bestMinN, skipSeen: entry.skipSeen });
      if (batch.length > 0) {
        neighborChars.push({ ...batch[0], isCrossRegion: true, crossGroup: entry.grp }); entry.pickedCount++;
        if (neighborChars.length < frontierCount) { entry.skipSeen = hasUnseenInPool(entry.pool, 1); entry.stats = computeFrontierStats(entry.pool, entry.skipSeen); }
        else entry.stats.atMinCount--;
      } else { entry.skipSeen = hasUnseenInPool(entry.pool, 1); entry.stats = computeFrontierStats(entry.pool, entry.skipSeen); }
    }
    let evGuard = 0;
    while (neighborChars.length < totalCount && evGuard++ < totalCount * 4 + 4) {
      const withUnder20 = entries.filter((e) => e.progress.remainingHands > 0);
      const withUnder40 = entries.filter((e) => e.progress.under40Count > 0);
      const eligible = withUnder20.length > 0 ? withUnder20 : withUnder40.length > 0 ? withUnder40 : entries;
      let minEligibleMinN = Infinity;
      for (const e of eligible) if (e.progress.minN < minEligibleMinN) minEligibleMinN = e.progress.minN;
      const weights = eligible.map((e) => {
        const diversity = Math.pow(0.55, e.pickedCount);
        if (e.progress.remainingHands > 0) {
          return Math.max(1e-12, Math.pow(e.progress.remainingHands, 0.55) * Math.pow((1 + minEligibleMinN) / (1 + e.progress.minN), 2.0) * Math.max(0.05, 1 - e.progress.satShare) * diversity);
        }
        return Math.max(1e-12, poolTotalWeight(e.pool, e.progress.under40Count > 0 ? HARD_SATURATION_N : Infinity) * diversity);
      });
      const entry = eligible[Math.max(0, pickWeightedIndex(weights))];
      const chosen = pickCappedEveryday(entry.pool, 1, hasUnseenInPool(entry.pool, 1))[0];
      if (chosen) {
        neighborChars.push({ ...chosen, isCrossRegion: true, crossGroup: entry.grp }); entry.pickedCount++;
        const chosenIdx = GLYPH_IDX_BY_ID.get(chosen.id);
        if (chosenIdx !== undefined && counts[chosenIdx] < SATURATION_N) {
          entry.progress.remainingHands = Math.max(0, entry.progress.remainingHands - (SATURATION_N - counts[chosenIdx]));
          entry.progress.under20Count = Math.max(0, entry.progress.under20Count - 1);
        }
        if (chosenIdx !== undefined && entry.stats.minN === counts[chosenIdx] && --entry.stats.atMinCount <= 0 && neighborChars.length < totalCount) {
          entry.skipSeen = hasUnseenInPool(entry.pool, 1); entry.stats = computeFrontierStats(entry.pool, entry.skipSeen);
        }
      } else entry.pickedCount += 4;
    }
    return neighborChars;
  };
  const pickExtFrontierChars = (ownMinN: number, maxSlots: number): GlyphMeta[] => {
    if (ownMinN < EXT_FRONTIER_MIN_N || maxSlots <= 0) return [];
    const excludeIds = new Set(seenIds || []), picked: GlyphMeta[] = [];
    let risingTargetN: number | null = null;
    for (let i = 0; i < maxSlots; i++) {
      let g = sampleExtendedCjkGlyph({ rng, atlas, excludeIds, maxAttempts: 64, maxExistingN: risingTargetN ?? 1, renderCheck });
      if (!g && risingTargetN === null && ownMinN >= 2 && atlas && getAtlasKeyCount() + excludeIds.size >= EXT_CJK_LAZY_COUNT) {
        const minExtN = findMinExtN(atlas, excludeIds), maxAllowedN = ownMinN >= FRONTIER_TARGET_N ? FRONTIER_TARGET_N : ownMinN;
        if (minExtN > 0 && minExtN < maxAllowedN) {
          risingTargetN = minExtN + 1;
          g = sampleExtendedCjkGlyph({ rng, atlas, excludeIds, maxAttempts: 64, maxExistingN: risingTargetN, renderCheck });
        }
      }
      if (!g) break;
      excludeIds.add(g.id); picked.push({ ...g, isCrossRegion: false });
    }
    return picked;
  };

  const isRegional = (ALL_REGION_GROUPS as ReadonlyArray<string>).includes(userGroup);
  const ownPool = isRegional ? (OWN_POOL_BY_GROUP[userGroup] || CATALOG_POOL) : CATALOG_POOL;
  const neighborGroups = isRegional ? ALL_REGION_GROUPS.filter((g) => g !== userGroup) : ALL_REGION_GROUPS;
  const ownProgress = computePoolProgress(ownPool);
  const neighborEntries = neighborGroups.map((grp) => { const pool = getBonusPool(grp, isRegional ? userGroup : null); return { grp, pool, progress: computePoolProgress(pool) }; });

  let bestNeighborMinN = Infinity, minOtherOwnMeanN = isRegional ? Infinity : ownProgress.meanN;
  for (const ne of neighborEntries) if (ne.progress.minN < bestNeighborMinN) bestNeighborMinN = ne.progress.minN;
  if (isRegional) {
    for (const grp of neighborGroups) {
      const { idxs } = OWN_POOL_BY_GROUP[grp];
      const len = idxs.length;
      if (len === 0) continue;
      let sum = 0;
      for (let i = 0; i < len; i++) sum += counts[idxs[i]];
      const meanN = sum / len;
      if (meanN < minOtherOwnMeanN) minOtherOwnMeanN = meanN;
    }
  }

  const plan = computeSlotPlan({ ownMinN: ownProgress.minN, ownMeanN: ownProgress.meanN, ownSatShare: ownProgress.satShare, bestNeighborMinN, minOtherOwnMeanN, extAvailable: ownProgress.minN >= EXT_FRONTIER_MIN_N });
  const extChars = pickExtFrontierChars(ownProgress.minN, plan.extSlots);
  const unfilledExt = plan.extSlots - extChars.length;
  let ownBmpCount = plan.ownBmpSlots, neighborCount = plan.neighborSlots;
  if (unfilledExt > 0) {
    const toNeighbor = plan.neighborLead > 0 ? Math.min(unfilledExt, Math.ceil(unfilledExt * 0.67)) : Math.min(unfilledExt, Math.max(0, 4 - neighborCount));
    neighborCount += toNeighbor; ownBmpCount += unfilledExt - toNeighbor;
  }

  const bmpOwnChars = pickBalancedWeighted(ownPool, ownBmpCount, plan.bmpOwnFrontier).map((g) => ({ ...g, isCrossRegion: false }));
  const neighborChars = pickNeighborChars(neighborEntries, neighborCount, plan.neighborFrontier);
  return shuffleArray([...bmpOwnChars, ...extChars, ...neighborChars], rng);
}

/**
 * Opt-in Historical Scripts round sampler (`'all' | 'seal' | 'tangut' | 'jurchen' | 'khitan' | 'nushu' | 'hentaigana' | 'old_hangul' | 'radicals'`).
 * Produces 10 unique rising-floor characters in <10ms with zero-tofu `renderCheck` filtering.
 * Everyday CN/JP/KR/TW/HK rounds (`pickCrossRegionRound`) NEVER invoke this or emit Tier-4 Historical glyphs.
 */
export function pickHistoricalRound(
  scriptId: HistoricalScriptId | string = 'all',
  optsOrRng: PickRoundOptions | (() => number) = {}
): GlyphMeta[] {
  const opts: PickRoundOptions = typeof optsOrRng === 'function' ? { rng: optsOrRng } : optsOrRng || {};
  const rng = opts.rng || Math.random;
  const atlas = opts.atlas || null;
  const seenIds = Array.isArray(opts.seenIds) && opts.seenIds.length > 0 ? opts.seenIds : [];
  const renderCheck = typeof opts.canRenderGlyph === 'function' ? opts.canRenderGlyph : canRenderGlyph;
  const norm = normalizeHistoricalScript(scriptId);

  const excludeIds = new Set<string>(seenIds);
  const pickedIds = new Set<string>();
  const picked: GlyphMeta[] = [];

  const pickOneFrom = (targetScript: HistoricalScriptId, relaxedSeen: boolean): GlyphMeta | null => {
    const activeExclude = relaxedSeen ? pickedIds : excludeIds;
    let g = sampleHistoricalScriptGlyph(targetScript, { rng, atlas, excludeIds: activeExclude, maxExistingN: 1, renderCheck });
    if (!g && atlas) {
      const minN = findMinHistoricalN(targetScript, atlas, activeExclude);
      if (Number.isFinite(minN)) {
        g = sampleHistoricalScriptGlyph(targetScript, { rng, atlas, excludeIds: activeExclude, maxExistingN: minN + 1, renderCheck });
      }
    }
    if (!g) {
      g = sampleHistoricalScriptGlyph(targetScript, { rng, atlas, excludeIds: activeExclude, maxExistingN: Infinity, renderCheck });
    }
    return g;
  };

  if (norm === 'all') {
    // Showcase breadth across all 8 historical scripts before filling remaining slots from the combined archive
    const orderedScripts = shuffleArray(HISTORICAL_SCRIPT_ORDER, rng);
    const slotScripts: HistoricalScriptId[] = [...orderedScripts, 'seal', 'tangut'];
    for (let i = 0; i < ROUND_SIZE && picked.length < ROUND_SIZE; i++) {
      const target = slotScripts[i] || 'all';
      const g = pickOneFrom(target, false) || pickOneFrom('all', false) || pickOneFrom(target, true) || pickOneFrom('all', true);
      if (!g) break;
      excludeIds.add(g.id);
      pickedIds.add(g.id);
      picked.push({ ...g, isCrossRegion: false });
    }
    return shuffleArray(picked, rng);
  }

  for (let i = 0; i < ROUND_SIZE; i++) {
    const g = pickOneFrom(norm, false) || pickOneFrom(norm, true);
    if (!g) break;
    excludeIds.add(g.id);
    pickedIds.add(g.id);
    picked.push({ ...g, isCrossRegion: false });
  }
  return shuffleArray(picked, rng);
}
