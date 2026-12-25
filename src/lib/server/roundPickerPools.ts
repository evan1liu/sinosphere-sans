import { CATALOG, EXTENDED_CJK_BLOCKS, lookupGlyphById } from './catalog';
import {
  HISTORICAL_SCRIPT_ORDER,
  getHistoricalCodepointAt,
  getHistoricalScriptIndex,
  type HistoricalScriptId,
} from '$lib/domain/catalogRanges';
import { canRenderGlyph } from '$lib/domain/tofuGuard';
import type { AtlasEntry, GlyphMeta } from '$lib/types';

export interface IndexedPool { glyphs: GlyphMeta[]; idxs: Int32Array; }
export interface SlotPlanInput { ownMinN: number; ownMeanN: number; ownSatShare: number; bestNeighborMinN: number; minOtherOwnMeanN: number; extAvailable: boolean; }
export interface SlotPlan { ownBmpSlots: number; neighborSlots: number; extSlots: number; bmpOwnFrontier: number; neighborFrontier: number; neighborLead: number; }

export const ALL_REGION_GROUPS = ['cn', 'jp', 'kr', 'tw', 'hk'] as const;
export const CATALOG_IDS: ReadonlyArray<string> = CATALOG.map((g) => g.id);
export const GLYPH_IDX_BY_ID = new Map<string, number>(CATALOG.map((g, i) => [g.id, i]));
export const indexPool = (glyphs: GlyphMeta[]): IndexedPool => ({ glyphs, idxs: Int32Array.from(glyphs, (g) => GLYPH_IDX_BY_ID.get(g.id) ?? -1) });
export const CATALOG_POOL = indexPool(CATALOG);
export const POOL_BY_GROUP: Record<string, GlyphMeta[]> = Object.fromEntries(ALL_REGION_GROUPS.map((grp) => [grp, CATALOG.filter((g) => g.groups.includes(grp))]));
const KR_HANGUL_SYLLABLES = CATALOG.filter((g) => g.scriptType === 'hangul_syllable');
const KR_HANGUL_JAMO = CATALOG.filter((g) => g.scriptType === 'hangul_jamo');
const KR_HANGUL_ALL = [...KR_HANGUL_SYLLABLES.filter((g) => g.tier !== 2), ...KR_HANGUL_JAMO, ...KR_HANGUL_SYLLABLES.filter((g) => g.tier === 2)];
export const OWN_POOL_BY_GROUP: Record<string, IndexedPool> = Object.fromEntries(
  ALL_REGION_GROUPS.map((grp) => [grp, indexPool(grp === 'kr' ? KR_HANGUL_ALL : POOL_BY_GROUP[grp] || CATALOG)])
);

const BONUS_POOL_CACHE = new Map<string, IndexedPool>();
export const RANK_OFFSET = 450;
export const RANK_EXP = -2.0;
export const COUNT_EXP = -1.35;
export const SATURATION_N = 20;
export const HARD_SATURATION_N = 40;
export const SATURATION_SOFT_CAP = 50;
export const SATURATION_HARD_CAP = 100;
export const MAX_SATURATED_PER_ROUND = 1;
export const MAX_HIGH_SAT_PER_ROUND = 1;
export const FRONTIER_TARGET_N = 20;
export const CORE_CONSENSUS_FLOOR_N = 10;
export const EXT_FRONTIER_MIN_N = 1;
export const ROUND_SIZE = 10;
export const MIN_OWN_BMP_SLOTS = 2;
export const MAX_EXT_SLOTS = 4;

export const FREQ_WEIGHTS = Float64Array.from({ length: CATALOG.length }, (_, rank) => Math.pow(rank + RANK_OFFSET, RANK_EXP));
const calcCountWeight = (n: number): number => {
  const base = Math.pow(1 + n, COUNT_EXP);
  if (n < SATURATION_N) return base;
  const over = n - SATURATION_N;
  return (base * 0.12 * Math.exp(-0.30 * over)) / (1 + Math.pow(over / 4, 2));
};
const COUNT_WEIGHTS = Float64Array.from({ length: 256 }, (_, n) => calcCountWeight(n));
export const countWeight = (n: number): number => (n < COUNT_WEIGHTS.length ? COUNT_WEIGHTS[n] : calcCountWeight(n));
export const everydayCountWeight = (n: number): number => {
  const w = countWeight(n);
  return w > 1e-250 ? w : 1e-250 / (1 + Math.max(0, n));
};

