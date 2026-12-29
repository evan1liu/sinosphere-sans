import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import {
  ALGO_VERSION,
  fitBox,
  recomputeGlyphFromDrawings,
  resample,
} from '$lib/domain/averaging';
import { minStrokeTangentCos, strokeTangentStats } from '$lib/domain/strokeGeometry';
import { computeRegionalShowdown } from '$lib/domain/regionalShowdown';
import { STRINGS } from '$lib/server/i18n';
import type { RawDrawingRecord } from '$lib/domain/averagingTypes';
import type { Stroke } from '$lib/types';

const REAL_GLYPH_DRAWINGS = JSON.parse(
  fs.readFileSync(new URL('./fixtures/realGlyphDrawings.json', import.meta.url), 'utf8')
) as Record<string, RawDrawingRecord[]>;

describe('averaging V7 real D1 regressions (헦, 䑞, 쒈, 又) & modal copy parity', () => {
  it('헦 (U+D5E6): stylistic tick orientation exemption keeps clean 3-hand k=8 cluster', () => {
    const drawings = REAL_GLYPH_DRAWINGS['U+D5E6'];
    expect(drawings.length).toBe(6);
    const out = recomputeGlyphFromDrawings({ id: 'U+D5E6', char: '헦' }, drawings);
    expect(out.algoVersion).toBe(ALGO_VERSION);
    expect(ALGO_VERSION).toBeGreaterThanOrEqual(7);
    expect(out.strokeCount).toBe(8);
    expect(out.dominantGroupKey).toBe('8');
    expect(out.recomputeStats.inlierCount).toBe(3);
    expect(out.recomputeStats.meanCoherence).toBeGreaterThanOrEqual(0.8);

    const shortVert = resample([[500, 120], [500, 260]]);
    const shortHoriz = resample([[430, 190], [570, 190]]);
    const longVert = resample([[220, 180], [220, 480]]);
    const medHoriz = resample([[220, 330], [400, 330]]);
    expect(minStrokeTangentCos([shortVert], [shortHoriz])).toBe(1);
    expect(minStrokeTangentCos([longVert], [medHoriz])).toBeLessThan(0.1);
  });

  it('䑞 (U+445E) & 쒈 (U+C488): complex high-stroke glyphs keep all 3 agreeing hands', () => {
    const out445e = recomputeGlyphFromDrawings({ id: 'U+445E', char: '䑞' }, REAL_GLYPH_DRAWINGS['U+445E']);
    expect(out445e.strokeCount).toBe(16);
    expect(out445e.recomputeStats.inlierCount).toBe(3);
    expect(out445e.recomputeStats.meanCoherence).toBeGreaterThanOrEqual(0.85);

    const outC488 = recomputeGlyphFromDrawings({ id: 'U+C488', char: '쒈' }, REAL_GLYPH_DRAWINGS['U+C488']);
    expect(outC488.strokeCount).toBe(9);
    expect(outC488.recomputeStats.inlierCount).toBe(3);
    expect(outC488.recomputeStats.meanCoherence).toBeGreaterThanOrEqual(0.82);
  });

  it('又 (U+53C8) V7 real D1 regression: aspect-varied sparse 2-stroke hands average symmetrically in Global', () => {
    const drawings = REAL_GLYPH_DRAWINGS['U+53C8'];
    expect(drawings.length).toBe(32);
    const all = recomputeGlyphFromDrawings({ id: 'U+53C8', char: '又' }, drawings);
    expect(all.algoVersion).toBe(ALGO_VERSION);
    expect(all.strokeCount).toBe(2);
    expect(all.consensusOrder).toEqual([0, 1]);
    expect(all.dominantShare).toBe(100);
    expect(all.recomputeStats.inlierCount).toBeGreaterThanOrEqual(29);
    expect(all.recomputeStats.meanCoherence).toBeGreaterThanOrEqual(0.8);

    const [s0, s1] = all.meanStrokes;
    expect(s0[0][0] < 320 && s0[0][1] < 260).toBe(true);
    expect(s0[s0.length - 1][0] < 220 && s0[s0.length - 1][1] > 700).toBe(true);
    expect(s1[0][1] - s0[0][1]).toBeGreaterThanOrEqual(100);
    expect(s1[s1.length - 1][0] > 780 && s1[s1.length - 1][1] > 740).toBe(true);

    const showdown = computeRegionalShowdown(all, drawings);
    const globalReg = showdown.regions.find((r) => r.region === 'other')!;
    expect(globalReg.drawingCount).toBe(3);
    expect(globalReg.strokeCount).toBe(2);
    expect(globalReg.inlierCount).toBe(2);
    expect(globalReg.outliersRemoved).toBe(1);
    expect(globalReg.consensusOrder).toEqual([0, 1]);
    const [gs0, gs1] = globalReg.meanStrokes;
    expect(gs1[0][1] - gs0[0][1]).toBeGreaterThanOrEqual(45);
    for (const r of showdown.regions) {
      expect(r.strokeCount).toBe(2);
      expect(r.consensusOrder).toEqual([0, 1]);
    }
  });

  it('high-tangent sparse aspect-ratio recovery averages symmetric 2-hand pairs while blocking vacuous dots & wrong chars', () => {
    const wide: Stroke[] = [[[140, 260], [660, 250], [160, 740]], [[160, 340], [860, 720]]];
    const tall: Stroke[] = [[[210, 140], [740, 150], [150, 790]], [[260, 220], [850, 860]]];
    const outPair = recomputeGlyphFromDrawings({ id: 'U+53C8', char: '又' }, [
      { strokes: wide, region: 'other', createdAt: '2026-12-25T00:00:00Z' },
      { strokes: tall, region: 'other', createdAt: '2026-12-25T00:01:00Z' },
    ]);
    expect(outPair.recomputeStats.inlierCount).toBe(2);
    const startY = outPair.meanStrokes[0][0][1];
    expect(startY >= 180 && startY <= 225).toBe(true);

    const dotsA: Stroke[] = [[[200, 200], [270, 200]], [[700, 200], [770, 200]], [[200, 750], [270, 750]], [[700, 750], [770, 750]]];
    const dotsB: Stroke[] = [[[220, 260], [220, 330]], [[740, 260], [740, 330]], [[220, 680], [220, 750]], [[740, 680], [740, 750]]];
    expect(strokeTangentStats(fitBox(dotsA).map((s) => resample(s)), fitBox(dotsB).map((s) => resample(s))).measuredCount).toBe(0);

    const cross: Stroke[] = [[[500, 140], [500, 860]], [[140, 500], [860, 500]]];
    const outBad = recomputeGlyphFromDrawings({ id: 'U+53C8', char: '又' }, [
      { strokes: wide, region: 'other', createdAt: '2026-12-25T00:00:00Z' },
      { strokes: cross, region: 'other', createdAt: '2026-12-25T00:01:00Z' },
    ]);
    expect(outBad.recomputeStats.inlierCount).toBe(1);
  });

  it('enforces modal copy fixes: zero middle-dots ([R316]), zero 筆/畫 collision, localized reconciliation, explicit Order labels, static single card, and flat timeline hidden', () => {
    expect(STRINGS['zh-TW'].strokeProgress).toBe('第 {cur} / {total} 畫');
    expect(STRINGS['zh-CN'].strokeProgress).toBe('第 {cur} / {total} 画');

    for (const code of ['en', 'zh-TW', 'zh-CN', 'ja', 'ko'] as const) {
      for (const key of ['orderScopeMatched', 'orderScopeMatchedOneStroke', 'orderScopeAll', 'orderScopeAllOneStroke', 'unalignedDrawingsLabel']) {
        expect(STRINGS[code][key], `${code}.${key}`).toBeTruthy();
        expect(STRINGS[code][key], `${code}.${key} must have no middle-dot`).not.toContain('·');
      }
    }

    const variantsSrc = fs.readFileSync(new URL('../src/lib/components/StrokeOrderVariants.svelte', import.meta.url), 'utf8');
    const detailSrc = fs.readFileSync(new URL('../src/lib/components/CharDetailPanel.svelte', import.meta.url), 'utf8');
    const readingsSrc = fs.readFileSync(new URL('../src/lib/components/CharDetailReadingsBar.svelte', import.meta.url), 'utf8');
    expect(variantsSrc).not.toContain('·');
    expect(detailSrc).not.toContain('·');
    expect(readingsSrc).not.toContain('·');
    expect(variantsSrc).toContain('orderScopeMatched');
    expect(variantsSrc).toContain('unalignedDrawingsLabel');
    expect(variantsSrc).toContain('OVERFLOW_ORDER_KEY');
    expect(variantsSrc).toContain('orderPrefix');
    expect(variantsSrc).toContain('variant-row-static');
    expect(variantsSrc).toContain('showTimelineChart');
    expect(variantsSrc).toContain('clickableVariants.length >= 2');
  });
});
