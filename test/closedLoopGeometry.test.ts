import { describe, expect, it } from 'vitest';
import {
  ALGO_VERSION, POINTS, applyDrawingToGlyph, lineUpWithOrder,
  recomputeGlyphFromDrawings, resample, shapeSimilarity, strokeLength, type GlyphState,
} from '$lib/domain/averaging';
import { pointGap, pointGapReversed } from '$lib/domain/averagingAlign';
import { CYCLIC_SEAM_SCALE, REV_OPEN_BIAS, REV_OPEN_MULT } from '$lib/domain/averagingTypes';
import * as strokeGeometry from '$lib/domain/strokeGeometry';
import type { Point, Stroke } from '$lib/types';

const makeArc = (cx: number, cy: number, rx: number, ry: number, a0: number, sweep: number, steps = 36): Stroke =>
  Array.from({ length: steps }, (_, i): Point => {
    const a = ((a0 + (sweep * i) / (steps - 1)) * Math.PI) / 180;
    return [cx + Math.cos(a) * rx, cy + Math.sin(a) * ry];
  });
const jitter = (strokes: Stroke[], dx: number, dy: number): Stroke[] =>
  strokes.map((s) => s.map(([x, y]): Point => [x + dx, y + dy]));
const endGap = (s: ReadonlyArray<Point>): number =>
  Math.hypot(s[0][0] - s[s.length - 1][0], s[0][1] - s[s.length - 1][1]);
const minYOf = (s: ReadonlyArray<Point>): number => Math.min(...s.map((p) => p[1]));
const emptyState = (glyphId: string, char: string): GlyphState => ({
  glyphId, char, drawingCount: 0, strokeCount: 0, dominantGroupKey: null, groups: {}, meanStrokes: [],
  consensusOrder: [], dominantShare: 100, orderVariants: {}, orderTimeline: [], algoVersion: ALGO_VERSION, updatedAt: null,
});

