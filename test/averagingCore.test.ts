import { describe, expect, it } from 'vitest';
import {
  ALGO_VERSION,
  applyDrawingToGlyph,
  dominantGroupKey,
  fitBox,
  hungarianMatch,
  lineUpWithOrder,
  recomputeGlyphFromDrawings,
  resample,
  shapeSimilarity,
  validateStrokes,
} from '$lib/domain/averaging';
import { pointsToSmoothPath } from '$lib/domain/strokePath';
import type { GlyphState } from '$lib/domain/averagingTypes';
import type { Point, Stroke } from '$lib/types';

const CLEAN_HON_6: Stroke[] = [
  [[430, 150], [570, 150]],
  [[250, 250], [750, 250]],
  [[500, 310], [360, 360], [370, 460], [500, 500], [630, 450], [620, 350], [500, 310]],
  [[500, 540], [500, 650]],
  [[200, 650], [800, 650]],
  [[300, 710], [300, 860], [730, 860]],
];
const SLOPPY_HON_5: Stroke[] = [
  [[280, 230], [740, 240]],
  [[500, 315], [370, 370], [385, 470], [510, 495], [620, 445], [610, 350], [500, 315]],
  [[500, 545], [505, 650]],
  [[210, 655], [790, 650]],
  [[305, 715], [310, 855], [720, 855]],
];
const jitter = (strokes: Stroke[], dx: number, dy: number): Stroke[] =>
  strokes.map((s) => s.map(([x, y]): Point => [x + dx, y + dy]));
const makeArcLoop = (cx: number, cy: number, rx: number, ry: number, startDeg: number, sweepDeg: number, steps = 28): Stroke =>
  Array.from({ length: steps + 1 }, (_, i): Point => {
    const rad = ((startDeg + (sweepDeg * i) / steps) * Math.PI) / 180;
    return [cx + rx * Math.cos(rad), cy + ry * Math.sin(rad)];
  });
const emptyState = (glyphId: string, char: string): GlyphState => ({
  glyphId, char, drawingCount: 0, strokeCount: 0, dominantGroupKey: '0', groups: {}, meanStrokes: [],
  consensusOrder: [], dominantShare: 100, orderVariants: {}, orderTimeline: [], algoVersion: ALGO_VERSION, updatedAt: null,
});

