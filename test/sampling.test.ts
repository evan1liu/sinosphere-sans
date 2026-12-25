import { describe, expect, it } from 'vitest';
import { performance } from 'node:perf_hooks';
import fs from 'node:fs';
import { CATALOG } from '$lib/server/catalog';
import {
  MAX_HIGH_SAT_PER_ROUND,
  SATURATION_HARD_CAP,
  SATURATION_SOFT_CAP,
  computeSlotPlan,
  everydayCountWeight,
  pickCrossRegionRound,
  pickHistoricalRound,
  sampleExtendedCjkGlyph,
} from '$lib/server/roundPickerEngine';
import { HISTORICAL_SCRIPT_IDS, matchesHistoricalScript } from '$lib/domain/catalogRanges';
import {
  ALL_REGION_GROUPS,
  HARD_SATURATION_N,
  MAX_SATURATED_PER_ROUND,
  OWN_POOL_BY_GROUP,
  SATURATION_N,
  getBonusPool,
} from '$lib/server/roundPickerPools';
import {
  BOOTSTRAP_R2_KEY,
  computeBootstrapViaR2,
  isoCache,
  resetWorkerCachesForTest,
  setIsoCacheEntry,
} from '$lib/server/api/routerCache';
import type { D1Database, R2Bucket, R2ObjectBody } from '$lib/server/api/d1Types';
import {
  canRenderGlyph,
  ensureExtFontLoaded,
  ensureExtGlyphRenderable,
  extFontSliceSlug,
  resetTofuGuardForTest,
} from '$lib/domain/tofuGuard';

function makeSeededRng(initial = 20261224): () => number {
  let seed = initial >>> 0;
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
}

function buildSymmetricRegionAtlas(
  targetOrigin: (typeof ALL_REGION_GROUPS)[number],
  ownMinN: number,
  neighborMinN: number,
  everydayN = 15
): Record<string, number> {
  const ownBase = Math.max(everydayN, ownMinN);
  const nbBase = Math.max(everydayN, neighborMinN);
  const atlas: Record<string, number> = Object.fromEntries(CATALOG.map((g) => [g.id, nbBase]));
  const ownPool = OWN_POOL_BY_GROUP[targetOrigin].glyphs;
  const ownIds = new Set(ownPool.map((g) => g.id));
  for (const g of ownPool) atlas[g.id] = ownBase;
  for (const g of ownPool.slice(-Math.min(80, ownPool.length))) atlas[g.id] = ownMinN;
  for (const other of ALL_REGION_GROUPS) {
    if (other === targetOrigin) continue;
    const bonus = getBonusPool(other, targetOrigin).glyphs;
    for (const g of bonus.slice(-Math.min(40, bonus.length))) {
      if (!ownIds.has(g.id)) atlas[g.id] = neighborMinN;
    }
  }
  return atlas;
}