/**
 * Country-agnostic dynamic slot allocator (`[R268]`, `[R378]`, `[R382]`).
 * Driven solely by live pool counts (zero region-code branching): shifts surplus slots smoothly
 * out of any ahead/saturated own pool (5 -> 4 -> 3 -> 2, always >= 2) into lagging neighbors & Ext B-I (2 -> 3 -> 4).
 */
export function computeSlotPlan(input: SlotPlanInput): SlotPlan {
  const { ownMinN, ownMeanN, ownSatShare, bestNeighborMinN, minOtherOwnMeanN, extAvailable } = input;
  const hasNeighborLag = Number.isFinite(bestNeighborMinN) && bestNeighborMinN < FRONTIER_TARGET_N;
  const neighborLead = hasNeighborLag ? Math.max(0, ownMinN - bestNeighborMinN) : 0;
  if (ownMinN < EXT_FRONTIER_MIN_N) {
    return { ownBmpSlots: 6, neighborSlots: 4, extSlots: 0, bmpOwnFrontier: ownMinN < FRONTIER_TARGET_N ? 3 : 0, neighborFrontier: hasNeighborLag ? 2 : 0, neighborLead };
  }
  const baseOwn = extAvailable ? 5 : 6, baseNeighbor = extAvailable ? 3 : 4, baseExt = extAvailable ? 2 : 0;
  const maxSurplusShift = baseOwn - MIN_OWN_BMP_SLOTS, maxExtExtra = extAvailable ? MAX_EXT_SLOTS - baseExt : 0;
  const extPressure = extAvailable ? Math.min(maxExtExtra, Math.max(0, (ownMinN - 1.5) / 3.0) + Math.max(0, ownSatShare) * 0.6) : 0;
  const meanLead = hasNeighborLag && Number.isFinite(minOtherOwnMeanN) ? Math.max(0, (ownMeanN - minOtherOwnMeanN) / 5.0) : 0;
  const neighborPressure = hasNeighborLag ? Math.min(maxSurplusShift, neighborLead * 0.42 + meanLead * 0.35) : 0;
  const totalPressure = extPressure + neighborPressure;
  const surplusSlots = Math.min(maxSurplusShift, Math.round(totalPressure));
  let extExtra = 0, neighborExtra = 0;
  if (surplusSlots > 0 && totalPressure > 0) {
    extExtra = Math.min(maxExtExtra, Math.round((surplusSlots * extPressure) / totalPressure));
    neighborExtra = surplusSlots - extExtra;
    if (neighborPressure <= 0 && neighborExtra > 0) { extExtra = Math.min(maxExtExtra, extExtra + neighborExtra); neighborExtra = 0; }
  }
  const extSlots = baseExt + extExtra, neighborSlots = baseNeighbor + neighborExtra, ownBmpSlots = ROUND_SIZE - extSlots - neighborSlots;
  const bmpOwnFrontier = ownMinN >= FRONTIER_TARGET_N || (neighborLead >= 2 && ownMinN >= 5)
    ? 0 : Math.min(ownBmpSlots, ownMinN <= 2 && extSlots <= 2 ? 2 : 1);
  const neighborFrontier = !hasNeighborLag ? 0
    : neighborLead >= 2 ? Math.min(neighborSlots, extSlots >= MAX_EXT_SLOTS ? 1 : 2)
    : (bestNeighborMinN < CORE_CONSENSUS_FLOOR_N || bmpOwnFrontier === 0) ? Math.min(neighborSlots, 1) : 0;
  return { ownBmpSlots, neighborSlots, extSlots, bmpOwnFrontier, neighborFrontier, neighborLead };
}

