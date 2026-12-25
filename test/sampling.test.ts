import { describe, expect, it } from 'vitest';
import { performance } from 'node:perf_hooks';
import { CATALOG } from '$lib/server/catalog';
import { pickCrossRegionRound, sampleExtendedCjkGlyph } from '$lib/server/roundPickerEngine';
import { canRenderGlyph } from '$lib/domain/tofuGuard';

function makeSeededRng(initial = 20261224): () => number {
  let seed = initial >>> 0;
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
}

describe('roundPickerEngine sampling (6+4, saturation cap, surplus handoff, Tier-3 tofuGuard)', () => {
  it('runs <20ms, follows real-world frequency + smooth diminishing returns, and transitions to Tier 2', () => {
    const rng = makeSeededRng(424242);
    for (const origin of ['cn', 'jp', 'kr', 'tw', 'hk', 'other']) pickCrossRegionRound(origin, { rng });

    for (const origin of ['cn', 'jp', 'kr', 'tw', 'hk', 'other']) {
      const t0 = performance.now();
      const round = pickCrossRegionRound(origin, { rng });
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

  it('shuffles 6 own + 4 neighbor across all 10 positions and stops forcing Jamo when saturated', () => {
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

  it('enforces hard saturation cap (<=2 at n>=20) and generalized 5+5 surplus handoff', () => {
    const rng = makeSeededRng(777777);
    const atlas: Record<string, number> = Object.fromEntries(CATALOG.map((g) => [g.id, 30]));
    for (const grp of ['cn', 'jp', 'tw', 'hk']) {
      const pool = CATALOG.filter((g) => g.groups.includes(grp));
      for (const g of pool.slice(-40)) atlas[g.id] = 15;
      const excl = pool.filter((g) => g.groups.length === 1 && g.groups[0] === grp);
      for (const g of excl.slice(-Math.min(20, excl.length))) atlas[g.id] = 15;
    }
    for (const g of CATALOG.filter((g) => g.scriptType === 'hangul_syllable').slice(-40)) atlas[g.id] = 15;

    for (const origin of ['cn', 'jp', 'kr', 'tw', 'hk', 'other']) {
      for (let i = 0; i < 30; i++) {
        const round = pickCrossRegionRound(origin, { atlas, rng });
        expect(round.length).toBe(10);
        expect(round.filter((g) => (atlas[g.id] || 0) >= 20).length).toBeLessThanOrEqual(2);
      }
    }

    for (const origin of ['cn', 'jp', 'kr', 'tw', 'hk']) {
      const ownPool = origin === 'kr'
        ? CATALOG.filter((g) => g.scriptType === 'hangul_syllable' || g.scriptType === 'hangul_jamo')
        : CATALOG.filter((g) => g.groups.includes(origin));
      const handoffAtlas = Object.fromEntries(ownPool.map((g) => [g.id, 6]));
      const handoffRound = pickCrossRegionRound(origin, { atlas: handoffAtlas, rng });
      expect(handoffRound.filter((g) => !g.isCrossRegion).length).toBe(5);
      expect(handoffRound.filter((g) => g.isCrossRegion).length).toBe(5);

      const belowAtlas = Object.fromEntries(ownPool.map((g) => [g.id, 4]));
      expect(pickCrossRegionRound(origin, { atlas: belowAtlas, rng }).filter((g) => !g.isCrossRegion).length).toBe(6);
    }
  });

  it('samples Tier-3 Ext B–I progressively when ownMinN>=2 and respects tofuGuard', () => {
    const rng = makeSeededRng(20261231);
    expect(canRenderGlyph('愛')).toBe(true);
    expect(canRenderGlyph('𰻞')).toBe(true);
    const extSample = sampleExtendedCjkGlyph({ rng });
    expect(extSample?.tier).toBe(3);
    expect(sampleExtendedCjkGlyph({ rng, renderCheck: () => false })).toBeNull();

    const cnPool = CATALOG.filter((g) => g.groups.includes('cn'));
    const atlas = Object.fromEntries(cnPool.map((g) => [g.id, 3]));
    const round = pickCrossRegionRound('cn', { atlas, rng, canRenderGlyph: () => true });
    expect(round.filter((g) => g.tier === 3).length).toBe(1);

    const mobileRound = pickCrossRegionRound('cn', { atlas, rng, canRenderGlyph: () => false });
    expect(mobileRound.filter((g) => g.tier === 3).length).toBe(0);
  });
});