describe('V8 Bitter Lesson continuous seam-penalized cyclic alignment (zero binary loop classifiers)', () => {
  it('removes binary isClosed / smoothCloseLoop helpers and bumps ALGO_VERSION to 8', () => {
    expect(ALGO_VERSION).toBe(8);
    expect('isClosed' in strokeGeometry).toBe(false);
    expect('smoothCloseLoop' in strokeGeometry).toBe(false);
  });

  it('aligns closed loops across start phases, CW/CCW reversals, tall ovals, overshoots, and 1-stroke squares', () => {
    const oTopCCW = resample(makeArc(500, 500, 300, 300, -90, -355, 40), POINTS);
    const oBotCW = resample(makeArc(500, 500, 300, 300, 90, 355, 40), POINTS);
    const mCircle = lineUpWithOrder([oBotCW], [oTopCCW], false, true);
    expect(mCircle.cyclicFlags[0]).toBe(true);
    expect(mCircle.reversedFlags[0]).toBe(true);
    expect(mCircle.costDist).toBeLessThan(35);

    const ovalTop = resample(makeArc(300, 480, 130, 220, -90, -350, 36), POINTS);
    const ovalBot = resample(makeArc(300, 480, 130, 220, 90, -350, 36), POINTS);
    const mOval = lineUpWithOrder([ovalBot], [ovalTop], false, true);
    expect(mOval.cyclicFlags[0]).toBe(true);
    expect(mOval.costDist).toBeLessThan(40);

    const oOvershoot = resample(makeArc(500, 500, 300, 300, -90, 390, 44), POINTS);
    const oCleanBot = resample(makeArc(500, 500, 300, 300, 90, -360, 40), POINTS);
    const mOver = lineUpWithOrder([oOvershoot], [oCleanBot], false, true);
    expect(mOver.cyclicFlags[0]).toBe(true);
    expect(mOver.costDist).toBeLessThan(85);

    const sqA = resample([[200, 200], [200, 800], [800, 800], [800, 200], [210, 205]], POINTS);
    const sqB = resample([[800, 800], [200, 800], [200, 200], [800, 200], [795, 790]], POINTS);
    const mSq = lineUpWithOrder([sqB], [sqA], false, true);
    expect(mSq.cyclicFlags[0]).toBe(true);
    expect(mSq.costDist).toBeLessThan(35);

    // Same start point CW vs CCW closed circle smoothly drops open-stroke reversal bias at s = 0
    const oCW0 = resample(makeArc(500, 500, 280, 280, -90, 360, 40), POINTS);
    const oCCW0 = resample(makeArc(500, 500, 280, 280, -90, -360, 40), POINTS);
    const mSame0 = lineUpWithOrder([oCCW0], [oCW0], false, true);
    expect(mSame0.reversedFlags[0]).toBe(true);
    expect(mSame0.costDist).toBeLessThan(10);
  });

  it('never cyclically shifts open stem+loop b-shapes, U-shapes, or Hiragana loops (even pinched & reversed)', () => {
    const bPinched = resample([[400, 220], [400, 760], [200, 760], [200, 460], [395, 390]], POINTS);
    const bPinchedRev = [...bPinched].reverse().map(([x, y]): Point => [x + 15, y - 10]);
    const mB = lineUpWithOrder([bPinchedRev], [bPinched], false, true);
    expect(mB.cyclicFlags[0]).toBe(false);
    expect(mB.reversedFlags[0]).toBe(true);

    const uShape = resample([[200, 220], [200, 800], [380, 800], [380, 220]], POINTS);
    const uRev = [...uShape].reverse().map(([x, y]): Point => [x - 10, y + 8]);
    const mU = lineUpWithOrder([uRev], [uShape], false, true);
    expect(mU.cyclicFlags[0]).toBe(false);
    expect(mU.reversedFlags[0]).toBe(true);

    const noStroke = resample([[510, 220], [320, 620], [210, 640], [240, 350], [560, 200], [820, 440], [700, 810]], POINTS);
    expect(lineUpWithOrder([[...noStroke].reverse()], [noStroke], false, true).cyclicFlags[0]).toBe(false);

    const ruStroke = resample([[280, 200], [720, 200], [320, 520], [700, 480], [760, 760], [460, 840], [360, 730], [520, 680]], POINTS);
    expect(lineUpWithOrder([[...ruStroke].reverse()], [ruStroke], false, true).cyclicFlags[0]).toBe(false);
  });

  it('exact triangle-inequality branch-and-bound matches unpruned exhaustive cyclic search bit-for-bit', () => {
    const strokes: Stroke[] = [
      resample(makeArc(250, 250, 120, 120, -90, 355, 32), POINTS),
      resample(makeArc(750, 750, 120, 120, 90, -355, 32), POINTS),
      resample([[180, 200], [180, 800], [340, 800], [340, 480], [185, 480]], POINTS),
      resample([[600, 200], [850, 200]], POINTS),
    ];
    const targets: Stroke[] = [
      resample(makeArc(255, 245, 118, 122, 45, 350, 32), POINTS),
      resample(makeArc(740, 755, 122, 118, -30, 352, 32), POINTS),
      resample([[190, 210], [190, 790], [345, 790], [345, 490], [195, 485]], POINTS),
      resample([[610, 210], [840, 215]], POINTS),
    ];

    for (const line of strokes) {
      for (const target of targets) {
        const actual = lineUpWithOrder([line], [target], false, true);
        const n = line.length, ringLen = n - 1;
        const rA = strokeLength(line) > 1 ? endGap(line) / strokeLength(line) : 1;
        const rB = strokeLength(target) > 1 ? endGap(target) / strokeLength(target) : 1;
        const rMax = Math.max(rA, rB);
        const seamCost = n * CYCLIC_SEAM_SCALE * rMax * rMax;
        let bruteBest = Math.min(
          pointGap(line, target),
          pointGapReversed(line, target) * REV_OPEN_MULT + REV_OPEN_BIAS * n,
          pointGapReversed(line, target) + seamCost
        );
        const ring = line.slice(0, ringLen), revRing = [...ring].reverse();
        for (let s = 2; s < ringLen; s += 2) {
          const fwdCand: Stroke = [...ring.slice(s), ...ring.slice(0, s), ring[s]];
          const revCand: Stroke = [...revRing.slice(s), ...revRing.slice(0, s), revRing[s]];
          bruteBest = Math.min(bruteBest, pointGap(fwdCand, target) + seamCost, pointGap(revCand, target) + seamCost);
        }
        expect(actual.costDist).toBeCloseTo(bruteBest / POINTS, 8);
      }
    }
  });

  it('ㅃ (U+3143) and 빨 (U+BE68): pinched medoid b-loop never welds into an oval in batch or live replay', () => {
    const cleanBB: Stroke[] = [
      [[160, 200], [160, 780]], [[380, 200], [380, 780], [175, 780], [175, 490], [375, 490]],
      [[570, 200], [570, 780]], [[810, 200], [810, 780], [585, 780], [585, 490], [805, 490]],
    ];
    const pinchedBB: Stroke[] = [
      [[160, 205], [160, 775]], [[380, 205], [380, 775], [175, 775], [175, 490], [375, 490]],
      [[570, 205], [570, 775]], [[810, 250], [810, 775], [585, 775], [585, 470], [800, 410]],
    ];
    const bbDrawings = [
      { strokes: pinchedBB, region: 'kr', createdAt: '2026-12-25T00:00:00Z' },
      ...Array.from({ length: 8 }, (_, i) => ({
        strokes: jitter(cleanBB, (i % 3) * 10 - 10, (i % 2) * 12 - 6),
        region: 'kr', createdAt: `2026-12-25T00:0${i + 1}:00Z`,
      })),
    ];

    const bbBatch = recomputeGlyphFromDrawings({ id: 'U+3143', char: 'ㅃ' }, bbDrawings);
    expect(bbBatch.strokeCount).toBe(4);
    expect(bbBatch.recomputeStats.inlierCount).toBe(9);
    expect(Math.abs(minYOf(bbBatch.meanStrokes[1]) - minYOf(bbBatch.meanStrokes[3]))).toBeLessThan(30);
    expect(endGap(bbBatch.meanStrokes[1])).toBeGreaterThan(180);
    expect(endGap(bbBatch.meanStrokes[3])).toBeGreaterThan(180);

    let bbLive = emptyState('U+3143', 'ㅃ');
    for (const d of bbDrawings) {
      const r = applyDrawingToGlyph(bbLive, d.strokes, { region: d.region, nowIso: d.createdAt });
      expect(r.accepted).toBe(true);
      bbLive = r.state;
    }
    expect(Math.abs(minYOf(bbLive.meanStrokes[1]) - minYOf(bbLive.meanStrokes[3]))).toBeLessThan(40);
    expect(minYOf(bbLive.meanStrokes[3])).toBeLessThan(260);
    expect(endGap(bbLive.meanStrokes[3])).toBeGreaterThan(180);

    const cleanPpal: Stroke[] = [
      [[180, 165], [180, 455]], [[315, 175], [315, 460], [195, 460], [195, 325], [310, 325]],
      [[415, 165], [415, 455]], [[545, 175], [545, 460], [430, 460], [430, 325], [540, 325]],
      [[685, 140], [685, 490]], [[695, 315], [825, 315]],
      [[335, 585], [690, 585], [690, 710], [340, 710], [340, 850], [705, 850]],
    ];
    const pinchedPpal: Stroke[] = [
      cleanPpal[0], [[315, 200], [315, 460], [195, 460], [195, 315], [308, 285]], ...cleanPpal.slice(2),
    ];
    const ppalBatch = recomputeGlyphFromDrawings({ id: 'U+BE68', char: '빨' }, [
      { strokes: pinchedPpal, region: 'kr', createdAt: '2026-12-25T01:00:00Z' },
      ...Array.from({ length: 7 }, (_, i) => ({
        strokes: jitter(cleanPpal, (i % 3) * 8 - 8, (i % 2) * 8 - 4),
        region: 'kr', createdAt: `2026-12-25T01:0${i + 1}:00Z`,
      })),
    ]);
    expect(ppalBatch.strokeCount).toBe(7);
    expect(ppalBatch.recomputeStats.inlierCount).toBe(8);
    expect(Math.abs(minYOf(ppalBatch.meanStrokes[1]) - minYOf(ppalBatch.meanStrokes[3]))).toBeLessThan(25);
    expect(endGap(ppalBatch.meanStrokes[1])).toBeGreaterThan(100);
    expect(endGap(ppalBatch.meanStrokes[3])).toBeGreaterThan(100);
  });

  it('ㅇ (U+3147): mixed start phases + CW/CCW + overshoots stay round with crowd-consensus top start', () => {
    const oRef = makeArc(500, 500, 310, 310, -90, -355, 40);
    const oOut = recomputeGlyphFromDrawings({ id: 'U+3147', char: 'ㅇ' }, [
      { strokes: [makeArc(500, 500, 310, 310, 90, 355, 40)], region: 'kr', createdAt: '2026-12-25T02:00:00Z' },
      { strokes: [makeArc(495, 505, 305, 312, -90, -352, 40)], region: 'kr', createdAt: '2026-12-25T02:01:00Z' },
      { strokes: [makeArc(505, 498, 312, 304, -85, -360, 40)], region: 'kr', createdAt: '2026-12-25T02:02:00Z' },
      { strokes: [makeArc(500, 502, 308, 308, -95, -375, 42)], region: 'kr', createdAt: '2026-12-25T02:03:00Z' },
      { strokes: [makeArc(498, 496, 315, 305, -90, 356, 40)], region: 'kr', createdAt: '2026-12-25T02:04:00Z' },
      { strokes: [makeArc(502, 500, 305, 310, 180, -358, 40)], region: 'kr', createdAt: '2026-12-25T02:05:00Z' },
    ]);
    expect(oOut.strokeCount).toBe(1);
    expect(oOut.recomputeStats.inlierCount).toBe(6);
    expect(shapeSimilarity(oOut.meanStrokes, [oRef])).toBeGreaterThan(0.92);
    expect(oOut.meanStrokes[0][0][1]).toBeLessThan(260);
    expect(endGap(oOut.meanStrokes[0])).toBeLessThan(15);
  });
});
