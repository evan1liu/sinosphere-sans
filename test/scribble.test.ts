import { describe, expect, it } from 'vitest';
import {
  ALGO_VERSION,
  analyzeStrokeGeometry,
  applyDrawingToGlyph,
  dominantGroupKey,
  recomputeGlyphFromDrawings,
  validateStrokes,
} from '$lib/domain/averaging';
import type { GlyphState } from '$lib/domain/averagingTypes';
import type { Point, Stroke } from '$lib/types';

const SCRIBBLE_REASON = 'Please lift your finger between strokes instead of connecting multiple strokes into one scribble.';

const sampleArc = (cx: number, cy: number, rx: number, ry: number, startDeg: number, endDeg: number, steps = 24): Stroke =>
  Array.from({ length: steps + 1 }, (_, i): Point => {
    const rad = ((startDeg + ((endDeg - startDeg) * i) / steps) * Math.PI) / 180;
    return [cx + rx * Math.cos(rad), cy + ry * Math.sin(rad)];
  });

const sampleSpiral = (cx: number, cy: number, r0: number, r1: number, turns: number, stepsPerTurn = 24): Stroke => {
  const n = Math.round(turns * stepsPerTurn);
  return Array.from({ length: n + 1 }, (_, i): Point => {
    const t = i / n;
    const a = t * turns * 2 * Math.PI;
    const r = r0 + (r1 - r0) * t;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  });
};

const makeCleanStrokes = (count: number): Stroke[] => {
  const half = Math.ceil(count / 2);
  const h: Stroke[] = Array.from({ length: half }, (_, i) => {
    const y = 180 + (640 * i) / Math.max(1, half - 1);
    return [[180, y], [820, y]];
  });
  const v: Stroke[] = Array.from({ length: count - half }, (_, j) => {
    const x = 220 + (560 * j) / Math.max(1, count - half - 1);
    return [[x, 160], [x, 840]];
  });
  return [...h, ...v];
};

const makeCursiveSquiggle = (count = 6): Stroke[] =>
  Array.from({ length: count }, (_, i): Stroke => {
    const y = 180 + i * 110;
    return [[180, y], [780, y + 15], [260, y + 40], [760, y + 55], ...sampleArc(420, y + 25, 130, 55, 0, 340, 22)];
  });

const makeMildCursive = (count = 6): Stroke[] =>
  Array.from({ length: count }, (_, i): Stroke => {
    const y = 180 + i * 110;
    return [[200, y], ...sampleArc(490, y + 20, 200, 42, 180, 490, 18)];
  });

const emptyState = (glyphId = 'U+9C57', char = '鱗'): GlyphState => ({
  glyphId, char, drawingCount: 0, strokeCount: 0, dominantGroupKey: '0', groups: {}, meanStrokes: [],
  consensusOrder: [], dominantShare: 100, orderVariants: {}, orderTimeline: [], algoVersion: ALGO_VERSION, updatedAt: null,
});

