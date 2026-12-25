import { CATALOG } from './catalog';
import { ORIGIN_BY_ID, ORIGIN_CHOICES } from '$lib/constants';
import { canRenderGlyph } from '$lib/domain/tofuGuard';
import type { AtlasEntry, GlyphMeta } from '$lib/types';
import {
  ALL_REGION_GROUPS, CATALOG_POOL, EXT_FRONTIER_MIN_N, FREQ_WEIGHTS, FRONTIER_TARGET_N,
  GLYPH_IDX_BY_ID, MAX_SATURATED_PER_ROUND, OWN_POOL_BY_GROUP, RANK_EXP, RANK_OFFSET,
  SATURATION_N, SURPLUS_HANDOFF_LEAD, SURPLUS_HANDOFF_MIN_N, countWeight, getBonusPool,
  sampleExtendedCjkGlyph, shuffleArray, type IndexedPool,
} from './roundPickerPools';

export { ORIGIN_BY_ID, ORIGIN_CHOICES, sampleExtendedCjkGlyph };

const SCRATCH_CUM_WEIGHTS = new Float64Array(CATALOG.length);
const SCRATCH_COUNTS = new Int32Array(CATALOG.length);
const SCRATCH_USED = new Uint8Array(CATALOG.length);
const SCRATCH_SEEN = new Uint8Array(CATALOG.length);

export interface PickRoundOptions {
  rng?: () => number;
  atlas?: Record<string, number | AtlasEntry | undefined>;
  seenIds?: string[];
  canRenderGlyph?: (ch: string) => boolean;
}