const EXT_BLOCK_ORDER = ['Ext B', 'Ext C', 'Ext D', 'Ext E', 'Ext F', 'Ext G', 'Ext H', 'Ext I', 'Ext J'] as const;
export const EXT_PROGRESSION_BLOCKS: ReadonlyArray<{ name: string; start: number; end: number }> =
  EXT_BLOCK_ORDER.map((name) => EXTENDED_CJK_BLOCKS.find((b) => b.name === name)).filter((b): b is { name: string; start: number; end: number } => Boolean(b));

export const EXT_CJK_LAZY_COUNT: number = (() => {
  let materialized = 0;
  for (let i = 0; i < CATALOG.length; i++) {
    const cp = CATALOG[i].char.codePointAt(0) ?? 0;
    if (cp >= 0x20000 && EXT_PROGRESSION_BLOCKS.some((b) => cp >= b.start && cp <= b.end)) materialized++;
  }
  return EXT_PROGRESSION_BLOCKS.reduce((s, b) => s + (b.end - b.start + 1), 0) - materialized;
})();

const readAtlasCount = (atlas: Record<string, number | AtlasEntry | undefined> | null | undefined, id: string): number => {
  if (!atlas) return 0;
  const raw = atlas[id];
  return raw ? (typeof raw === 'number' ? raw : raw.n || 0) : 0;
};

export function sampleHistoricalScriptGlyph(
  scriptId: HistoricalScriptId | string,
  {
    rng = Math.random,
    atlas = null,
    excludeIds = null,
    maxAttempts = 80,
    maxExistingN = 1,
    renderCheck = canRenderGlyph,
  }: {
    rng?: () => number;
    atlas?: Record<string, number | AtlasEntry | undefined> | null;
    excludeIds?: Set<string> | null;
    maxAttempts?: number;
    maxExistingN?: number;
    renderCheck?: ((ch: string) => boolean) | null;
  } = {}
): GlyphMeta | null {
  const idx = getHistoricalScriptIndex(scriptId);
  const span = idx.total;
  if (span <= 0) return null;
  const probes = Math.min(Math.max(1, maxAttempts), span);
  for (let attempt = 0; attempt < probes; attempt++) {
    const cp = getHistoricalCodepointAt(idx.id, Math.floor(rng() * span));
    if (cp === null) continue;
    const id = 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
    if (excludeIds?.has(id) || readAtlasCount(atlas, id) >= maxExistingN) continue;
    const meta = lookupGlyphById(id);
    if (meta && (!renderCheck || renderCheck(meta.char))) return meta;
  }
  const startOffset = Math.floor(rng() * span);
  const scanLimit = Math.min(span, 2048);
  let renderRejects = 0;
  for (let step = 0; step < scanLimit; step++) {
    const cp = getHistoricalCodepointAt(idx.id, (startOffset + step) % span);
    if (cp === null) continue;
    const id = 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
    if (excludeIds?.has(id) || readAtlasCount(atlas, id) >= maxExistingN) continue;
    const meta = lookupGlyphById(id);
    if (!meta) continue;
    if (renderCheck && !renderCheck(meta.char)) {
      if (++renderRejects >= 64) break;
      continue;
    }
    return meta;
  }
  return null;
}

export function findMinHistoricalN(
  scriptId: HistoricalScriptId | string,
  atlas: Record<string, number | AtlasEntry | undefined> | null | undefined,
  excludeIds?: Set<string> | null
): number {
  if (!atlas) return 0;
  const idx = getHistoricalScriptIndex(scriptId);
  let minN = Infinity;
  for (let ri = 0; ri < idx.subranges.length; ri++) {
    const [start, end] = idx.subranges[ri];
    for (let cp = start; cp <= end; cp++) {
      const id = 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
      if (excludeIds?.has(id)) continue;
      const n = readAtlasCount(atlas, id);
      if (n < minN) {
        minN = n;
        if (minN === 0) return 0;
      }
    }
  }
  return minN;
}

export { HISTORICAL_SCRIPT_ORDER };