describe('scribble detection & clean-stroke preference', () => {
  it('matches analyzeStrokeGeometry formula and ignores micro-jitter', () => {
    expect(analyzeStrokeGeometry([])).toEqual({ maxLen: 0, maxDeg: 0, maxSharp: 0, avgDeg: 0, scribbleScore: 0 });
    const jitteryLine: Stroke = Array.from({ length: 41 }, (_, i): Point => [150 + i * 17, 500 + (i % 2 ? -4 : 4)]);
    const g = analyzeStrokeGeometry([jitteryLine]);
    expect(g.maxSharp).toBe(0);
    expect(g.maxDeg).toBeLessThan(30);
    expect(g.maxLen).toBeGreaterThan(700);
    expect(Math.abs(g.scribbleScore - (g.avgDeg + g.maxDeg * 0.5 + g.maxSharp * 90))).toBeLessThan(1e-9);
  });

  it('passes legitimate curvy Kana, Hangul, and Hanzi strokes', () => {
    const cases: Array<[string, Stroke[]]> = [
      ['の', [[[500, 220], [430, 420], [340, 620], ...sampleArc(310, 640, 95, 110, 90, 270, 14), ...sampleArc(520, 500, 260, 270, -110, 100, 24)]]],
      ['ぬ', [[[260, 240], [340, 480], [500, 740]], [[560, 200], [460, 460], ...sampleArc(340, 640, 140, 110, 20, 320, 22), ...sampleArc(560, 520, 220, 220, -130, 120, 24), ...sampleArc(700, 680, 95, 75, -40, 280, 18)]]],
      ['る', [[[280, 200], [680, 200], [260, 520], ...sampleArc(500, 590, 240, 190, -155, 140, 24), ...sampleArc(410, 720, 95, 70, 185, 500, 20)]]],
      ['ㅇ', [sampleArc(500, 500, 260, 260, -90, 285, 32)]],
      ['乙', [[[240, 220], [700, 220], [300, 680], ...sampleArc(500, 740, 200, 90, 160, 20, 14), [760, 620]]]],
      ['凸', [[[200, 780], [200, 480], [380, 480], [380, 220], [620, 220], [620, 480], [800, 480], [800, 780]], [[200, 780], [800, 780]]]],
    ];
    for (const [, strokes] of cases) expect(validateStrokes(strokes).ok).toBe(true);
  });

  it('rejects blatant zigzag, spiral, combo, and multi-cursive scribbles', () => {
    const zigzag: Stroke[] = [[[180, 180], [820, 220], [180, 310], [820, 370], [180, 470], [820, 540], [180, 660], [820, 740]]];
    expect(analyzeStrokeGeometry(zigzag).maxSharp).toBeGreaterThanOrEqual(5);
    expect(validateStrokes(zigzag)).toEqual({ ok: false, reason: SCRIBBLE_REASON });

    const spiral: Stroke[] = [sampleSpiral(500, 500, 80, 360, 4.5, 28)];
    expect(analyzeStrokeGeometry(spiral).maxDeg).toBeGreaterThan(1450);
    expect(validateStrokes(spiral)).toEqual({ ok: false, reason: SCRIBBLE_REASON });

    const combo: Stroke[] = [[[180, 200], [780, 220], [200, 340], [780, 400], [260, 520], ...sampleArc(500, 620, 240, 140, -145, 575, 48)]];
    expect(validateStrokes(combo)).toEqual({ ok: false, reason: SCRIBBLE_REASON });

    const separated: Stroke[] = [sampleSpiral(320, 500, 60, 190, 3.4, 24), [[580, 200], [820, 240], [580, 380], [820, 460], [580, 640]]];
    expect(validateStrokes(separated).ok).toBe(true);

    expect(validateStrokes(makeCursiveSquiggle(6))).toEqual({ ok: false, reason: SCRIBBLE_REASON });

    const fusedRadical: Stroke[] = [
      [[180, 180], [520, 200], [190, 300], [520, 330], [200, 440], [520, 470], ...sampleArc(350, 600, 140, 80, -30, 260, 18)],
      [[640, 200], [640, 800]],
      [[560, 500], [840, 500]],
    ];
    expect(validateStrokes(fusedRadical)).toEqual({ ok: false, reason: SCRIBBLE_REASON });
  });

  it('prefers clean 11-stroke over mild cursive 6-stroke on 1-vs-1 ties in live & batch averaging', () => {
    const squiggle6 = makeMildCursive(6), squiggle8 = makeMildCursive(8), squiggle11 = makeMildCursive(11);
    const clean6 = makeCleanStrokes(6), clean9 = makeCleanStrokes(9), clean11 = makeCleanStrokes(11), clean14 = makeCleanStrokes(14);
    const meta = { id: 'U+9C57', char: '鱗' };

    let sA = applyDrawingToGlyph(emptyState(), squiggle6, { region: 'other', nowIso: '2026-12-24T01:00:00Z' }).state;
    sA = applyDrawingToGlyph(sA, clean11, { region: 'tw', nowIso: '2026-12-24T02:00:00Z' }).state;
    expect(dominantGroupKey(sA.groups)).toBe('11');

    let sB = applyDrawingToGlyph(emptyState(), clean11, { region: 'tw', nowIso: '2026-12-24T01:00:00Z' }).state;
    sB = applyDrawingToGlyph(sB, squiggle6, { region: 'other', nowIso: '2026-12-24T02:00:00Z' }).state;
    expect(dominantGroupKey(sB.groups)).toBe('11');

    let sC = applyDrawingToGlyph(emptyState(), squiggle11, { region: 'other' }).state;
    sC = applyDrawingToGlyph(sC, clean6, { region: 'tw' }).state;
    expect(sC.strokeCount).toBe(6);

    for (const seq of [[squiggle6, clean11], [clean11, squiggle6]]) {
      const out = recomputeGlyphFromDrawings(meta, seq.map((strokes, i) => ({ strokes, region: i ? 'tw' : 'other', createdAt: `2026-12-24T0${i + 1}:00:00Z` })));
      expect(out.strokeCount).toBe(11);
    }

    const r3 = recomputeGlyphFromDrawings(meta, [
      { strokes: squiggle6, region: 'other', createdAt: '2026-12-24T01:00:00Z' },
      { strokes: squiggle8, region: 'other', createdAt: '2026-12-24T02:00:00Z' },
      { strokes: clean14, region: 'jp', createdAt: '2026-12-24T03:00:00Z' },
    ]);
    expect(r3.strokeCount).toBe(14);

    const r4 = recomputeGlyphFromDrawings(meta, [
      { strokes: clean9, region: 'cn', createdAt: '2026-12-24T01:00:00Z' },
      { strokes: clean14, region: 'tw', createdAt: '2026-12-24T02:00:00Z' },
      { strokes: clean11, region: 'jp', createdAt: '2026-12-24T03:00:00Z' },
    ]);
    expect(r4.strokeCount).toBe(14);

    const r6 = recomputeGlyphFromDrawings(meta, [
      { ownerId: 'anon_dup', sessionId: 's1', strokes: squiggle6, region: 'cn', createdAt: '2026-12-24T01:00:00Z' },
      { ownerId: 'anon_dup', sessionId: 's1', strokes: squiggle6, region: 'cn', createdAt: '2026-12-24T01:00:02Z' },
      { ownerId: 'anon_u2', sessionId: 's2', strokes: clean14, region: 'cn', createdAt: '2026-12-24T02:00:00Z' },
    ]);
    expect(r6.strokeCount).toBe(14);
    expect(r6.recomputeStats.duplicatesRemoved).toBe(1);
  });
});
