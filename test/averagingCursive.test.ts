import { describe, expect, it } from 'vitest';
import {
  ALGO_VERSION, POINTS, applyDrawingToGlyph, recomputeGlyphFromDrawings, resample,
  shapeSimilarity, strokeLength, type GlyphState, type RawDrawingRecord,
} from '$lib/domain/averaging';
import { pointGap } from '$lib/domain/averagingAlign';
import { applyDrawingToGlyphFast, recomputeGlyphFromDrawingsFast } from '$lib/server/wasmCore';
import type { Point, Stroke } from '$lib/types';

const emptyState = (glyphId: string, char: string): GlyphState => ({
  glyphId, char, drawingCount: 0, strokeCount: 0, dominantGroupKey: null, groups: {}, meanStrokes: [],
  consensusOrder: [], dominantShare: 100, orderVariants: {}, orderTimeline: [], algoVersion: ALGO_VERSION, updatedAt: null,
});

const jitter = (strokes: Stroke[], dx: number, dy: number): Stroke[] =>
  strokes.map((s) => s.map(([x, y]): Point => [x + dx, y + dy]));

function maxStrokesError(a: ReadonlyArray<Stroke>, b: ReadonlyArray<Stroke>): number {
  expect(b.length).toBe(a.length);
  let err = 0;
  for (let s = 0; s < a.length; s++) {
    expect(b[s].length, `stroke ${s}`).toBe(a[s].length);
    for (let i = 0; i < a[s].length; i++) err = Math.max(err, Math.abs(a[s][i][0] - b[s][i][0]), Math.abs(a[s][i][1] - b[s][i][1]));
  }
  return err;
}

