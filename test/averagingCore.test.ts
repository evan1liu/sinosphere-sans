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
import { advanceOrderState, remapOrderVariantsAndTimeline } from '$lib/domain/averagingGroups';
import { hasStrongInterHumanConsistency, selectWinningBucket, type EvaluatedBucket } from '$lib/domain/averagingMedoid';
import { MAX_ORDER_VARIANTS, OVERFLOW_ORDER_KEY, type GlyphState, type OrderTimelineRecord, type OrderVariantRecord } from '$lib/domain/averagingTypes';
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

  it('protects 혼/山/ㅂ majority clusters without rejecting submissions ([R420]), and renders crisp Bezier paths', () => {
    let state = emptyState('U+D63C', '혼');
    for (let i = 0; i < 8; i++) state = applyDrawingToGlyph(state, jitter(CLEAN_HON_6, (i % 3) * 6 - 6, (i % 2) * 5), { region: 'kr' }).state;
    const sloppy = applyDrawingToGlyph(state, SLOPPY_HON_5, { region: 'kr' });
    expect(sloppy.accepted).toBe(true);
    expect(dominantGroupKey(sloppy.state.groups)).toBe('6');
    expect(sloppy.state.meanStrokes.length).toBe(6);
    expect(shapeSimilarity(sloppy.state.meanStrokes, CLEAN_HON_6)).toBeGreaterThan(0.96);
    state = sloppy.state;
    const beforeMean = structuredClone(state.meanStrokes);

    const slash: Stroke[] = [[[150, 150], [850, 850]]];
    expect(shapeSimilarity(CLEAN_HON_6, slash)).toBeLessThan(0.42);
    const slashRes = applyDrawingToGlyph(state, slash, { region: 'other' });
    expect(slashRes.accepted).toBe(true);
    if (slashRes.accepted) {
      expect(slashRes.summary.outlierSkippedFromMean).toBe(true);
      expect(slashRes.summary.matchedConsensus).toBe(false);
      expect(slashRes.state.drawingCount).toBe(state.drawingCount + 1);
      expect(slashRes.state.meanStrokes).toEqual(beforeMean);
      expect(slashRes.state.orderVariants).toEqual(state.orderVariants);
      expect(dominantGroupKey(slashRes.state.groups)).toBe('6');
    }

    const shan: Stroke[] = [[[500, 180], [500, 780]], [[220, 420], [220, 780], [780, 780]], [[780, 400], [780, 820]]];
    let sShan = emptyState('U+5C71', '山');
    for (let i = 0; i < 5; i++) sShan = applyDrawingToGlyph(sShan, jitter(shan, i * 3, i * 2), { region: 'tw' }).state;
    const shanBeforeMean = structuredClone(sShan.meanStrokes);
    const shanBeforeOrders = structuredClone(sShan.orderVariants);
    for (let k = 1; k <= 3; k++) sShan.groups[`3.${k}`] = { n: 1, count: 1, sum: sShan.groups['3'].sum.map((l) => l.map(([x, y]): Point => [x / sShan.groups['3'].n, y / sShan.groups['3'].n])) };
    const shanOutlier = applyDrawingToGlyph(sShan, [shan[0], shan[1], [[140, 140], [860, 140]]], { region: 'other' });
    expect(shanOutlier.accepted).toBe(true);
    if (shanOutlier.accepted) {
      expect(shanOutlier.summary.outlierSkippedFromMean).toBe(true);
      expect(shanOutlier.summary.matchedConsensus).toBe(false);
      expect(shanOutlier.state.drawingCount).toBe(sShan.drawingCount + 1);
      expect(shanOutlier.state.meanStrokes).toEqual(shanBeforeMean);
      expect(shanOutlier.state.orderVariants).toEqual(shanBeforeOrders);
      expect(shanOutlier.state.dominantShare).toBe(100);
    }

    expect(pointsToSmoothPath([[200, 500], [320, 320], [500, 240], [680, 320], [800, 500]])).toContain(' Q ');
    expect(pointsToSmoothPath([[200, 200], [800, 200], [800, 800]])).toBe('M 200 200 L 800 200 L 800 800');
  });

  it('accepts authentic Korean 2-stroke cursive ㅂ and wild scribbles against 4-stroke consensus (n=50) without corrupting meanStrokes ([R420])', () => {
    const BIEUP_4: Stroke[] = [
      [[260, 200], [260, 800]],
      [[740, 200], [740, 800]],
      [[260, 500], [740, 500]],
      [[260, 800], [740, 800]],
    ];
    // Authentic Korean 2-stroke cursive ㅂ: left vertical + fluid looped 2nd stroke across middle, bottom & right vertical
    const CURSIVE_BIEUP_2: Stroke[] = [
      [[260, 200], [260, 510], [265, 795]],
      [[275, 505], [715, 495], [735, 215], [740, 790], [275, 795]],
    ];
    // Alternate authentic 2-stroke ㅂ (L-shaped left+bottom + right-down-middle hook) to exercise same-k variant against established 2-stroke group
    const ALT_CURSIVE_BIEUP_2: Stroke[] = [
      [[255, 205], [255, 795], [745, 795]],
      [[745, 205], [745, 505], [265, 505]],
    ];
    // Wild 4-stroke scribble + single-stroke zigzag scribble
    const WILD_SCRIBBLE_4: Stroke[] = [
      [[150, 150], [850, 850], [160, 620], [840, 220]],
      [[850, 150], [150, 850], [820, 740], [180, 260]],
      [[160, 300], [840, 340], [160, 440], [840, 480], [160, 600], [840, 660]],
      [[220, 840], [780, 180], [520, 820], [260, 220]],
    ];
    const WILD_ZIGZAG_1: Stroke[] = [
      [[160, 160], [840, 210], [160, 310], [840, 370], [160, 480], [840, 550], [160, 670], [840, 760]],
    ];

    let state = emptyState('U+3142', 'ㅂ');
    const history: Array<{ strokes: Stroke[]; region: string; createdAt: string }> = [];
    for (let i = 0; i < 50; i++) {
      const s = jitter(BIEUP_4, ((i % 5) - 2) * 5, ((i % 3) - 1) * 4);
      const createdAt = `2026-12-25T00:${String(Math.floor(i / 2)).padStart(2, '0')}:${String((i % 2) * 30).padStart(2, '0')}Z`;
      const res = applyDrawingToGlyph(state, s, { region: 'kr', nowIso: createdAt });
      expect(res.accepted).toBe(true);
      state = res.state;
      history.push({ strokes: s, region: 'kr', createdAt });
    }
    expect(state.drawingCount).toBe(50);
    expect(state.strokeCount).toBe(4);
    const beforeMean = structuredClone(state.meanStrokes);

    // 1. Multiple authentic Korean 2-stroke cursive ㅂ drawings MUST be accepted, accumulate cleanly in group '2',
    //    keep 4-stroke consensus dominant, and gently influence 4-stroke meanStrokes without corrupting shape!
    expect(validateStrokes(CURSIVE_BIEUP_2).ok).toBe(true);
    for (let k = 0; k < 3; k++) {
      const sample = jitter(CURSIVE_BIEUP_2, (k - 1) * 4, k * 3);
      const ts = `2026-12-25T01:00:0${k}Z`;
      const cursiveRes = applyDrawingToGlyph(state, sample, { region: 'kr', nowIso: ts });
      expect(cursiveRes.accepted).toBe(true);
      if (!cursiveRes.accepted) throw new Error('expected accepted');
      expect(cursiveRes.summary.matchedConsensus).toBe(false);
      expect(cursiveRes.state.drawingCount).toBe(51 + k);
      expect(cursiveRes.state.strokeCount).toBe(4);
      expect(dominantGroupKey(cursiveRes.state.groups)).toBe('4');
      expect(cursiveRes.state.groups['2']?.count).toBe(k + 1);
      expect(cursiveRes.state.meanStrokes.length).toBe(4);
      expect(shapeSimilarity(cursiveRes.state.meanStrokes, BIEUP_4)).toBeGreaterThan(0.95);
      expect(cursiveRes.state.consensusOrder).toEqual([0, 1, 2, 3]);
      expect(cursiveRes.state.dominantShare).toBe(100);
      expect(cursiveRes.state.orderVariants['0-1-2-3']?.count).toBe(50);
      state = cursiveRes.state;
      history.push({ strokes: sample, region: 'kr', createdAt: ts });
    }

    // 1b. Alternate 2-stroke cursive ㅂ against the now-established 2-stroke group (count=3) MUST also be accepted without error
    const altCursiveRes = applyDrawingToGlyph(state, ALT_CURSIVE_BIEUP_2, { region: 'kr', nowIso: '2026-12-25T01:00:30Z' });
    expect(altCursiveRes.accepted).toBe(true);
    if (!altCursiveRes.accepted) throw new Error('expected accepted');
    expect(altCursiveRes.summary.matchedConsensus).toBe(false);
    expect(altCursiveRes.state.drawingCount).toBe(54);
    expect(shapeSimilarity(altCursiveRes.state.meanStrokes, BIEUP_4)).toBeGreaterThan(0.95);
    expect(altCursiveRes.state.orderVariants['0-1-2-3']?.count).toBe(50);
    state = altCursiveRes.state;
    history.push({ strokes: ALT_CURSIVE_BIEUP_2, region: 'kr', createdAt: '2026-12-25T01:00:30Z' });
    const beforeScribbleMean = structuredClone(state.meanStrokes);

    // 2. Wild 4-stroke scribble MUST also be accepted (never blocked at submit time), while skipping mean update
    expect(validateStrokes(WILD_SCRIBBLE_4).ok).toBe(true);
    const scribble4Res = applyDrawingToGlyph(state, WILD_SCRIBBLE_4, { region: 'other', nowIso: '2026-12-25T01:01:00Z' });
    expect(scribble4Res.accepted).toBe(true);
    if (!scribble4Res.accepted) throw new Error('expected accepted');
    expect(scribble4Res.summary.outlierSkippedFromMean).toBe(true);
    expect(scribble4Res.summary.matchedConsensus).toBe(false);
    expect(scribble4Res.state.drawingCount).toBe(55);
    expect(scribble4Res.state.meanStrokes).toEqual(beforeScribbleMean);
    expect(scribble4Res.state.orderVariants['0-1-2-3']?.count).toBe(50);
    expect(scribble4Res.state.dominantShare).toBe(100);
    state = scribble4Res.state;
    history.push({ strokes: WILD_SCRIBBLE_4, region: 'other', createdAt: '2026-12-25T01:01:00Z' });

    // 3. Single-stroke zigzag scribble MUST also be accepted at submit time, while skipping mean update
    expect(validateStrokes(WILD_ZIGZAG_1).ok).toBe(true);
    const zigzagRes = applyDrawingToGlyph(state, WILD_ZIGZAG_1, { region: 'other', nowIso: '2026-12-25T01:02:00Z' });
    expect(zigzagRes.accepted).toBe(true);
    if (!zigzagRes.accepted) throw new Error('expected accepted');
    expect(zigzagRes.summary.outlierSkippedFromMean).toBe(true);
    expect(zigzagRes.summary.matchedConsensus).toBe(false);
    expect(zigzagRes.state.drawingCount).toBe(56);
    expect(zigzagRes.state.meanStrokes).toEqual(beforeScribbleMean);
    expect(zigzagRes.state.orderVariants['0-1-2-3']?.count).toBe(50);
    history.push({ strokes: WILD_ZIGZAG_1, region: 'other', createdAt: '2026-12-25T01:02:00Z' });

    // 4. Batch recompute fuses the 4 authentic cursive 2-stroke drawings while filtering the 2 wild scribbles
    const recomputed = recomputeGlyphFromDrawings({ id: 'U+3142', char: 'ㅂ' }, history);
    expect(recomputed.drawingCount).toBe(56);
    expect(recomputed.strokeCount).toBe(4);
    expect(recomputed.recomputeStats.inlierCount).toBe(50);
    expect(recomputed.recomputeStats.crossStrokeFusedCount).toBe(4);
    expect(recomputed.recomputeStats.outliersRemoved).toBe(2);
    expect(shapeSimilarity(recomputed.meanStrokes, BIEUP_4)).toBeGreaterThan(0.95);
  });

  it('fairly rewards tight multi-human cursive consensus across Korean, Chinese & Japanese while blocking scribbles (Option A)', () => {
    const handVary = (strokes: Stroke[], seed: number): Stroke[] => {
      const sx = 0.95 + ((seed * 37) % 11) * 0.01;
      const sy = 0.95 + ((seed * 53) % 11) * 0.01;
      const ox = ((seed * 29) % 25) - 12;
      const oy = ((seed * 43) % 25) - 12;
      return strokes.map((s, si) =>
        s.map(([x, y], pi): Point => [
          500 + (x - 500) * sx + ox + (((seed + 1) * 19 + si * 31 + pi * 13) % 17) - 8,
          500 + (y - 500) * sy + oy + (((seed + 1) * 23 + si * 37 + pi * 17) % 17) - 8,
        ])
      );
    };
    const makeRecords = (base: Stroke[], n: number, region: string, startMin = 0) =>
      Array.from({ length: n }, (_, i) => ({
        strokes: handVary(base, i + 1),
        region,
        createdAt: `2026-12-25T02:${String(startMin + i).padStart(2, '0')}:00Z`,
      }));

    // 1. Korean 2-stroke cursive ㅂ (U+3142)
    const BIEUP_4: Stroke[] = [
      [[260, 200], [260, 800]], [[740, 200], [740, 800]], [[260, 500], [740, 500]], [[260, 800], [740, 800]],
    ];
    const CURSIVE_BIEUP_2: Stroke[] = [
      [[260, 200], [260, 510], [265, 795]],
      [[275, 505], [715, 495], [735, 215], [740, 790], [275, 795]],
    ];
    const WILD_ZIGZAG: Stroke[] = [
      [[160, 160], [840, 210], [160, 310], [840, 370], [160, 480], [840, 550], [160, 670], [840, 760]],
    ];

    // 1a. Minority (3 cursive vs 6 block): clean 4-stroke block wins; live path keeps cursive unblurred in group '2'
    const krMinority = recomputeGlyphFromDrawings({ id: 'U+3142', char: 'ㅂ' }, [
      ...makeRecords(BIEUP_4, 6, 'kr', 0),
      ...makeRecords(CURSIVE_BIEUP_2, 3, 'kr', 10),
    ]);
    expect(krMinority.strokeCount).toBe(4);
    expect(krMinority.recomputeStats.inlierCount).toBe(6);
    expect(krMinority.recomputeStats.meanCoherence).toBeGreaterThanOrEqual(0.85);
    expect(shapeSimilarity(krMinority.meanStrokes, BIEUP_4)).toBeGreaterThan(0.8);

    let liveBieup = emptyState('U+3142', 'ㅂ');
    for (let i = 0; i < 6; i++) liveBieup = applyDrawingToGlyph(liveBieup, handVary(BIEUP_4, i + 1), { region: 'kr' }).state;
    const blockMeanBefore = structuredClone(liveBieup.meanStrokes);
    for (let i = 0; i < 3; i++) liveBieup = applyDrawingToGlyph(liveBieup, handVary(CURSIVE_BIEUP_2, i + 1), { region: 'kr' }).state;
    expect(dominantGroupKey(liveBieup.groups)).toBe('4');
    expect(liveBieup.groups['2']?.count).toBe(3);
    expect(liveBieup.meanStrokes.length).toBe(4);
    expect(liveBieup.meanStrokes).not.toEqual(blockMeanBefore);
    expect(shapeSimilarity(liveBieup.meanStrokes, BIEUP_4)).toBeGreaterThan(0.85);

    // 1b. Tight majority (3 vs 2, 4 vs 2, and 5 vs 3): clean legible 2-stroke cursive wins even with block reference!
    for (const [cN, bN] of [[3, 2], [4, 2], [5, 3]] as const) {
      const krMaj = recomputeGlyphFromDrawings(
        { id: 'U+3142', char: 'ㅂ' },
        [...makeRecords(BIEUP_4, bN, 'kr', 0), ...makeRecords(CURSIVE_BIEUP_2, cN, 'kr', 10), { strokes: WILD_ZIGZAG, region: 'other', createdAt: '2026-12-25T02:50:00Z' }],
        { referenceStrokes: BIEUP_4, referenceCount: 20 }
      );
      expect(krMaj.strokeCount).toBe(2);
      expect(krMaj.recomputeStats.inlierCount).toBe(cN);
      expect(krMaj.recomputeStats.meanCoherence).toBeGreaterThanOrEqual(0.85);
      expect(shapeSimilarity(krMaj.meanStrokes, CURSIVE_BIEUP_2)).toBeGreaterThan(0.85);
    }

    // 2. Chinese semi-cursive connected strokes: 2-stroke 心 & 1-stroke 之
    const XIN_4: Stroke[] = [
      [[210, 560], [160, 750]], [[320, 460], [360, 760], [680, 780], [730, 660]], [[490, 260], [560, 410]], [[760, 430], [860, 610]],
    ];
    const XIN_2_CURSIVE: Stroke[] = [
      [[210, 560], [165, 745]],
      [[320, 470], [365, 765], [665, 780], [510, 330], [565, 450], [780, 460], [855, 610]],
    ];
    const zhXin = recomputeGlyphFromDrawings({ id: 'U+5FC3', char: '心' }, [
      ...makeRecords(XIN_4, 2, 'cn', 0),
      ...makeRecords(XIN_2_CURSIVE, 4, 'cn', 10),
    ]);
    expect(zhXin.strokeCount).toBe(2);
    expect(zhXin.recomputeStats.inlierCount).toBe(4);
    expect(zhXin.recomputeStats.meanCoherence).toBeGreaterThanOrEqual(0.85);
    expect(shapeSimilarity(zhXin.meanStrokes, XIN_2_CURSIVE)).toBeGreaterThan(0.85);

    const ZHI_3: Stroke[] = [
      [[470, 170], [540, 290]], [[270, 400], [660, 380], [240, 730]], [[240, 730], [450, 700], [820, 780]],
    ];
    const ZHI_1_CURSIVE: Stroke[] = [
      [[470, 170], [535, 285], [275, 405], [655, 385], [245, 730], [460, 705], [820, 780]],
    ];
    const zhZhi = recomputeGlyphFromDrawings({ id: 'U+4E4B', char: '之' }, [
      ...makeRecords(ZHI_3, 2, 'cn', 0),
      ...makeRecords(ZHI_1_CURSIVE, 4, 'cn', 10),
    ]);
    expect(zhZhi.strokeCount).toBe(1);
    expect(zhZhi.recomputeStats.inlierCount).toBe(4);
    expect(zhZhi.recomputeStats.meanCoherence).toBeGreaterThanOrEqual(0.85);
    expect(shapeSimilarity(zhZhi.meanStrokes, ZHI_1_CURSIVE)).toBeGreaterThan(0.85);

    // Live path parity for 1-stroke 之: 3+ tightly agreeing cursive hands beat 2 block hands cleanly
    let liveZhi = emptyState('U+4E4B', '之');
    for (let i = 0; i < 2; i++) liveZhi = applyDrawingToGlyph(liveZhi, handVary(ZHI_3, i + 1), { region: 'cn' }).state;
    for (let i = 0; i < 4; i++) liveZhi = applyDrawingToGlyph(liveZhi, handVary(ZHI_1_CURSIVE, i + 1), { region: 'cn' }).state;
    expect(dominantGroupKey(liveZhi.groups)).toBe('1');
    expect(liveZhi.strokeCount).toBe(1);

    // 3. Japanese connected/looped kana: 1-stroke connected り & 2-stroke cursive looped あ
    const RI_2: Stroke[] = [[[310, 200], [300, 600]], [[690, 190], [700, 560], [540, 820]]];
    const RI_1_CONNECTED: Stroke[] = [[[310, 200], [300, 600], [410, 490], [685, 205], [700, 565], [540, 820]]];
    const jpRi = recomputeGlyphFromDrawings({ id: 'U+308A', char: 'り' }, [
      ...makeRecords(RI_2, 2, 'jp', 0),
      ...makeRecords(RI_1_CONNECTED, 4, 'jp', 10),
    ]);
    expect(jpRi.strokeCount).toBe(1);
    expect(jpRi.recomputeStats.inlierCount).toBe(4);
    expect(jpRi.recomputeStats.meanCoherence).toBeGreaterThanOrEqual(0.85);
    expect(shapeSimilarity(jpRi.meanStrokes, RI_1_CONNECTED)).toBeGreaterThan(0.85);

    const A_3: Stroke[] = [
      [[250, 280], [720, 250]],
      [[460, 150], [430, 520], [470, 810]],
      [[630, 380], [440, 660], ...makeArcLoop(340, 680, 100, 90, 40, 180, 12), ...makeArcLoop(520, 570, 220, 190, -140, 220, 18)],
    ];
    const A_2_LOOPED: Stroke[] = [
      [[250, 280], [720, 250]],
      [[460, 150], [435, 520], [470, 790], [630, 390], [440, 660], ...makeArcLoop(340, 680, 100, 90, 40, 180, 12), ...makeArcLoop(520, 570, 220, 190, -140, 220, 18)],
    ];
    const jpA = recomputeGlyphFromDrawings({ id: 'U+3042', char: 'あ' }, [
      ...makeRecords(A_3, 2, 'jp', 0),
      ...makeRecords(A_2_LOOPED, 4, 'jp', 10),
    ]);
    expect(jpA.strokeCount).toBe(2);
    expect(jpA.recomputeStats.inlierCount).toBe(4);
    expect(jpA.recomputeStats.meanCoherence).toBeGreaterThanOrEqual(0.85);
    expect(shapeSimilarity(jpA.meanStrokes, A_2_LOOPED)).toBeGreaterThan(0.85);

    // 4. Anti-regression: repeated chaotic zigzags, loose unagreed 1-2 hand messy strokes, and unrelated doodles NEVER beat clean consensus
    const trollSpam = recomputeGlyphFromDrawings(
      { id: 'U+3142', char: 'ㅂ' },
      [
        ...makeRecords(WILD_ZIGZAG, 4, 'other', 0),
        { strokes: [[[150, 150], [850, 850]]], region: 'other', createdAt: '2026-12-25T02:20:00Z' },
        ...makeRecords(BIEUP_4, 2, 'kr', 30),
      ],
      { referenceStrokes: BIEUP_4, referenceCount: 10 }
    );
    expect(trollSpam.strokeCount).toBe(4);
    expect(trollSpam.recomputeStats.inlierCount).toBe(2);
    expect(shapeSimilarity(trollSpam.meanStrokes, BIEUP_4)).toBeGreaterThan(0.8);

    // Low-agreement pair (tightSize=2) of messy 1-stroke 之 still loses to clean 3-stroke 之 pair
    const tieMessyVsClean = recomputeGlyphFromDrawings({ id: 'U+4E4B', char: '之' }, [
      ...makeRecords(ZHI_1_CURSIVE, 2, 'cn', 0),
      ...makeRecords(ZHI_3, 2, 'cn', 10),
    ]);
    expect(tieMessyVsClean.strokeCount).toBe(3);
    expect(tieMessyVsClean.recomputeStats.inlierCount).toBe(2);

    // Direct consistency gate verification: loose 3-hand messy cluster (tightMedianDist > 0.72*95) loses to clean 2-hand block, while tight 3-hand cursive wins
    const mkBucket = (overrides: Partial<EvaluatedBucket>): EvaluatedBucket => ({
      strokeCount: 2, items: [], m: 3, medoidIdx: 0, medoid: null as never, alignedEntries: [],
      medianDist: 30, mad: 8, distCutoff: 125, batchMaxStroke: 175, tightInliers: [], tightSize: 3,
      tightMedianDist: 35, tightScribble: 500, tightMaxSharp: 2, tightScribbleCount: 0, tightRefSim: 0.8,
      ...overrides,
    });
    const tightCursive = mkBucket({ strokeCount: 2, tightSize: 3, tightMedianDist: 38, tightScribble: 700, tightMaxSharp: 2 });
    const looseMessy = mkBucket({ strokeCount: 2, tightSize: 3, tightMedianDist: 78, tightScribble: 700, tightMaxSharp: 2 });
    const cleanBlock2 = mkBucket({ strokeCount: 4, m: 2, tightSize: 2, tightMedianDist: 24, tightScribble: 40, tightMaxSharp: 0 });
    expect(hasStrongInterHumanConsistency(tightCursive)).toBe(true);
    expect(hasStrongInterHumanConsistency(looseMessy)).toBe(false);
    expect(hasStrongInterHumanConsistency(mkBucket({ tightMaxSharp: 5 }))).toBe(false);
    expect(hasStrongInterHumanConsistency(mkBucket({ tightScribbleCount: 1 }))).toBe(false);
    expect(hasStrongInterHumanConsistency(mkBucket({ tightRefSim: 0.35 }))).toBe(false);
    expect(selectWinningBucket([tightCursive, cleanBlock2], 3, 4).strokeCount).toBe(2);
    expect(selectWinningBucket([looseMessy, cleanBlock2], 3, 4).strokeCount).toBe(4);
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
    expect(clean.recomputeStats.crossStrokeFusedCount).toBe(5);
    expect(clean.recomputeStats.otherStrokeCountDropped).toBe(0);
    expect(shapeSimilarity(clean.meanStrokes, CLEAN_HON_6)).toBeGreaterThan(0.90);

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

  it('averages 54/58-stroke 𰻞 (Biáng) and 84-stroke 𱁬 (Taito) cleanly and fast in live & batch paths', () => {
    const makeDenseGlyph = (count: number): Stroke[] => {
      const cols = Math.ceil(Math.sqrt(count));
      const rows = Math.ceil(count / cols);
      const cellW = 740 / cols;
      const cellH = 740 / rows;
      return Array.from({ length: count }, (_, idx): Stroke => {
        const c = idx % cols, r = Math.floor(idx / cols);
        const x0 = 130 + c * cellW + 5, y0 = 130 + r * cellH + 5;
        const w = Math.max(26, cellW - 10), h = Math.max(26, cellH - 10);
        if (idx % 12 === 11) {
          // Include closed small box enclosures (口/田/日) to exercise closedReadings cache
          return [[x0, y0], [x0 + w, y0], [x0 + w, y0 + h], [x0, y0 + h], [x0, y0]];
        }
        if (idx % 3 === 0) return [[x0, y0 + h * 0.5], [x0 + w, y0 + h * 0.5]];
        if (idx % 3 === 1) return [[x0 + w * 0.5, y0], [x0 + w * 0.5, y0 + h]];
        return [[x0, y0], [x0 + w, y0], [x0 + w, y0 + h]];
      });
    };

    for (const { id, char, count } of [
      { id: 'U+30EDE', char: '𰻞', count: 54 },
      { id: 'U+30EDE', char: '𰻞', count: 58 },
      { id: 'U+3106C', char: '𱁬', count: 84 },
    ]) {
      const base = makeDenseGlyph(count);
      expect(validateStrokes(base).ok).toBe(true);

      let state = emptyState(id, char);
      const r1 = applyDrawingToGlyph(state, base, { region: 'jp', nowIso: '2026-12-25T05:00:00Z' });
      expect(r1.accepted).toBe(true);
      state = r1.state;

      const t0 = performance.now();
      const r2 = applyDrawingToGlyph(state, jitter(base, 4, -3), { region: 'cn', nowIso: '2026-12-25T05:01:00Z' });
      const liveMs = performance.now() - t0;
      expect(r2.accepted).toBe(true);
      expect(r2.state.strokeCount).toBe(count);
      expect(r2.state.drawingCount).toBe(2);
      expect(r2.state.meanStrokes.length).toBe(count);
      expect(liveMs).toBeLessThan(20);

      const batchT0 = performance.now();
      const recomputed = recomputeGlyphFromDrawings({ id, char }, [
        { strokes: base, region: 'jp', createdAt: '2026-12-25T05:00:00Z' },
        { strokes: jitter(base, 4, -3), region: 'cn', createdAt: '2026-12-25T05:01:00Z' },
        { strokes: jitter(base, -3, 4), region: 'tw', createdAt: '2026-12-25T05:02:00Z' },
      ]);
      const batchMs = performance.now() - batchT0;
      expect(recomputed.strokeCount).toBe(count);
      expect(recomputed.recomputeStats.inlierCount).toBe(3);
      expect(recomputed.recomputeStats.meanCoherence).toBeGreaterThanOrEqual(0.85);
      expect(batchMs).toBeLessThan(60);
    }
  });

  it('sorts orderVariants strictly by count DESC, folds pruned tail losslessly into __other, remaps keys cleanly, and separates mean purity from order tallying', () => {
    // 1. Monotonic count DESC sorting: older count=5 (decayed weight) MUST outrank newer count=2 (higher recency weight)
    let variants: Record<string, OrderVariantRecord> = {};
    const timeline: OrderTimelineRecord[] = [];
    const dummyStrokes: Stroke[] = [[[200, 200], [800, 200]], [[500, 200], [500, 800]], [[200, 800], [800, 800]]];
    let step = 0;
    const pushOrder = (orderKey: string, region: string) => {
      step++;
      const res = advanceOrderState(variants, timeline, {
        domStrokeCount: 3,
        orderKey,
        contributed: true,
        recordOrder: true,
        region,
        nowIso: `2026-12-25T06:${String(Math.floor(step / 60)).padStart(2, '0')}:${String(step % 60).padStart(2, '0')}Z`,
        pull: 0.2,
        drawingCount: step,
        strokes: dummyStrokes,
      });
      variants = res.prunedVariants;
      return res;
    };

    for (let i = 0; i < 10; i++) pushOrder('0-1-2', 'jp');
    for (let i = 0; i < 5; i++) pushOrder('1-0-2', 'kr');
    // Push many unrelated orders so '1-0-2' weight decays far below a fresh count=2 order
    for (let i = 0; i < 20; i++) pushOrder('0-1-2', 'jp');
    pushOrder('2-1-0', 'cn');
    const afterRecent = pushOrder('2-1-0', 'cn');

    const ranked = Object.entries(variants).filter(([k]) => k !== OVERFLOW_ORDER_KEY);
    expect(ranked.map(([k, v]) => [k, v.count])).toEqual([
      ['0-1-2', 30],
      ['1-0-2', 5],
      ['2-1-0', 2],
    ]);
    // Verify weight alone WOULD have inverted them (2-1-0 has higher weight than 1-0-2)
    expect(variants['2-1-0'].weight).toBeGreaterThan(variants['1-0-2'].weight);
    expect(afterRecent.dominantKey).toBe('0-1-2');
    expect(afterRecent.dominantShare).toBe(Math.round((30 / 37) * 100));

    // 2. Lossless __other overflow when > MAX_ORDER_VARIANTS (24) distinct 5-stroke orders are observed
    let bigVariants: Record<string, OrderVariantRecord> = {};
    const bigTimeline: OrderTimelineRecord[] = [];
    const strokes5: Stroke[] = Array.from({ length: 5 }, (_, i): Stroke => [[200, 180 + i * 150], [800, 180 + i * 150]]);
    const perms5: string[] = [];
    const buildPerms = (arr: number[], l = 0) => {
      if (perms5.length >= 30) return;
      if (l === arr.length - 1) { perms5.push(arr.join('-')); return; }
      for (let i = l; i < arr.length && perms5.length < 30; i++) {
        [arr[l], arr[i]] = [arr[i], arr[l]];
        buildPerms(arr, l + 1);
        [arr[l], arr[i]] = [arr[i], arr[l]];
      }
    };
    buildPerms([0, 1, 2, 3, 4]);
    expect(perms5.length).toBe(30);

    let totalPushed = 0;
    let lastBig = { dominantShare: 100 };
    for (let idx = 0; idx < perms5.length; idx++) {
      // Give earlier orders higher counts (idx=0 gets 40, idx=1..23 get 2, idx=24..29 get 1)
      const reps = idx === 0 ? 40 : idx < MAX_ORDER_VARIANTS ? 2 : 1;
      for (let r = 0; r < reps; r++) {
        totalPushed++;
        const out = advanceOrderState(bigVariants, bigTimeline, {
          domStrokeCount: 5,
          orderKey: perms5[idx],
          contributed: true,
          recordOrder: true,
          region: idx % 2 === 0 ? 'jp' : 'tw',
          nowIso: `2026-12-25T07:00:${String(totalPushed % 60).padStart(2, '0')}Z`,
          pull: 0.2,
          drawingCount: totalPushed,
          strokes: strokes5,
        });
        bigVariants = out.prunedVariants;
        lastBig = out;
      }
    }
    const namedDom = Object.entries(bigVariants).filter(([k]) => k !== OVERFLOW_ORDER_KEY);
    expect(namedDom.length).toBe(MAX_ORDER_VARIANTS);
    expect(bigVariants[OVERFLOW_ORDER_KEY]).toBeDefined();
    expect(bigVariants[OVERFLOW_ORDER_KEY].strokeCount).toBe(5);
    expect(bigVariants[OVERFLOW_ORDER_KEY].count).toBe(6);
    const totalAccounted = namedDom.reduce((s, [, v]) => s + v.count, 0) + bigVariants[OVERFLOW_ORDER_KEY].count;
    expect(totalAccounted).toBe(totalPushed);
    expect(lastBig.dominantShare).toBe(Math.round((40 / totalPushed) * 100));
    const overflowRegSum = Object.values(bigVariants[OVERFLOW_ORDER_KEY].regions).reduce((a, b) => a + b, 0);
    expect(overflowRegSum).toBe(6);

    // 3. Remap orderVariants & orderTimeline across canonical stroke-index permutation with zero count loss
    const remapped = remapOrderVariantsAndTimeline(
      {
        '0-1-2': { count: 90, weight: 8, regions: { jp: 90 } },
        '2-0-1': { count: 10, weight: 2, regions: { cn: 10 } },
        [OVERFLOW_ORDER_KEY]: { key: OVERFLOW_ORDER_KEY, strokeCount: 3, count: 5, weight: 0, regions: { kr: 5 } },
      },
      [{ drawingCount: 105, dominantOrder: '0-1-2', dominantShare: 86, topOrders: [{ key: '0-1-2', count: 90, share: 86 }] }],
      [2, 0, 1],
      3
    );
    expect(remapped.orderVariants['2-0-1'].count).toBe(90);
    expect(remapped.orderVariants['1-2-0'].count).toBe(10);
    expect(remapped.orderVariants[OVERFLOW_ORDER_KEY].count).toBe(5);
    expect(remapped.orderTimeline[0].dominantOrder).toBe('2-0-1');
    expect(remapped.summary?.consensusOrder).toEqual([2, 0, 1]);
    expect(remapped.summary?.dominantShare).toBe(Math.round((90 / 105) * 100));

    // 4. Separate mean-outline purity from stroke-order tallying (both live & batch) on a 13-stroke glyph (愛-like)
    const make13 = (): Stroke[] => [
      [[420, 140], [640, 115]],
      [[260, 210], [320, 290]],
      [[470, 200], [510, 285]],
      [[720, 185], [650, 280]],
      [[190, 320], [170, 420]],
      [[190, 330], [810, 315], [760, 405]],
      [[290, 440], [250, 560]],
      [[380, 430], [430, 560], [650, 560], [690, 510]],
      [[500, 395], [555, 465]],
      [[700, 415], [775, 495]],
      [[440, 610], [270, 790]],
      [[420, 650], [680, 650], [310, 860]],
      [[370, 710], [770, 865]],
    ];
    const base13 = make13();
    // Valid 13-stroke hand with loose proportions (costDist ~99 > FAR_DIST=95) that fails strict mean-purity
    // (tightInliers / alike) while preserving recognizable 愛 shape (sim ~0.70 >= 0.42) & clean stroke alignment
    const looseValid13: Stroke[] = base13.map((s, idx) => {
      if (idx === 10) return [[260, 670], [490, 730]];
      const dx = idx % 2 === 0 ? 75 : -75;
      const dy = idx % 3 === 0 ? 55 : -45;
      return s.map(([x, y]): Point => [x + dx, y + dy]);
    });
    const reorderedLoose13 = [looseValid13[1], looseValid13[0], ...looseValid13.slice(2)];

    let aiState = emptyState('U+611B', '愛');
    for (let i = 0; i < 6; i++) {
      aiState = applyDrawingToGlyph(aiState, jitter(base13, (i - 2) * 3, (i % 2) * 3), { region: 'jp' }).state;
    }
    const cleanMean13 = structuredClone(aiState.meanStrokes);
    // Fill MAX_FORMS slots so loose hand hits form-cap overflow (outlierSkippedFromMean = true)
    for (let k = 1; k <= 3; k++) {
      aiState.groups[`13.${k}`] = {
        n: 1,
        count: 1,
        sum: aiState.groups['13'].sum.map((l) => l.map(([x, y]): Point => [x / aiState.groups['13'].n, y / aiState.groups['13'].n])),
      };
    }
    const looseLive = applyDrawingToGlyph(aiState, reorderedLoose13, { region: 'tw' });
    expect(looseLive.accepted).toBe(true);
    if (looseLive.accepted) {
      // Mean outline purity preserved (strictly untouched!)
      expect(looseLive.summary.outlierSkippedFromMean).toBe(true);
      expect(looseLive.state.meanStrokes).toEqual(cleanMean13);
      // Stroke-order tally STILL records this valid 13-stroke hand under its exact reordered key!
      const altKey = '1-0-2-3-4-5-6-7-8-9-10-11-12';
      expect(looseLive.state.orderVariants[altKey]?.count).toBe(1);
      expect(looseLive.state.orderVariants['0-1-2-3-4-5-6-7-8-9-10-11-12']?.count).toBe(6);
    }

    // Batch recompute parity: tightInliers stays 6 (crisp mean), while orderTalliedCount includes the valid loose 13-stroke hand (7)
    const batch13 = recomputeGlyphFromDrawings({ id: 'U+611B', char: '愛' }, [
      ...Array.from({ length: 6 }, (_, i) => ({
        strokes: jitter(base13, (i - 2) * 3, (i % 2) * 3),
        region: 'jp',
        createdAt: `2026-12-25T08:0${i}:00Z`,
      })),
      { strokes: reorderedLoose13, region: 'tw', createdAt: '2026-12-25T08:10:00Z' },
    ]);
    expect(batch13.recomputeStats.inlierCount).toBe(6);
    expect(batch13.recomputeStats.orderTalliedCount).toBe(7);
    expect(batch13.orderVariants['0-1-2-3-4-5-6-7-8-9-10-11-12']?.count).toBe(6);
    expect(batch13.orderVariants['1-0-2-3-4-5-6-7-8-9-10-11-12']?.count).toBe(1);
  });
});