export function pickCrossRegionRound(originId = 'other', optsOrRng: PickRoundOptions | (() => number) = {}): GlyphMeta[] {
  const opts: PickRoundOptions = typeof optsOrRng === 'function' ? { rng: optsOrRng } : optsOrRng || {};
  const rng = opts.rng || Math.random;
  const atlas = opts.atlas;
  const seenIds = Array.isArray(opts.seenIds) && opts.seenIds.length > 0 ? opts.seenIds : null;
  const renderCheck = typeof opts.canRenderGlyph === 'function' ? opts.canRenderGlyph : canRenderGlyph;
  const origin = ORIGIN_BY_ID[originId] || ORIGIN_BY_ID.other;
  const userGroup = origin.backendRegion;

  const counts = SCRATCH_COUNTS, used = SCRATCH_USED, seen = SCRATCH_SEEN;
  counts.fill(0); used.fill(0);
  if (atlas && typeof atlas === 'object') {
    for (const id of Object.keys(atlas)) {
      const idx = GLYPH_IDX_BY_ID.get(id);
      if (idx !== undefined) { const raw = atlas[id]; counts[idx] = raw ? (typeof raw === 'number' ? raw : raw.n || 0) : 0; }
    }
  }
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
  const poolMinN = (pool: IndexedPool): number => {
    let minN = Infinity;
    for (let i = 0; i < pool.idxs.length; i++) { const n = counts[pool.idxs[i]]; if (n < minN) { minN = n; if (minN === 0) return 0; } }
    return minN;
  };
  const computeFrontierStats = (pool: IndexedPool, skipSeen: boolean) => {
    let minN = Infinity, atMinWeight = 0, atMinCount = 0, rank = 0;
    for (let i = 0; i < pool.idxs.length; i++) {
      const idx = pool.idxs[i];
      if (used[idx] || (skipSeen && seen[idx])) continue;
      const n = counts[idx];
      const freqW = rank < FREQ_WEIGHTS.length ? FREQ_WEIGHTS[rank] : Math.pow(rank + RANK_OFFSET, RANK_EXP);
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
  const pickWeightedSubset = (pool: IndexedPool, count: number, { onlyCount = null as number | null, skipSeen = false, excludeSaturated = false, maxSaturated = Infinity } = {}): GlyphMeta[] => {
    const { glyphs, idxs } = pool, len = glyphs.length;
    if (len === 0 || count <= 0) return [];
    const cumWeights = len <= SCRATCH_CUM_WEIGHTS.length ? SCRATCH_CUM_WEIGHTS : new Float64Array(len);
    let totalW = 0, eligibleCount = 0, rank = 0;
    for (let i = 0; i < len; i++) {
      const idx = idxs[i];
      if (used[idx] || (skipSeen && seen[idx])) { cumWeights[i] = totalW; continue; }
      const n = counts[idx];
      if ((onlyCount !== null && n !== onlyCount) || (excludeSaturated && n >= SATURATION_N)) { cumWeights[i] = totalW; rank++; continue; }
      const freqW = rank < FREQ_WEIGHTS.length ? FREQ_WEIGHTS[rank] : Math.pow(rank + RANK_OFFSET, RANK_EXP);
      totalW += onlyCount !== null ? freqW : freqW * countWeight(n);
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
      if ((onlyCount !== null && n !== onlyCount) || (excludeSaturated && n >= SATURATION_N)) continue;
      if (n >= SATURATION_N && satInCall >= maxSaturated) { hitSatCap = true; break; }
      used[idx] = 1; picked.push(glyphs[lo]);
      if (n >= SATURATION_N) { satPicked++; satInCall++; if (picked.length < target && satInCall >= maxSaturated) { hitSatCap = true; break; } }
    }
    if (!hitSatCap && picked.length < target) {
      for (let i = 0; i < len && picked.length < target; i++) {
        const idx = idxs[i];
        if (used[idx] || (skipSeen && seen[idx])) continue;
        const n = counts[idx];
        if ((onlyCount !== null && n !== onlyCount) || (excludeSaturated && n >= SATURATION_N)) continue;
        if (n >= SATURATION_N && satInCall >= maxSaturated) break;
        used[idx] = 1; picked.push(glyphs[i]);
        if (n >= SATURATION_N) { satPicked++; satInCall++; }
      }
    }
    return picked;
  };
  const pickCappedEveryday = (pool: IndexedPool, count: number, skipSeen: boolean): GlyphMeta[] => {
    const picked: GlyphMeta[] = [];
    const fill = (useSkipSeen: boolean) => {
      let guard = 0;
      while (picked.length < count && guard++ < 4) {
        const need = count - picked.length;
        if (satPicked < MAX_SATURATED_PER_ROUND) {
          const batch = pickWeightedSubset(pool, need, { skipSeen: useSkipSeen, maxSaturated: MAX_SATURATED_PER_ROUND - satPicked });
          picked.push(...batch); if (batch.length === 0) break;
        } else { picked.push(...pickWeightedSubset(pool, need, { skipSeen: useSkipSeen, excludeSaturated: true })); break; }
      }
    };
    fill(skipSeen);
    if (picked.length < count && skipSeen) fill(false);
    if (picked.length < count) picked.push(...pickWeightedSubset(pool, count - picked.length, { skipSeen }));
    if (picked.length < count && skipSeen) picked.push(...pickWeightedSubset(pool, count - picked.length, { skipSeen: false }));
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
  const poolTotalWeight = (pool: IndexedPool, preferBelowSat = false): number => {
    const { idxs } = pool, len = idxs.length, step = len > 600 ? Math.ceil(len / 400) : 1;
    let sum = 0, sumBelowSat = 0;
    for (let i = 0; i < len; i += step) {
      const n = counts[idxs[i]], freqW = i < FREQ_WEIGHTS.length ? FREQ_WEIGHTS[i] : Math.pow(i + RANK_OFFSET, RANK_EXP), w = freqW * countWeight(n);
      sum += w; if (n < SATURATION_N) sumBelowSat += w;
    }
    return (preferBelowSat ? sumBelowSat : sum) * step;
  };
  const pickNeighborChars = (neighborGroups: ReadonlyArray<string>, excludeOwnGroup: string | null, totalCount: number, frontierCount: number): GlyphMeta[] => {
    const entries = neighborGroups.map((grp) => {
      const pool = getBonusPool(grp, excludeOwnGroup), skipSeen = hasUnseenInPool(pool, 1);
      return { grp, pool, skipSeen, stats: computeFrontierStats(pool, skipSeen) };
    });
    const neighborChars: GlyphMeta[] = [], frontierPickedGroups = new Set<string>(), allPickedGroups = new Set<string>();
    let guard = 0;
    while (neighborChars.length < frontierCount && guard++ < frontierCount * 4 + 4) {
      let bestMinN = Infinity;
      for (const e of entries) if (e.stats.atMinCount > 0 && e.stats.minN < bestMinN) bestMinN = e.stats.minN;
      if (bestMinN >= FRONTIER_TARGET_N) break;
      const tied = entries.filter((e) => e.stats.minN === bestMinN && e.stats.atMinCount > 0);
      if (tied.length === 0) break;
      const unpickedTied = tied.filter((e) => !frontierPickedGroups.has(e.grp)), candidates = unpickedTied.length > 0 ? unpickedTied : tied;
      const idx = pickWeightedIndex(candidates.map((e) => Math.max(1e-12, e.stats.atMinWeight)));
      const entry = candidates[idx >= 0 ? idx : 0];
      const batch = pickWeightedSubset(entry.pool, 1, { onlyCount: bestMinN, skipSeen: entry.skipSeen });
      if (batch.length > 0) {
        neighborChars.push({ ...batch[0], isCrossRegion: true, crossGroup: entry.grp });
        frontierPickedGroups.add(entry.grp); allPickedGroups.add(entry.grp);
        if (neighborChars.length < frontierCount) { entry.skipSeen = hasUnseenInPool(entry.pool, 1); entry.stats = computeFrontierStats(entry.pool, entry.skipSeen); }
        else entry.stats.atMinCount--;
      } else { entry.skipSeen = hasUnseenInPool(entry.pool, 1); entry.stats = computeFrontierStats(entry.pool, entry.skipSeen); }
    }
    const everydayPickedGroups = new Set<string>();
    let evGuard = 0;
    while (neighborChars.length < totalCount && evGuard++ < totalCount * 4 + 4) {
      const preferBelowSat = satPicked >= MAX_SATURATED_PER_ROUND;
      let eligible = entries.filter((e) => !everydayPickedGroups.has(e.grp));
      if (eligible.length === 0) eligible = entries;
      if (preferBelowSat) {
        const withBelowSat = eligible.filter((e) => e.stats.minN < SATURATION_N);
        if (withBelowSat.length > 0) eligible = withBelowSat;
        else { const anyB = entries.filter((e) => e.stats.minN < SATURATION_N); if (anyB.length > 0) eligible = anyB; else { const anyU = entries.filter((e) => poolMinN(e.pool) < SATURATION_N); if (anyU.length > 0) eligible = anyU; } }
      }
      const weights = eligible.map((e) => {
        let w = poolTotalWeight(e.pool, preferBelowSat);
        if (preferBelowSat && w <= 0 && e.stats.minN < SATURATION_N) w = e.stats.atMinWeight * countWeight(e.stats.minN);
        else if (preferBelowSat && w <= 0) w = poolTotalWeight(e.pool, false);
        return Math.max(1e-12, w * (allPickedGroups.has(e.grp) ? 0.25 : 1.0));
      });
      const idx = pickWeightedIndex(weights), entry = eligible[idx >= 0 ? idx : 0];
      const chosen = pickCappedEveryday(entry.pool, 1, hasUnseenInPool(entry.pool, 1))[0];
      if (chosen) {
        neighborChars.push({ ...chosen, isCrossRegion: true, crossGroup: entry.grp });
        everydayPickedGroups.add(entry.grp); allPickedGroups.add(entry.grp);
        const chosenIdx = GLYPH_IDX_BY_ID.get(chosen.id);
        if (chosenIdx !== undefined && entry.stats.minN === counts[chosenIdx]) {
          entry.stats.atMinCount--;
          if (entry.stats.atMinCount <= 0 && neighborChars.length < totalCount) { entry.skipSeen = hasUnseenInPool(entry.pool, 1); entry.stats = computeFrontierStats(entry.pool, entry.skipSeen); }
        }
      } else everydayPickedGroups.add(entry.grp);
    }
    return neighborChars;
  };
  const pickExtFrontierChars = (ownMinN: number, maxSlots: number): GlyphMeta[] => {
    if (ownMinN < EXT_FRONTIER_MIN_N || maxSlots <= 0) return [];
    const want = ownMinN >= FRONTIER_TARGET_N ? maxSlots : 1, excludeIds = new Set(seenIds || []), picked: GlyphMeta[] = [];
    for (let i = 0; i < want; i++) {
      let g = sampleExtendedCjkGlyph({ rng, atlas, excludeIds, maxAttempts: 12, maxExistingN: 1, renderCheck });
      if (!g && ownMinN >= FRONTIER_TARGET_N) g = sampleExtendedCjkGlyph({ rng, atlas, excludeIds, maxAttempts: 12, maxExistingN: FRONTIER_TARGET_N, renderCheck });
      if (!g) break;
      excludeIds.add(g.id); picked.push({ ...g, isCrossRegion: false });
    }
    return picked;
  };

  if ((ALL_REGION_GROUPS as ReadonlyArray<string>).includes(userGroup)) {
    const ownPool = OWN_POOL_BY_GROUP[userGroup] || CATALOG_POOL, otherGroups = ALL_REGION_GROUPS.filter((g) => g !== userGroup);
    const ownMinN = poolMinN(ownPool);
    let bestNeighborMinN = Infinity;
    for (const otherGrp of otherGroups) { const m = poolMinN(getBonusPool(otherGrp, userGroup)); if (m < bestNeighborMinN) { bestNeighborMinN = m; if (bestNeighborMinN === 0) break; } }
    const surplusHandoff = ownMinN >= SURPLUS_HANDOFF_MIN_N && ownMinN > bestNeighborMinN + SURPLUS_HANDOFF_LEAD;
    const ownTotal = surplusHandoff ? 5 : 6, ownFrontier = surplusHandoff ? 2 : 3, neighborTotal = surplusHandoff ? 5 : 4, neighborFrontier = surplusHandoff ? 3 : 2;
    const extChars = userGroup === 'kr' ? [] : pickExtFrontierChars(ownMinN, ownFrontier);
    const bmpOwnChars = pickBalancedWeighted(ownPool, ownTotal - extChars.length, ownMinN >= FRONTIER_TARGET_N ? 0 : ownFrontier).map((g) => ({ ...g, isCrossRegion: false }));
    return shuffleArray([...bmpOwnChars, ...extChars, ...pickNeighborChars(otherGroups, userGroup, neighborTotal, neighborFrontier)], rng);
  }
  const catalogMinN = poolMinN(CATALOG_POOL), extChars = pickExtFrontierChars(catalogMinN, 3);
  const ownChars = [...pickBalancedWeighted(CATALOG_POOL, 6 - extChars.length, catalogMinN >= FRONTIER_TARGET_N ? 0 : 3).map((g) => ({ ...g, isCrossRegion: false })), ...extChars];
  return shuffleArray([...ownChars, ...pickNeighborChars(ALL_REGION_GROUPS, null, 4, 2)], rng);
}