export function sampleExtendedCjkGlyph({
  rng = Math.random, atlas = null, excludeIds = null, maxAttempts = 64, maxExistingN = 1, renderCheck = canRenderGlyph,
}: {
  rng?: () => number; atlas?: Record<string, number | AtlasEntry | undefined> | null; excludeIds?: Set<string> | null;
  maxAttempts?: number; maxExistingN?: number; renderCheck?: ((ch: string) => boolean) | null;
} = {}): GlyphMeta | null {
  for (let bi = 0; bi < EXT_PROGRESSION_BLOCKS.length; bi++) {
    const b = EXT_PROGRESSION_BLOCKS[bi], span = b.end - b.start + 1;
    const probes = Math.min(Math.max(1, maxAttempts), span), skipWrapThreshold = Math.min(16, probes);
    let eligibleBeforeRender = 0;
    for (let attempt = 0; attempt < probes; attempt++) {
      const cp = b.start + Math.floor(rng() * span), id = 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
      if (GLYPH_IDX_BY_ID.has(id) || excludeIds?.has(id) || readAtlasCount(atlas, id) >= maxExistingN) continue;
      eligibleBeforeRender++;
      const meta = lookupGlyphById(id);
      if (meta && (!renderCheck || renderCheck(meta.char))) return meta;
    }
    if (eligibleBeforeRender >= skipWrapThreshold) continue;
    const startOffset = Math.floor(rng() * span);
    let wrapRenderRejects = 0;
    for (let step = 0; step < span; step++) {
      const cp = b.start + ((startOffset + step) % span), id = 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
      if (GLYPH_IDX_BY_ID.has(id) || excludeIds?.has(id) || readAtlasCount(atlas, id) >= maxExistingN) continue;
      if (renderCheck && !renderCheck(String.fromCodePoint(cp))) { if (++wrapRenderRejects >= 32) break; continue; }
      const meta = lookupGlyphById(id);
      if (meta) return meta;
    }
  }
  return null;
}

export function findMinExtN(atlas: Record<string, number | AtlasEntry | undefined> | null | undefined, excludeIds?: Set<string> | null): number {
  if (!atlas) return 0;
  let minN = Infinity;
  for (let bi = 0; bi < EXT_PROGRESSION_BLOCKS.length; bi++) {
    const b = EXT_PROGRESSION_BLOCKS[bi];
    for (let cp = b.start; cp <= b.end; cp++) {
      const id = 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
      if (GLYPH_IDX_BY_ID.has(id) || excludeIds?.has(id)) continue;
      const n = readAtlasCount(atlas, id);
      if (n < minN) { minN = n; if (minN === 0) return 0; }
    }
  }
  return minN;
}

export function getBonusPool(otherGrp: string, excludeOwnGroup: string | null): IndexedPool {
  const key = `${otherGrp}:${excludeOwnGroup || ''}`;
  const cached = BONUS_POOL_CACHE.get(key);
  if (cached) return cached;
  const regionPool = POOL_BY_GROUP[otherGrp] || [];
  const strictExclusive = otherGrp === 'kr' ? KR_HANGUL_ALL : regionPool.filter((g) => g.groups.length === 1 && g.groups[0] === otherGrp);
  const anyNotInOwn = excludeOwnGroup ? regionPool.filter((g) => !g.groups.includes(excludeOwnGroup)) : [];
  const tradDistinct = otherGrp === 'tw' || otherGrp === 'hk' ? regionPool.filter((g) => !g.groups.includes('cn')) : [];
  let pool: GlyphMeta[];
  if (otherGrp === 'cn' || otherGrp === 'jp' || otherGrp === 'kr') pool = strictExclusive.length > 0 ? strictExclusive : anyNotInOwn.length > 0 ? anyNotInOwn : regionPool;
  else if (otherGrp === 'tw' && excludeOwnGroup === 'hk') pool = strictExclusive.length > 0 ? strictExclusive : anyNotInOwn.length > 0 ? anyNotInOwn : regionPool;
  else pool = anyNotInOwn.length > 0 ? anyNotInOwn : tradDistinct.length > 0 ? tradDistinct : regionPool;
  const indexed = indexPool(pool);
  BONUS_POOL_CACHE.set(key, indexed);
  return indexed;
}

export function shuffleArray<T>(arr: ReadonlyArray<T>, rng: () => number = Math.random): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}
