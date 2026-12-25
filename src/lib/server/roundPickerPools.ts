import { CATALOG, EXTENDED_CJK_BLOCKS, lookupGlyphById } from './catalog';
import { canRenderGlyph } from '$lib/domain/tofuGuard';
import type { AtlasEntry, GlyphMeta } from '$lib/types';

export interface IndexedPool { glyphs: GlyphMeta[]; idxs: Int32Array; }

export const ALL_REGION_GROUPS = ['cn', 'jp', 'kr', 'tw', 'hk'] as const;
export const GLYPH_IDX_BY_ID = new Map<string, number>(CATALOG.map((g, i) => [g.id, i]));
export const indexPool = (glyphs: GlyphMeta[]): IndexedPool => ({
  glyphs,
  idxs: Int32Array.from(glyphs, (g) => GLYPH_IDX_BY_ID.get(g.id) ?? -1),
});
export const CATALOG_POOL = indexPool(CATALOG);
export const POOL_BY_GROUP: Record<string, GlyphMeta[]> = Object.fromEntries(
  ALL_REGION_GROUPS.map((grp) => [grp, CATALOG.filter((g) => g.groups.includes(grp))])
);
const KR_HANGUL_SYLLABLES = CATALOG.filter((g) => g.scriptType === 'hangul_syllable');
const KR_HANGUL_JAMO = CATALOG.filter((g) => g.scriptType === 'hangul_jamo');
const KR_HANGUL_ALL = [
  ...KR_HANGUL_SYLLABLES.filter((g) => g.tier !== 2),
  ...KR_HANGUL_JAMO,
  ...KR_HANGUL_SYLLABLES.filter((g) => g.tier === 2),
];
export const OWN_POOL_BY_GROUP: Record<string, IndexedPool> = Object.fromEntries(
  ALL_REGION_GROUPS.map((grp) => [grp, indexPool(grp === 'kr' ? KR_HANGUL_ALL : POOL_BY_GROUP[grp] || CATALOG)])
);

const BONUS_POOL_CACHE = new Map<string, IndexedPool>();
export const RANK_OFFSET = 450;
export const RANK_EXP = -2.0;
export const COUNT_EXP = -1.35;
export const SATURATION_N = 20;
export const SATURATION_TAPER_EXP = 3.0;
export const MAX_SATURATED_PER_ROUND = 2;
export const FRONTIER_TARGET_N = 20;
export const EXT_FRONTIER_MIN_N = 2;
export const SURPLUS_HANDOFF_MIN_N = 5;
export const SURPLUS_HANDOFF_LEAD = 1;

export const FREQ_WEIGHTS = Float64Array.from({ length: CATALOG.length }, (_, rank) => Math.pow(rank + RANK_OFFSET, RANK_EXP));
const calcCountWeight = (n: number): number => {
  const base = Math.pow(1 + n, COUNT_EXP);
  return n >= SATURATION_N ? base * Math.pow((SATURATION_N + 1) / (1 + n), SATURATION_TAPER_EXP) : base;
};
const COUNT_WEIGHTS = Float64Array.from({ length: 256 }, (_, n) => calcCountWeight(n));
export const countWeight = (n: number): number => (n < COUNT_WEIGHTS.length ? COUNT_WEIGHTS[n] : calcCountWeight(n));

const EXT_BLOCK_TOTAL_SPAN = EXTENDED_CJK_BLOCKS.reduce((sum, b) => sum + (b.end - b.start + 1), 0);

export function sampleExtendedCjkGlyph({
  rng = Math.random,
  atlas = null,
  excludeIds = null,
  maxAttempts = 12,
  maxExistingN = 1,
  renderCheck = canRenderGlyph,
}: {
  rng?: () => number;
  atlas?: Record<string, number | AtlasEntry | undefined> | null;
  excludeIds?: Set<string> | null;
  maxAttempts?: number;
  maxExistingN?: number;
  renderCheck?: ((ch: string) => boolean) | null;
} = {}): GlyphMeta | null {
  if (EXT_BLOCK_TOTAL_SPAN <= 0) return null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let offset = Math.floor(rng() * EXT_BLOCK_TOTAL_SPAN);
    let cp = -1;
    for (let i = 0; i < EXTENDED_CJK_BLOCKS.length; i++) {
      const b = EXTENDED_CJK_BLOCKS[i];
      const span = b.end - b.start + 1;
      if (offset < span) { cp = b.start + offset; break; }
      offset -= span;
    }
    if (cp < 0) continue;
    const id = 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
    if (GLYPH_IDX_BY_ID.has(id) || excludeIds?.has(id)) continue;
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