describe('roundPickerEngine sampling (country-agnostic dynamic redistribution, saturation caps, Tier-3 tofuGuard)', () => {
  it('runs <20ms, follows real-world frequency + smooth diminishing returns, and transitions to Tier 2', () => {
    const rng = makeSeededRng(424242);
    for (const origin of ['cn', 'jp', 'kr', 'tw', 'hk', 'other']) pickCrossRegionRound(origin, { rng });

    const fullAtlas: Record<string, number> = Object.fromEntries(CATALOG.map((g, i) => [g.id, 4 + (i % 15)]));
    for (const origin of ['cn', 'jp', 'kr', 'tw', 'hk', 'other']) {
      const t0 = performance.now();
      const round = pickCrossRegionRound(origin, { atlas: fullAtlas, rng, canRenderGlyph: () => true });
      expect(round.length).toBe(10);
      expect(new Set(round.map((g) => g.id)).size).toBe(10);
      expect(performance.now() - t0).toBeLessThan(20);
    }

    const cnPool = CATALOG.filter((g) => g.groups.includes('cn'));
    const cnRank = new Map(cnPool.map((g, i) => [g.id, i]));
    let top200 = 0, bottom200 = 0, tail1500 = 0, t1Hits = 0, t2Hits = 0;
    for (let i = 0; i < 200; i++) {
      const ownPicks = pickCrossRegionRound('cn', { rng }).filter((g) => !g.isCrossRegion);
      expect(ownPicks.length).toBe(6);
      for (const g of ownPicks) {
        const r = cnRank.get(g.id) ?? 99999;
        if (r < 200) top200++;
        if (r >= cnPool.length - 200) bottom200++;
        if (r >= 1500) tail1500++;
        if (g.tier === 1) t1Hits++; else t2Hits++;
      }
    }
    expect(top200).toBeGreaterThan(bottom200 * 5);
    expect(t1Hits / (t1Hits + t2Hits)).toBeGreaterThanOrEqual(0.9);
    expect(tail1500).toBeGreaterThanOrEqual(200);

    const krSatAtlas: Record<string, number | { n: number }> = {};
    let idx = 0;
    for (const g of CATALOG) {
      if (g.scriptType === 'hangul_syllable' && g.tier === 1) krSatAtlas[g.id] = idx++ % 2 === 0 ? { n: 60 } : 60;
    }
    let krSatT2 = 0, krSatSyll = 0;
    for (let i = 0; i < 60; i++) {
      for (const g of pickCrossRegionRound('kr', { atlas: krSatAtlas, rng }).filter((x) => !x.isCrossRegion)) {
        if (g.scriptType === 'hangul_syllable') { krSatSyll++; if (g.tier === 2) krSatT2++; }
      }
    }
    expect(krSatT2 / krSatSyll).toBeGreaterThanOrEqual(0.75);
  });

  it('shuffles 6 own + 4 neighbor across all 10 positions at launch and stops forcing Jamo when saturated', () => {
    const rng = makeSeededRng(20260604);
    const allOrigins = ['cn', 'jp', 'kr', 'tw', 'hk'];
    for (const origin of allOrigins) {
      const crossIndices = new Set<number>(), ownIndices = new Set<number>(), seenCrossGroups = new Set<string>();
      for (let i = 0; i < 60; i++) {
        const round = pickCrossRegionRound(origin, { rng });
        expect(round.filter((g) => !g.isCrossRegion).length).toBe(6);
        expect(round.filter((g) => g.isCrossRegion).length).toBe(4);
        round.forEach((g, idx) => {
          if (g.isCrossRegion) {
            crossIndices.add(idx);
            expect(g.crossGroup).not.toBe(origin);
            expect(g.groups.includes(origin)).toBe(false);
            if (g.crossGroup) seenCrossGroups.add(g.crossGroup);
          } else ownIndices.add(idx);
        });
      }
      expect([0, 1, 2, 3, 4, 5].every((idx) => crossIndices.has(idx))).toBe(true);
      expect([6, 7, 8, 9].every((idx) => ownIndices.has(idx))).toBe(true);
      for (const other of allOrigins.filter((r) => r !== origin)) expect(seenCrossGroups.has(other)).toBe(true);
    }

    const krAtlas: Record<string, number> = {};
    for (const g of CATALOG) {
      if (g.scriptType === 'hangul_jamo') krAtlas[g.id] = 250;
      else if (g.scriptType === 'hangul_syllable') krAtlas[g.id] = 2;
    }
    let jamoHits = 0;
    for (let i = 0; i < 100; i++) {
      for (const g of pickCrossRegionRound('kr', { atlas: krAtlas, rng }).filter((x) => !x.isCrossRegion)) {
        if (g.scriptType === 'hangul_jamo') jamoHits++;
      }
    }
    expect(jamoHits).toBe(0);
  });

  it('enforces sharp post-saturation decay, <=1 at n>=20, 0 at n>=40 (when <40 exist), and <=1 at n>=50 / 0 at n>=100', () => {
    const rng = makeSeededRng(777777);

    // 1. Monotonic steep post-saturation decay
    expect(everydayCountWeight(SATURATION_N)).toBeLessThan(everydayCountWeight(SATURATION_N - 1) * 0.2);
    expect(everydayCountWeight(HARD_SATURATION_N)).toBeLessThan(everydayCountWeight(30) * 0.05);
    expect(everydayCountWeight(SATURATION_SOFT_CAP)).toBeLessThan(everydayCountWeight(HARD_SATURATION_N) * 0.05);
    expect(everydayCountWeight(SATURATION_HARD_CAP)).toBeLessThan(1e-12);
    expect(everydayCountWeight(556)).toBeLessThan(everydayCountWeight(100));
    expect(everydayCountWeight(5000)).toBeGreaterThan(0);

    // 2. Hard saturation caps: <= 1 glyph at n >= 20 and 0 glyphs at n >= 40 whenever <20 / <40 candidates exist
    const capAtlas: Record<string, number> = Object.fromEntries(CATALOG.map((g, i) => [g.id, i % 2 === 0 ? 28 : 65]));
    for (const grp of ['cn', 'jp', 'tw', 'hk']) {
      const pool = CATALOG.filter((g) => g.groups.includes(grp));
      for (const g of pool.slice(-40)) capAtlas[g.id] = 15;
      const excl = pool.filter((g) => g.groups.length === 1 && g.groups[0] === grp);
      for (const g of excl.slice(-Math.min(20, excl.length))) capAtlas[g.id] = 15;
    }
    for (const g of CATALOG.filter((g) => g.scriptType === 'hangul_syllable').slice(-40)) capAtlas[g.id] = 15;

    for (const origin of ['cn', 'jp', 'kr', 'tw', 'hk', 'other']) {
      for (let i = 0; i < 30; i++) {
        const round = pickCrossRegionRound(origin, { atlas: capAtlas, rng, canRenderGlyph: () => true });
        expect(round.length).toBe(10);
        expect(new Set(round.map((g) => g.id)).size).toBe(10);
        expect(round.filter((g) => g.tier !== 3 && (capAtlas[g.id] || 0) >= SATURATION_N).length).toBeLessThanOrEqual(MAX_SATURATED_PER_ROUND);
        expect(round.filter((g) => g.tier !== 3 && (capAtlas[g.id] || 0) >= HARD_SATURATION_N).length).toBe(0);
      }
    }

    // 3. Extreme high-count suppression (top chars at n=295..556 + n=55..90) under both n=12 and n=30 everyday base
    const buildHighCountAtlas = (baseEverydayN: number): Record<string, number> => {
      const a: Record<string, number> = Object.fromEntries(CATALOG.map((g) => [g.id, baseEverydayN]));
      for (const grp of ALL_REGION_GROUPS) {
        const own = OWN_POOL_BY_GROUP[grp].glyphs;
        for (let i = 0; i < Math.min(50, own.length); i++) a[own[i].id] = 556 - i * 5;
        for (let i = 50; i < Math.min(150, own.length); i++) a[own[i].id] = 55 + (i % 35);
      }
      const jamo = CATALOG.filter((g) => g.scriptType === 'hangul_jamo');
      for (let i = 0; i < jamo.length; i++) a[jamo[i].id] = 556 - i * 5;
      return a;
    };

    for (const baseEverydayN of [12, 30]) {
      const satAtlas = buildHighCountAtlas(baseEverydayN);
      let over40Hits = 0, over100Hits = 0, under40Hits = 0;
      for (const origin of ['cn', 'jp', 'kr', 'tw', 'hk', 'other']) {
        for (let i = 0; i < 30; i++) {
          const round = pickCrossRegionRound(origin, { atlas: satAtlas, rng, canRenderGlyph: () => true });
          expect(round.length).toBe(10);
          expect(new Set(round.map((g) => g.id)).size).toBe(10);
          const ge40 = round.filter((g) => g.tier !== 3 && (satAtlas[g.id] || 0) >= HARD_SATURATION_N);
          const ge50 = round.filter((g) => g.tier !== 3 && (satAtlas[g.id] || 0) >= SATURATION_SOFT_CAP);
          const ge100 = round.filter((g) => g.tier !== 3 && (satAtlas[g.id] || 0) >= SATURATION_HARD_CAP);
          expect(ge50.length).toBeLessThanOrEqual(MAX_HIGH_SAT_PER_ROUND);
          over40Hits += ge40.length;
          over100Hits += ge100.length;
          under40Hits += round.filter((g) => g.tier !== 3 && (satAtlas[g.id] || 0) === baseEverydayN).length;
        }
      }
      expect(over40Hits).toBe(0);
      expect(over100Hits).toBe(0);
      expect(under40Hits).toBeGreaterThan(800);
    }
  });

  it('redistributes surplus dynamically and symmetrically across ALL regions (zero country hardcoding) + flipped-world proof', () => {
    const rng = makeSeededRng(20261225);

    // 1. Static audit: roundPickerEngine.ts must have ZERO country-specific hardcoding or KR Ext cap
    const engineSrc = fs.readFileSync(new URL('../src/lib/server/roundPickerEngine.ts', import.meta.url), 'utf8');
    expect(/\buserGroup\s*===\s*['"](kr|jp|cn|tw|hk)['"]/.test(engineSrc)).toBe(false);
    expect(/isHangulPrimary/.test(engineSrc)).toBe(false);

    // 2. Smooth monotonic computeSlotPlan lifecycle (ownBmp: 6 -> 5 -> 4 -> 3 -> 2, ext: 0 -> 2 -> 3 -> 4, frontier: 4..5/10)
    const stages = [
      computeSlotPlan({ ownMinN: 0, ownMeanN: 0, ownSatShare: 0, bestNeighborMinN: 0, minOtherOwnMeanN: 0, extAvailable: false }),
      computeSlotPlan({ ownMinN: 1, ownMeanN: 2, ownSatShare: 0, bestNeighborMinN: 1, minOtherOwnMeanN: 2, extAvailable: true }),
      computeSlotPlan({ ownMinN: 4, ownMeanN: 9, ownSatShare: 0.1, bestNeighborMinN: 4, minOtherOwnMeanN: 9, extAvailable: true }),
      computeSlotPlan({ ownMinN: 5, ownMeanN: 11, ownSatShare: 0.12, bestNeighborMinN: 3, minOtherOwnMeanN: 8, extAvailable: true }),
      computeSlotPlan({ ownMinN: 6, ownMeanN: 12, ownSatShare: 0.14, bestNeighborMinN: 2, minOtherOwnMeanN: 7, extAvailable: true }),
      computeSlotPlan({ ownMinN: 7, ownMeanN: 13.7, ownSatShare: 0.14, bestNeighborMinN: 4, minOtherOwnMeanN: 8.4, extAvailable: true }),
      computeSlotPlan({ ownMinN: 10, ownMeanN: 16, ownSatShare: 0.35, bestNeighborMinN: 10, minOtherOwnMeanN: 16, extAvailable: true }),
      computeSlotPlan({ ownMinN: 20, ownMeanN: 22, ownSatShare: 1.0, bestNeighborMinN: 20, minOtherOwnMeanN: 22, extAvailable: true }),
    ];
    expect(stages.map((s) => [s.ownBmpSlots, s.neighborSlots, s.extSlots])).toEqual([
      [6, 4, 0],
      [5, 3, 2],
      [4, 3, 3],
      [3, 4, 3],
      [2, 5, 3],
      [2, 4, 4],
      [3, 3, 4],
      [3, 3, 4],
    ]);
    for (const s of stages) {
      expect(s.ownBmpSlots + s.neighborSlots + s.extSlots).toBe(10);
      expect(s.ownBmpSlots).toBeGreaterThanOrEqual(2);
      const totF = s.bmpOwnFrontier + s.neighborFrontier + s.extSlots;
      expect(totF).toBeGreaterThanOrEqual(4);
      expect(totF).toBeLessThanOrEqual(5);
    }

    // 3. Exact 5-region symmetry: EVERY region produces identical slot budgets under identical pool counts
    for (const origin of ALL_REGION_GROUPS) {
      const earlyRound = pickCrossRegionRound(origin, { atlas: buildSymmetricRegionAtlas(origin, 1, 1, 12), rng, canRenderGlyph: () => true });
      expect(earlyRound.filter((g) => !g.isCrossRegion && g.tier !== 3).length).toBe(5);
      expect(earlyRound.filter((g) => g.isCrossRegion).length).toBe(3);
      expect(earlyRound.filter((g) => g.tier === 3).length).toBe(2);

      const midRound = pickCrossRegionRound(origin, { atlas: buildSymmetricRegionAtlas(origin, 4, 4, 15), rng, canRenderGlyph: () => true });
      expect(midRound.filter((g) => !g.isCrossRegion && g.tier !== 3).length).toBe(4);
      expect(midRound.filter((g) => g.isCrossRegion).length).toBe(3);
      expect(midRound.filter((g) => g.tier === 3).length).toBe(3);

      const modLeadRound = pickCrossRegionRound(origin, { atlas: buildSymmetricRegionAtlas(origin, 5, 3, 15), rng, canRenderGlyph: () => true });
      expect(modLeadRound.filter((g) => !g.isCrossRegion && g.tier !== 3).length).toBe(3);
      expect(modLeadRound.filter((g) => g.isCrossRegion).length).toBe(4);
      expect(modLeadRound.filter((g) => g.tier === 3).length).toBe(3);

      const strongLeadRound = pickCrossRegionRound(origin, { atlas: buildSymmetricRegionAtlas(origin, 6, 2, 15), rng, canRenderGlyph: () => true });
      expect(strongLeadRound.filter((g) => !g.isCrossRegion && g.tier !== 3).length).toBe(2);
      expect(strongLeadRound.filter((g) => g.isCrossRegion).length).toBe(5);
      expect(strongLeadRound.filter((g) => g.tier === 3).length).toBe(3);

      const aheadRound = pickCrossRegionRound(origin, { atlas: buildSymmetricRegionAtlas(origin, 7, 4, 15), rng, canRenderGlyph: () => true });
      expect(aheadRound.filter((g) => !g.isCrossRegion && g.tier !== 3).length).toBe(2);
      expect(aheadRound.filter((g) => g.isCrossRegion).length).toBe(4);
      expect(aheadRound.filter((g) => g.tier === 3).length).toBe(4);

      const consRound = pickCrossRegionRound(origin, { atlas: buildSymmetricRegionAtlas(origin, 12, 12, 18), rng, canRenderGlyph: () => true });
      expect(consRound.filter((g) => !g.isCrossRegion && g.tier !== 3).length).toBe(3);
      expect(consRound.filter((g) => g.isCrossRegion).length).toBe(3);
      expect(consRound.filter((g) => g.tier === 3).length).toBe(4);
    }

    // 4. Flipped-world test: World A (KR ahead at minN=6, Jamo=300) vs World B (JP ahead at minN=6, Kana=300)
    const krWorld = buildSymmetricRegionAtlas('kr', 6, 2, 15);
    for (const g of CATALOG) if (g.scriptType === 'hangul_jamo') krWorld[g.id] = 300;
    const jpWorld = buildSymmetricRegionAtlas('jp', 6, 2, 15);
    for (const g of CATALOG) if (g.scriptType === 'hiragana' || g.scriptType === 'katakana') jpWorld[g.id] = 300;

    let krOwn = 0, krNb = 0, krExt = 0, krGe40 = 0;
    let jpOwn = 0, jpNb = 0, jpExt = 0, jpGe40 = 0;
    for (let i = 0; i < 40; i++) {
      for (const g of pickCrossRegionRound('kr', { atlas: krWorld, rng, canRenderGlyph: () => true })) {
        if (g.tier === 3) krExt++; else if (g.isCrossRegion) krNb++; else krOwn++;
        if (g.tier !== 3 && (krWorld[g.id] || 0) >= HARD_SATURATION_N) krGe40++;
      }
      for (const g of pickCrossRegionRound('jp', { atlas: jpWorld, rng, canRenderGlyph: () => true })) {
        if (g.tier === 3) jpExt++; else if (g.isCrossRegion) jpNb++; else jpOwn++;
        if (g.tier !== 3 && (jpWorld[g.id] || 0) >= HARD_SATURATION_N) jpGe40++;
      }
    }
    expect([krOwn, krNb, krExt]).toEqual([80, 200, 120]); // 2 own + 5 lagging neighbor + 3 Ext
    expect([jpOwn, jpNb, jpExt]).toEqual([80, 200, 120]); // IDENTICAL when JP is ahead!
    expect(krGe40).toBe(0);
    expect(jpGe40).toBe(0);
  });

  it('samples Tier-3 Ext B–I in Ext-B-first order with deterministic wrap scan and graceful tofu/offline fallback', () => {
    const rng = makeSeededRng(20261231);
    expect(canRenderGlyph('愛')).toBe(true);
    expect(canRenderGlyph('𰻞')).toBe(true);
    const extSample = sampleExtendedCjkGlyph({ rng });
    expect(extSample?.tier).toBe(3);
    const sampleCp = extSample!.char.codePointAt(0)!;
    expect(sampleCp >= 0x20000 && sampleCp <= 0x2a6df).toBe(true);
    expect(sampleExtendedCjkGlyph({ rng, renderCheck: () => false })).toBeNull();

    // Deterministic wrap scan: leave ONLY 1 undrawn char in Ext B -> must pick it before Ext C
    const extBFullExceptOne: Record<string, number> = {};
    const onlyLeftCp = 0x20123;
    for (let cp = 0x20000; cp <= 0x2a6df; cp++) {
      if (cp === onlyLeftCp) continue;
      extBFullExceptOne['U+' + cp.toString(16).toUpperCase()] = 1;
    }
    expect(sampleExtendedCjkGlyph({ rng, atlas: extBFullExceptOne, renderCheck: () => true })?.id).toBe('U+20123');

    // Once 100% of Ext B is drawn -> advances cleanly to Ext C (U+2A700..U+2B73F)
    extBFullExceptOne['U+20123'] = 1;
    const firstExtC = sampleExtendedCjkGlyph({ rng, atlas: extBFullExceptOne, renderCheck: () => true });
    const extCCp = firstExtC!.char.codePointAt(0)!;
    expect(extCCp >= 0x2a700 && extCCp <= 0x2b73f).toBe(true);

    // Offline/tofu fallback drops Tier-3 cleanly, restores 10 unique BMP glyphs, and stays <20ms
    const phase2aAtlas = buildSymmetricRegionAtlas('cn', 3, 3, 15);
    const t0 = performance.now();
    const mobileRound = pickCrossRegionRound('cn', { atlas: phase2aAtlas, rng, canRenderGlyph: () => false });
    expect(mobileRound.length).toBe(10);
    expect(new Set(mobileRound.map((g) => g.id)).size).toBe(10);
    expect(mobileRound.filter((g) => g.tier === 3).length).toBe(0);
    expect(mobileRound.filter((g) => !g.isCrossRegion).length).toBe(6);
    expect(mobileRound.filter((g) => g.isCrossRegion).length).toBe(4);
    expect(performance.now() - t0).toBeLessThan(20);
  });

  it('deduplicates FontFace loads in ensureExtFontLoaded and invalidates prior false cache in ensureExtGlyphRenderable', async () => {
    expect(extFontSliceSlug(0x4e00)).toBeNull();
    expect(extFontSliceSlug(0x20000)).toBe('20000');
    expect(extFontSliceSlug(0x200ab)).toBe('20000');
    expect(extFontSliceSlug(0x30ede)).toBe('30e00');
    expect(extFontSliceSlug(0x2f825)).toBe('2f800');
    expect(extFontSliceSlug(0x2ffff)).toBeNull();
    expect(await ensureExtFontLoaded('愛')).toBe(true);

    const origDocument = (globalThis as { document?: unknown }).document;
    const origFontFace = (globalThis as { FontFace?: unknown }).FontFace;
    let fontLoaded = false, faceConstructs = 0, addedCount = 0, loadCount = 0, lastText = '';
    class MockFontFace {
      constructor(public family: string, public source: string, public descriptors: Record<string, string>) { faceConstructs++; }
      async load() { fontLoaded = true; return this; }
    }
    const mockCtx = {
      font: '', fillStyle: '', textAlign: '', textBaseline: '',
      clearRect() {},
      fillText(text: string) { lastText = text; },
      getImageData(_x: number, _y: number, w: number, h: number) {
        const data = new Uint8ClampedArray(w * h * 4);
        const distinct = fontLoaded && lastText !== String.fromCodePoint(0x2ffff);
        data[3] = distinct ? 255 : 128;
        data[7] = distinct ? 200 : 0;
        return { data };
      },
    };
    try {
      resetTofuGuardForTest();
      (globalThis as { FontFace?: unknown }).FontFace = MockFontFace;
      (globalThis as { document?: unknown }).document = {
        createElement: () => ({ width: 0, height: 0, getContext: () => mockCtx }),
        fonts: { add: () => { addedCount++; }, load: async () => { loadCount++; return []; } },
      };
      const ch0 = String.fromCodePoint(0x20000), ch1 = String.fromCodePoint(0x20001);
      expect(canRenderGlyph(ch0)).toBe(false);
      const [ok0, ok1] = await Promise.all([ensureExtGlyphRenderable(ch0), ensureExtGlyphRenderable(ch1)]);
      expect(ok0).toBe(true);
      expect(ok1).toBe(true);
      expect(faceConstructs).toBe(1);
      expect(addedCount).toBe(1);
      expect(loadCount).toBe(1);
      expect(canRenderGlyph(ch0)).toBe(true);
    } finally {
      (globalThis as { document?: unknown }).document = origDocument;
      (globalThis as { FontFace?: unknown }).FontFace = origFontFace;
      resetTofuGuardForTest();
    }
  });

  it('protects everyday rounds from Tier-4 Historical glyphs and samples 10 unique glyphs per Historical script in <15ms', () => {
    const rng = makeSeededRng(20261226);
    const fullAtlas: Record<string, number> = Object.fromEntries(CATALOG.map((g) => [g.id, 6]));
    for (const origin of ['cn', 'jp', 'kr', 'tw', 'hk', 'other']) {
      for (let r = 0; r < 15; r++) {
        const round = pickCrossRegionRound(origin, { atlas: fullAtlas, rng, canRenderGlyph: () => true });
        expect(round.length).toBe(10);
        expect(round.every((g) => g.tier !== 4)).toBe(true);
      }
    }

    for (const scriptId of HISTORICAL_SCRIPT_IDS) {
      const t0 = performance.now();
      const round = pickHistoricalRound(scriptId, { rng });
      expect(performance.now() - t0).toBeLessThan(15);
      expect(round.length).toBe(10);
      expect(new Set(round.map((g) => g.id)).size).toBe(10);
      for (const g of round) {
        const cp = g.char.codePointAt(0)!;
        expect(matchesHistoricalScript(cp, scriptId)).toBe(true);
        expect(canRenderGlyph(g.char)).toBe(true); // zero tofu / excludes 358 known missing
        expect(cp).not.toBe(0x18cff);
      }
    }

    // Verify v2 slice slugs for new Unicode 18.0 blocks (BMP + SMP + TIP)
    expect(extFontSliceSlug(0x323b0)).toBe('32300');
    expect(extFontSliceSlug(0x17000)).toBe('17000');
    expect(extFontSliceSlug(0x18e00)).toBe('18e00');
    expect(extFontSliceSlug(0x3d000)).toBe('3d000');
    expect(extFontSliceSlug(0x1b000)).toBe('1b000');
    expect(extFontSliceSlug(0x1100)).toBe('01100');
    expect(extFontSliceSlug(0xfa11)).toBe('0fa00');
    expect(extFontSliceSlug(0x18cff)).toBeNull();
    expect(canRenderGlyph(String.fromCodePoint(0x18cd6))).toBe(false);
    expect(canRenderGlyph(String.fromCodePoint(0x3d007))).toBe(false);
  });

  it('prevents routerCache /api/bootstrap from regressing to older snapshots and caps isolate stale window (#2717)', async () => {
    resetWorkerCachesForTest();
    try {
      const newer = {
        ok: true,
        stats: { totalDrawings: 50250, totalContributors: 4200, uniqueDrawn: 3100, onlineNow: 1052, updatedAt: '2026-12-25T10:25:00.000Z' },
        counts: {},
        atlas: {},
        recentFeed: [],
      };
      const older = {
        ok: true,
        stats: { totalDrawings: 49100, totalContributors: 4100, uniqueDrawn: 3050, onlineNow: 337, updatedAt: '2026-12-25T10:15:00.000Z' },
        counts: {},
        atlas: {},
        recentFeed: [],
      };
      const fresherLowerOnline = {
        ok: true,
        stats: { totalDrawings: 50400, totalContributors: 4210, uniqueDrawn: 3110, onlineNow: 880, updatedAt: '2026-12-25T10:28:00.000Z' },
        counts: {},
        atlas: {},
        recentFeed: [],
      };

      const t0 = Date.now();
      expect(setIsoCacheEntry('/api/bootstrap', JSON.stringify(newer), 30_000, 10 * 60_000)).toBe(true);
      const entry = isoCache.get('/api/bootstrap')!;
      expect(entry.staleUntil - t0).toBeLessThanOrEqual(95_000);

      expect(setIsoCacheEntry('/api/bootstrap', JSON.stringify(older), 30_000)).toBe(false);
      expect(JSON.parse(isoCache.get('/api/bootstrap')!.body).stats.onlineNow).toBe(1052);

      const staleR2Payload = JSON.stringify({ generatedAt: Date.now() - 5_000, data: older });
      const mockBucket: R2Bucket = {
        async head() { return null; },
        async get(k) {
          if (k !== BOOTSTRAP_R2_KEY) return null;
          return {
            key: k, size: staleR2Payload.length, etag: 'e1', httpEtag: '"e1"', uploaded: new Date(),
            body: new ReadableStream(),
            async arrayBuffer() { return new TextEncoder().encode(staleR2Payload).buffer; },
            async text() { return staleR2Payload; },
            async json<T>() { return JSON.parse(staleR2Payload) as T; },
          } as R2ObjectBody;
        },
        async put() { throw new Error('unused'); },
        async createMultipartUpload() { throw new Error('unused'); },
      };
      const unusedDb = {
        prepare() { throw new Error('should not query D1'); },
        async batch() { throw new Error('should not query D1'); },
      } as unknown as D1Database;
      const boot = await computeBootstrapViaR2(unusedDb, null, mockBucket);
      expect(boot.stats.onlineNow).toBe(1052);
      expect(boot.stats.totalDrawings).toBe(50250);

      expect(setIsoCacheEntry('/api/bootstrap', JSON.stringify(fresherLowerOnline), 30_000)).toBe(true);
      expect(JSON.parse(isoCache.get('/api/bootstrap')!.body).stats.onlineNow).toBe(880);
    } finally {
      resetWorkerCachesForTest();
    }
  });
});