describe('stroke-count-agnostic continuous cursive & split-stroke fusion (TS + Rust WASM parity)', () => {
  it('fuses 2-stroke & 1-stroke full-character cursive 口 (including >1000-pt stroke) into 3-stroke 口 with true democratic pull', () => {
    const KOU_3: Stroke[] = [
      [[200, 200], [200, 800]],
      [[200, 200], [800, 200], [800, 800]],
      [[200, 800], [800, 800]],
    ];
    // Curved 2-stroke cursive 口 that pulls bottom corner noticeably inward/rounded
    const KOU_2_CURSIVE: Stroke[] = [
      [[200, 200], [200, 740], [260, 790], [780, 780]],
      [[210, 205], [790, 210], [790, 770]],
    ];
    // Dense 1-stroke full-character cursive loop 口 with 1200 points (verifying #3113 4096-pt cap + iterative simplify)
    const loopWaypoints: Stroke = [
      [210, 210], [210, 760], [260, 790], [760, 790], [795, 750], [795, 220], [750, 205], [220, 205],
    ];
    const KOU_1_DENSE: Stroke[] = [resample(loopWaypoints, 1200)];

    const printOnly: RawDrawingRecord[] = Array.from({ length: 10 }, (_, i) => ({
      strokes: jitter(KOU_3, ((i % 3) - 1) * 4, ((i % 2) - 0.5) * 4),
      region: 'tw',
      createdAt: `2026-12-26T00:${String(i).padStart(2, '0')}:00Z`,
    }));
    const withCursive: RawDrawingRecord[] = [
      ...printOnly,
      ...Array.from({ length: 6 }, (_, i) => ({
        strokes: jitter(KOU_2_CURSIVE, (i % 3) * 3 - 3, (i % 2) * 3),
        region: 'jp',
        createdAt: `2026-12-26T01:${String(i).padStart(2, '0')}:00Z`,
      })),
      ...Array.from({ length: 3 }, (_, i) => ({
        strokes: jitter(KOU_1_DENSE, i * 2 - 2, i * 2 - 2),
        region: 'cn',
        createdAt: `2026-12-26T02:${String(i).padStart(2, '0')}:00Z`,
      })),
    ];

    const baseOut = recomputeGlyphFromDrawings({ id: 'U+53E3', char: '口' }, printOnly);
    const tsOut = recomputeGlyphFromDrawings({ id: 'U+53E3', char: '口' }, withCursive);
    const wasmOut = recomputeGlyphFromDrawingsFast({ id: 'U+53E3', char: '口' }, withCursive);

    expect(tsOut.strokeCount).toBe(3);
    expect(tsOut.recomputeStats.inlierCount).toBe(10);
    expect(tsOut.recomputeStats.crossStrokeFusedCount).toBe(9);
    expect(tsOut.recomputeStats.otherStrokeCountDropped).toBe(0);
    expect(tsOut.recomputeStats.outliersRemoved).toBe(0);
    expect(shapeSimilarity(tsOut.meanStrokes, KOU_3)).toBeGreaterThan(0.92);

    // Cursive shifted the bottom stroke cleanly toward KOU_2_CURSIVE / KOU_1_DENSE (genuine geometric pull!)
    const baseBot = resample(baseOut.meanStrokes[2], POINTS);
    const fusedBot = resample(tsOut.meanStrokes[2], POINTS);
    expect(pointGap(baseBot, fusedBot) / POINTS).toBeGreaterThan(3);

    // Exact TS <-> Rust WASM parity
    expect(wasmOut.recomputeStats).toEqual(tsOut.recomputeStats);
    expect(maxStrokesError(tsOut.meanStrokes, wasmOut.meanStrokes)).toBeLessThanOrEqual(0.1);
  });

  it('fuses 4-stroke print ㅂ (3-way split chain) into 2-stroke cursive ㅂ majority symmetrically in batch & live paths', () => {
    // 2-stroke cursive ㅂ: rounded U-bowl + middle bar
    const BIEUP_2_U: Stroke[] = [
      [[200, 180], [200, 740], [310, 835], [690, 835], [800, 740], [800, 180]],
      [[210, 490], [790, 490]],
    ];
    // 4-stroke crisp square print ㅂ (right leg drawn top-down opposite to U-bowl!)
    const BIEUP_4_SQ: Stroke[] = [
      [[200, 180], [200, 810]],
      [[800, 180], [800, 810]],
      [[200, 490], [800, 490]],
      [[200, 810], [800, 810]],
    ];

    const records: RawDrawingRecord[] = [
      ...Array.from({ length: 8 }, (_, i) => ({
        strokes: jitter(BIEUP_2_U, (i % 3) * 4 - 4, (i % 2) * 4 - 2),
        region: 'kr',
        createdAt: `2026-12-26T03:${String(i).padStart(2, '0')}:00Z`,
      })),
      ...Array.from({ length: 6 }, (_, i) => ({
        strokes: jitter(BIEUP_4_SQ, (i % 3) * 4 - 4, (i % 2) * 4 - 2),
        region: 'kr',
        createdAt: `2026-12-26T04:${String(i).padStart(2, '0')}:00Z`,
      })),
    ];

    const cursiveOnly = recomputeGlyphFromDrawings({ id: 'U+3142', char: 'ㅂ' }, records.slice(0, 8));
    const tsOut = recomputeGlyphFromDrawings({ id: 'U+3142', char: 'ㅂ' }, records);
    const wasmOut = recomputeGlyphFromDrawingsFast({ id: 'U+3142', char: 'ㅂ' }, records);

    expect(tsOut.strokeCount).toBe(2);
    expect(tsOut.recomputeStats.inlierCount).toBe(8);
    expect(tsOut.recomputeStats.crossStrokeFusedCount).toBe(6);
    expect(wasmOut.recomputeStats).toEqual(tsOut.recomputeStats);
    expect(maxStrokesError(tsOut.meanStrokes, wasmOut.meanStrokes)).toBeLessThanOrEqual(0.1);

    // 4-stroke square print pulled the rounded 2-stroke U-bowl cleanly toward crisp corners!
    const baseU = resample(cursiveOnly.meanStrokes[0], POINTS);
    const fusedU = resample(tsOut.meanStrokes[0], POINTS);
    expect(pointGap(baseU, fusedU) / POINTS).toBeGreaterThan(5);
    expect(strokeLength(tsOut.meanStrokes[0])).toBeGreaterThan(1500);

    // Live incremental parity across mixed 2-stroke + 4-stroke submissions
    let tsLive = emptyState('U+3142', 'ㅂ'), wasmLive = emptyState('U+3142', 'ㅂ');
    for (const r of records) {
      const a = applyDrawingToGlyph(tsLive, r.strokes, { region: r.region, nowIso: r.createdAt! });
      const b = applyDrawingToGlyphFast(wasmLive, r.strokes, { region: r.region, nowIso: r.createdAt! });
      expect(a.accepted && b.accepted).toBe(true);
      if (a.accepted && b.accepted) {
        expect(maxStrokesError(a.state.meanStrokes, b.state.meanStrokes)).toBeLessThanOrEqual(0.1);
        tsLive = a.state; wasmLive = b.state;
      }
    }
    expect(tsLive.strokeCount).toBe(2);
    expect(tsLive.groups['2']?.count).toBe(8);
    expect(tsLive.groups['4']?.count).toBe(6);
  });

  it('rejects scribbles, wrong characters, and 88-stroke fragmented stipples from cross-stroke fusion', () => {
    const SHUI_4: Stroke[] = [
      [[500, 150], [500, 840], [390, 740]],
      [[190, 400], [380, 400], [180, 740]],
      [[780, 310], [570, 470]],
      [[510, 430], [830, 790]],
    ];
    const WILD_ZIGZAG: Stroke[] = [
      [[150, 150], [850, 210], [150, 320], [850, 390], [150, 500], [850, 580], [150, 700], [850, 810]],
    ];
    const WRONG_CHAR_YI: Stroke[] = [[[150, 500], [850, 500]]];
    const STIPPLE_40: Stroke[] = Array.from({ length: 40 }, (_, i): Stroke => [
      [180 + (i % 8) * 90, 180 + Math.floor(i / 8) * 140],
      [215 + (i % 8) * 90, 215 + Math.floor(i / 8) * 140],
    ]);

    const cleanOnly = Array.from({ length: 6 }, (_, i): RawDrawingRecord => ({
      strokes: jitter(SHUI_4, (i % 3) * 4 - 4, (i % 2) * 4 - 2),
      region: 'tw',
      createdAt: `2026-12-26T05:0${i}:00Z`,
    }));
    const withJunk: RawDrawingRecord[] = [
      ...cleanOnly,
      { strokes: WILD_ZIGZAG, region: 'other', createdAt: '2026-12-26T05:10:00Z' },
      { strokes: WRONG_CHAR_YI, region: 'other', createdAt: '2026-12-26T05:11:00Z' },
      { strokes: STIPPLE_40, region: 'other', createdAt: '2026-12-26T05:12:00Z' },
    ];

    const base = recomputeGlyphFromDrawings({ id: 'U+6C34', char: '水' }, cleanOnly);
    const tsOut = recomputeGlyphFromDrawings({ id: 'U+6C34', char: '水' }, withJunk);
    const wasmOut = recomputeGlyphFromDrawingsFast({ id: 'U+6C34', char: '水' }, withJunk);

    expect(tsOut.recomputeStats.crossStrokeFusedCount).toBe(0);
    expect(tsOut.recomputeStats.outliersRemoved).toBe(3);
    expect(tsOut.meanStrokes).toEqual(base.meanStrokes);
    expect(wasmOut.recomputeStats).toEqual(tsOut.recomputeStats);
    expect(maxStrokesError(tsOut.meanStrokes, wasmOut.meanStrokes)).toBeLessThanOrEqual(0.1);
  });
});