describe('averaging core: Hungarian, order consensus, outlier rejection, Bezier, closed-loop & bimodal splits', () => {
  it('recovers optimal Hungarian assignment, aligns out-of-order strokes, and tracks consensus shift over time', () => {
    expect(hungarianMatch([[100, 2, 50], [50, 80, 1], [3, 90, 40]])).toEqual([1, 2, 0]);
    expect(validateStrokes([]).ok).toBe(false);
    expect(validateStrokes([[[100, 100], [102, 101]]]).ok).toBe(false);
    expect(validateStrokes([[[200, 500], [800, 500]]]).ok).toBe(true);

    const s1 = fitBox([[[100, 100], [900, 100]], [[500, 100], [500, 900]]]).map((l) => resample(l));
    const s2 = fitBox([[[500, 100], [500, 900]], [[100, 100], [900, 100]]]).map((l) => resample(l));
    expect(lineUpWithOrder(s2, s1, false).drawnOrderOfCanonical).toEqual([1, 0]);

    const base: Stroke[] = [[[500, 180], [500, 780]], [[220, 420], [220, 780], [780, 780]], [[780, 400], [780, 820]]];
    let state = emptyState('U+5C71', '山');
    let r1 = applyDrawingToGlyph(state, base, { region: 'tw_hk', nowIso: '2026-12-18T10:00:00Z' });
    expect(r1.accepted).toBe(true);
    state = r1.state;
    state = applyDrawingToGlyph(state, base, { region: 'jp', nowIso: '2026-12-19T10:00:00Z' }).state;
    expect(state.consensusOrder).toEqual([0, 1, 2]);

    const leftFirst = [base[1], base[0], base[2]];
    for (let i = 0; i < 5; i++) {
      const r = applyDrawingToGlyph(state, leftFirst, { region: 'cn', nowIso: `2026-12-2${i}T12:00:00Z` });
      expect(r.accepted).toBe(true);
      state = r.state;
    }
    expect(state.consensusOrder).toEqual([1, 0, 2]);
    expect(state.orderVariants['0-1-2'].count).toBe(2);
    expect(state.orderVariants['1-0-2'].count).toBe(5);
    expect(state.orderTimeline[0].dominantOrder).toBe('0-1-2');
    expect(state.orderTimeline[state.orderTimeline.length - 1].dominantOrder).toBe('1-0-2');
  });

  it('protects 혼/费 majority clusters, rejects off-character & extreme outliers, and renders crisp Bezier paths', () => {
    let state = emptyState('U+D63C', '혼');
    for (let i = 0; i < 8; i++) state = applyDrawingToGlyph(state, jitter(CLEAN_HON_6, (i % 3) * 6 - 6, (i % 2) * 5), { region: 'kr' }).state;
    const beforeMean = structuredClone(state.meanStrokes);
    const sloppy = applyDrawingToGlyph(state, SLOPPY_HON_5, { region: 'kr' });
    expect(sloppy.accepted).toBe(true);
    expect(dominantGroupKey(sloppy.state.groups)).toBe('6');
    expect(sloppy.state.meanStrokes).toEqual(beforeMean);

    const slash: Stroke[] = [[[150, 150], [850, 850]]];
    expect(shapeSimilarity(CLEAN_HON_6, slash)).toBeLessThan(0.42);
    expect(applyDrawingToGlyph(state, slash, { region: 'other' }).accepted).toBe(false);

    const shan: Stroke[] = [[[500, 180], [500, 780]], [[220, 420], [220, 780], [780, 780]], [[780, 400], [780, 820]]];
    let sShan = emptyState('U+5C71', '山');
    for (let i = 0; i < 5; i++) sShan = applyDrawingToGlyph(sShan, jitter(shan, i * 3, i * 2), { region: 'tw' }).state;
    for (let k = 1; k <= 3; k++) sShan.groups[`3.${k}`] = { n: 1, count: 1, sum: sShan.groups['3'].sum.map((l) => l.map(([x, y]): Point => [x / sShan.groups['3'].n, y / sShan.groups['3'].n])) };
    expect(applyDrawingToGlyph(sShan, [shan[0], shan[1], [[140, 140], [860, 140]]], { region: 'other' }).accepted).toBe(false);

    expect(pointsToSmoothPath([[200, 500], [320, 320], [500, 240], [680, 320], [800, 500]])).toContain(' Q ');
    expect(pointsToSmoothPath([[200, 200], [800, 200], [800, 800]])).toBe('M 200 200 L 800 200 L 800 800');
  });

  it('drops early trolls, splits bimodal 보/뱃 allographs, and aligns majority stroke direction & closed loops (뻥)', () => {
    const troll6A: Stroke[] = [[[140, 140], [860, 140]], [[860, 140], [140, 860]], [[140, 200], [140, 860]], [[860, 200], [860, 860]], [[140, 860], [860, 860]], [[200, 500], [800, 180]]];
    const troll6B: Stroke[] = [[[150, 850], [850, 150]], [[150, 150], [850, 850]], [[150, 450], [850, 450]], [[450, 150], [450, 850]], [[180, 180], [220, 820]], [[780, 180], [820, 820]]];
    const clean = recomputeGlyphFromDrawings({ id: 'U+D63C', char: '혼' }, [
      { strokes: troll6A, region: 'other', createdAt: '2026-12-18T00:00:00Z' },
      { strokes: troll6B, region: 'other', createdAt: '2026-12-18T01:00:00Z' },
      ...Array.from({ length: 8 }, (_, i) => ({ strokes: jitter(CLEAN_HON_6, (i % 3) * 5 - 5, (i % 2) * 4), region: 'kr', createdAt: `2026-12-19T0${i}:00:00Z` })),
      ...Array.from({ length: 5 }, (_, i) => ({ strokes: jitter(SLOPPY_HON_5, i * 4, -i * 3), region: 'kr', createdAt: `2026-12-20T0${i}:00:00Z` })),
    ]);
    expect(clean.strokeCount).toBe(6);
    expect(clean.recomputeStats.bucketOutliersRemoved).toBe(2);
    expect(clean.recomputeStats.otherStrokeCountDropped).toBe(5);
    expect(shapeSimilarity(clean.meanStrokes, CLEAN_HON_6)).toBeGreaterThan(0.95);

    const forwardBase: Stroke[] = [
      [[170, 150], [170, 480]], [[310, 160], [310, 470], [200, 470], [320, 330]],
      [[440, 150], [440, 480]], [[580, 160], [580, 470], [470, 470], [590, 330]],
      [[650, 315], [785, 315]], [[800, 145], [800, 520]],
      makeArcLoop(580, 745, 180, 105, -90, -340, 32),
    ];
    const backwardsCenter: Stroke[] = [
      [...forwardBase[0]].reverse(), [...forwardBase[1]].reverse(), [...forwardBase[2]].reverse(),
      [...forwardBase[3]].reverse(), [...forwardBase[4]].reverse(), forwardBase[5],
      makeArcLoop(580, 745, 180, 105, 90, 340, 32),
    ];
    const out = recomputeGlyphFromDrawings({ id: 'U+BEE5', char: '뻥' }, [
      { strokes: backwardsCenter, region: 'kr', createdAt: '2026-12-24T09:00:00Z' },
      { strokes: jitter(forwardBase, -12, -8), region: 'kr', createdAt: '2026-12-24T10:00:00Z' },
      { strokes: jitter(forwardBase, 14, 6), region: 'kr', createdAt: '2026-12-24T11:00:00Z' },
      { strokes: jitter(forwardBase, -4, 10), region: 'kr', createdAt: '2026-12-24T12:00:00Z' },
    ]);
    expect(out.algoVersion).toBe(ALGO_VERSION);
    for (const si of [0, 2, 5]) expect(out.meanStrokes[si][0][1]).toBeLessThan(250);
    const loop = out.meanStrokes[6];
    expect(loop[0][1]).toBeLessThan(690);
    expect(Math.hypot(loop[0][0] - loop[loop.length - 1][0], loop[0][1] - loop[loop.length - 1][1])).toBeLessThan(0.5);
  });
});
