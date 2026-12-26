import { describe, expect, it } from 'vitest';
import {
  ALGO_VERSION,
  MAX_STROKES,
  MAX_STROKE_POINTS,
  MAX_TOTAL_INK,
  MAX_TOTAL_POINTS,
  analyzeStrokeGeometry,
  applyDrawingToGlyph,
  dominantGroupKey,
  isScribbleGeometry,
  recomputeGlyphFromDrawings,
  simplify,
  validateStrokes,
} from '$lib/domain/averaging';
import { validateAndNormalizeStrokes } from '$lib/domain/strokeGeometry';
import type { GlyphState } from '$lib/domain/averagingTypes';
import type { Point, Stroke } from '$lib/types';

const checkIsScribble = (strokes: Stroke[]): boolean => {
  const v = validateAndNormalizeStrokes(strokes);
  return v.ok && isScribbleGeometry(v.geom, v.normalized.length);
};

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
      ['ㅂ(2-stroke)', [[[260, 200], [260, 510], [265, 795]], [[275, 505], [715, 495], [735, 215], [740, 790], [275, 795]]]],
      ['ㄹ(1-stroke)', [[[240, 200], [760, 200], [750, 475], [250, 485], [245, 785], [780, 785]]]],
      ['心(2-stroke)', [[[210, 560], [165, 745]], [[320, 470], [365, 765], [665, 780], [510, 330], [565, 450], [780, 460], [855, 610]]]],
      ['之(1-stroke)', [[[470, 170], [535, 285], [275, 405], [655, 385], [245, 730], [460, 705], [820, 780]]]],
      ['り(1-stroke)', [[[310, 200], [300, 600], [410, 490], [685, 205], [700, 565], [540, 820]]]],
      ['あ(looped)', [[[250, 280], [720, 250]], [[460, 150], [430, 520], [470, 810]], [[630, 380], [440, 660], ...sampleArc(340, 680, 100, 90, 40, 220, 12), ...sampleArc(520, 570, 220, 190, -140, 80, 18)]]],
      ['む(looped)', [[[230, 300], [620, 280]], [[420, 160], [410, 560], ...sampleArc(350, 610, 75, 75, -20, 330, 18), [410, 780], [760, 770], [740, 600]], [[730, 270], [830, 390]]]],
      ['そ(1-stroke)', [[[320, 200], [660, 200], [260, 470], [720, 430], ...sampleArc(550, 630, 190, 170, -120, -280, 18)]]],
    ];
    for (const [, strokes] of cases) {
      expect(validateStrokes(strokes).ok).toBe(true);
      expect(checkIsScribble(strokes)).toBe(false);
    }
  });

  it('never blocks scribbles at submit time ([R420]), classifies them via isScribbleGeometry, and filters them in post-processing', () => {
    const zigzag: Stroke[] = [[[180, 180], [820, 220], [180, 310], [820, 370], [180, 470], [820, 540], [180, 660], [820, 740]]];
    expect(analyzeStrokeGeometry(zigzag).maxSharp).toBeGreaterThanOrEqual(5);
    expect(validateStrokes(zigzag).ok).toBe(true);
    expect(checkIsScribble(zigzag)).toBe(true);

    const spiral: Stroke[] = [sampleSpiral(500, 500, 80, 360, 4.5, 28)];
    expect(analyzeStrokeGeometry(spiral).maxDeg).toBeGreaterThan(1450);
    expect(validateStrokes(spiral).ok).toBe(true);
    expect(checkIsScribble(spiral)).toBe(true);

    const combo: Stroke[] = [[[180, 200], [780, 220], [200, 340], [780, 400], [260, 520], ...sampleArc(500, 620, 240, 140, -145, 575, 48)]];
    expect(validateStrokes(combo).ok).toBe(true);
    expect(checkIsScribble(combo)).toBe(true);

    const separated: Stroke[] = [sampleSpiral(320, 500, 60, 190, 3.4, 24), [[580, 200], [820, 240], [580, 380], [820, 460], [580, 640]]];
    expect(validateStrokes(separated).ok).toBe(true);
    expect(checkIsScribble(separated)).toBe(false);

    const cursiveSquiggle = makeCursiveSquiggle(6);
    expect(validateStrokes(cursiveSquiggle).ok).toBe(true);
    expect(checkIsScribble(cursiveSquiggle)).toBe(true);

    const fusedRadical: Stroke[] = [
      [[180, 180], [520, 200], [190, 300], [520, 330], [200, 440], [520, 470], ...sampleArc(350, 600, 140, 80, -30, 260, 18)],
      [[640, 200], [640, 800]],
      [[560, 500], [840, 500]],
    ];
    expect(validateStrokes(fusedRadical).ok).toBe(true);
    expect(checkIsScribble(fusedRadical)).toBe(true);

    // Live apply accepts scribbles without corrupting an existing clean glyph, and batch recompute excludes them
    const clean6 = makeCleanStrokes(6);
    const seed = applyDrawingToGlyph(emptyState(), clean6, { region: 'tw', nowIso: '2026-12-24T01:00:00Z' });
    expect(seed.accepted).toBe(true);
    const cleanMean = structuredClone(seed.state.meanStrokes);
    const liveScribble = applyDrawingToGlyph(seed.state, zigzag, { region: 'other', nowIso: '2026-12-24T02:00:00Z' });
    expect(liveScribble.accepted).toBe(true);
    if (liveScribble.accepted) {
      expect(liveScribble.summary.outlierSkippedFromMean).toBe(true);
      expect(liveScribble.state.drawingCount).toBe(2);
      expect(liveScribble.state.meanStrokes).toEqual(cleanMean);
    }

    const batchCleaned = recomputeGlyphFromDrawings({ id: 'U+9C57', char: '鱗' }, [
      { strokes: zigzag, region: 'other', createdAt: '2026-12-24T01:00:00Z' },
      { strokes: spiral, region: 'other', createdAt: '2026-12-24T02:00:00Z' },
      { strokes: clean6, region: 'tw', createdAt: '2026-12-24T03:00:00Z' },
    ]);
    expect(batchCleaned.drawingCount).toBe(3);
    expect(batchCleaned.strokeCount).toBe(6);
    expect(batchCleaned.recomputeStats.inlierCount).toBe(1);
    expect(batchCleaned.recomputeStats.outliersRemoved).toBe(2);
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

  it('accepts high-stroke Sinosphere glyphs (54/58-stroke 𰻞 Biáng & 84-stroke 𱁬 Taito) and 1-stroke cursive characters while keeping DoS caps', () => {
    expect(MAX_STROKES).toBe(96);
    expect(MAX_STROKE_POINTS).toBe(4096);
    expect(MAX_TOTAL_POINTS).toBe(24000);
    expect(MAX_TOTAL_INK).toBe(160000);

    const makeComplexHanzi = (count: number, ptsPerStroke = 8): Stroke[] => {
      const cols = Math.ceil(Math.sqrt(count));
      const rows = Math.ceil(count / cols);
      const cellW = 740 / cols;
      const cellH = 740 / rows;
      return Array.from({ length: count }, (_, idx): Stroke => {
        const c = idx % cols, r = Math.floor(idx / cols);
        const x0 = 130 + c * cellW + 4, y0 = 130 + r * cellH + 4;
        const w = Math.max(24, cellW - 8), h = Math.max(24, cellH - 8);
        const kind = idx % 4;
        if (kind === 0) {
          return Array.from({ length: ptsPerStroke }, (_, p): Point => [x0 + (w * p) / (ptsPerStroke - 1), y0 + h * 0.5]);
        }
        if (kind === 1) {
          return Array.from({ length: ptsPerStroke }, (_, p): Point => [x0 + w * 0.5, y0 + (h * p) / (ptsPerStroke - 1)]);
        }
        if (kind === 2) {
          return [[x0, y0], [x0 + w, y0], [x0 + w, y0 + h]];
        }
        return [[x0 + w * 0.1, y0 + h * 0.1], [x0 + w * 0.9, y0 + h * 0.9]];
      });
    };

    for (const k of [54, 58, 84]) {
      const glyph = makeComplexHanzi(k, k === 84 ? 60 : 20);
      expect(validateStrokes(glyph)).toEqual({ ok: true });
      expect(checkIsScribble(glyph)).toBe(false);
    }

    // 1-stroke 1,200-pt continuous cursive stroke & 4,096-pt dense spiral validate cleanly and simplify without stack overflow
    const cursive1200: Stroke = Array.from({ length: 1200 }, (_, i): Point => {
      const row = Math.floor(i / 60), col = i % 60;
      const x = row % 2 === 0 ? 150 + col * 11 : 810 - col * 11;
      const y = 150 + (i / 1199) * 700 + Math.sin(i * 0.2) * 8;
      return [x, y];
    });
    expect(validateStrokes([cursive1200])).toEqual({ ok: true });
    const spiral4096 = sampleSpiral(500, 500, 40, 360, 12, 342).slice(0, 4096);
    expect(spiral4096).toHaveLength(4096);
    expect(validateStrokes([spiral4096])).toEqual({ ok: true });
    const simp4096 = simplify(spiral4096, 1.6);
    expect(simp4096[0]).toEqual(spiral4096[0]);
    expect(simp4096[simp4096.length - 1]).toEqual(spiral4096[spiral4096.length - 1]);

    // DoS caps remain enforced cleanly above 96 strokes / 4096 pts per stroke / 24000 total points / 160000 ink
    expect(validateStrokes(makeComplexHanzi(97, 2))).toEqual({ ok: false, reason: 'Draw between 1 and 96 strokes.' });
    const tooManySingleStrokePoints: Stroke[] = [
      Array.from({ length: 4097 }, (_, p): Point => [150 + (p % 700), 150 + Math.floor(p / 700) * 80]),
    ];
    expect(validateStrokes(tooManySingleStrokePoints)).toEqual({ ok: false, reason: 'Invalid stroke geometry.' });
    const tooManyPoints: Stroke[] = Array.from({ length: 7 }, (_, i): Stroke =>
      Array.from({ length: 3500 }, (_, p): Point => [150 + (p % 700), 150 + i * 90 + (p % 2)])
    );
    expect(validateStrokes(tooManyPoints)).toEqual({ ok: false, reason: 'Too many stroke points.' });
    const tooMuchInk: Stroke[] = Array.from({ length: 40 }, (_, i): Stroke =>
      Array.from({ length: 8 }, (_, p): Point => [p % 2 === 0 ? 100 : 900, 100 + (i % 20) * 40])
    );
    expect(validateStrokes(tooMuchInk)).toEqual({ ok: false, reason: 'Too much ink — please draw just the requested character.' });
  });
});
