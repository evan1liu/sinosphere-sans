import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { DEFAULT_HALF_WIDTH, buildTrueTypeFont, expandGlyphStrokes } from '$lib/domain/fontBuilder';
import { calcTableChecksum } from '$lib/domain/sfntTables';
import { STROKE_WIDTH, adaptiveStrokeWidth } from '$lib/domain/strokePath';
import { CATALOG_BY_CHAR } from '$lib/server/catalog';
import { getDictionary } from '$lib/server/i18n';
import { paintDrawingPad } from '$lib/utils/padPainter';
import { renderSessionCardBlob } from '$lib/utils/sessionCardPng';
import type { Stroke } from '$lib/types';

function makeStrokes(count: number, includeDot = false): Stroke[] {
  return Array.from({ length: count }, (_, i) => {
    if (includeDot && i === count - 1) return [[500, 500]];
    const x0 = 110 + (i % 6) * 135;
    const y0 = 110 + Math.floor(i / 6) * 78;
    return [[x0, y0], [x0 + 100, y0 + 18]];
  });
}

describe('adaptiveStrokeWidth smooth single-continuum S-taper density curve', () => {
  it('keeps everyday 1–23 stroke glyphs cohesive around k=10 (1.00x), has smooth derivative across k=9..12, and S-tapers ultra-dense glyphs down to 0.32x floor', () => {
    for (const base of [STROKE_WIDTH.STANDARD, STROKE_WIDTH.COMPACT, STROKE_WIDTH.SMALL, DEFAULT_HALF_WIDTH, 9.8]) {
      expect(adaptiveStrokeWidth(base, 10)).toBe(base);
      for (const bad of [-3, 0, Number.NaN]) expect(adaptiveStrokeWidth(base, bad)).toBe(base);
    }
    expect(adaptiveStrokeWidth(0, 56)).toBe(0);

    const anchors: ReadonlyArray<readonly [number, number]> = [
      [1, 1.09], [2, 1.08], [4, 1.06], [7, 1.03], [10, 1.0],
      [13, 0.97], [17, 0.93], [18, 0.92], [20, 0.90], [22, 0.88], [23, 0.87],
      [29, 0.79], [36, 0.695], [48, 0.54], [56, 0.46], [58, 0.44], [64, 0.39], [72, 0.33], [84, 0.32],
    ];
    for (const [k, approx] of anchors) {
      const ratio = adaptiveStrokeWidth(100, k) / 100;
      expect(ratio).toBeCloseTo(approx, 2);
      expect(ratio).toBeGreaterThanOrEqual(0.32);
    }

    // Everyday cohesive anchors vs ultra-dense S-taper separation
    expect(adaptiveStrokeWidth(100, 20) / 100).toBeGreaterThanOrEqual(0.88);
    expect(adaptiveStrokeWidth(100, 23) / 100).toBeGreaterThanOrEqual(0.85);
    expect(adaptiveStrokeWidth(100, 56) / 100).toBeLessThanOrEqual(0.48);
    expect(adaptiveStrokeWidth(100, 64) / 100).toBeLessThanOrEqual(0.42);

    // Smooth derivative across k=9..12 (zero piecewise kink at k=10)
    const step = (k: number) => adaptiveStrokeWidth(100, k - 1) - adaptiveStrokeWidth(100, k);
    const [d9, d10, d11, d12] = [step(9), step(10), step(11), step(12)];
    for (const d of [d9, d10, d11, d12]) expect(d).toBeGreaterThan(0);
    expect(Math.abs(d9 - d10)).toBeLessThan(0.01);
    expect(Math.abs(d11 - d10)).toBeLessThan(0.01);
    expect(Math.abs(d12 - d11)).toBeLessThan(0.02);
    expect(d11 / d10).toBeGreaterThan(0.98);
    expect(d11 / d10).toBeLessThan(1.02);

    let prev = adaptiveStrokeWidth(STROKE_WIDTH.STANDARD, 1);
    for (let k = 2; k <= 200; k++) {
      const cur = adaptiveStrokeWidth(STROKE_WIDTH.STANDARD, k);
      expect(cur).toBeLessThanOrEqual(prev);
      if (k <= 74) expect(cur).toBeLessThan(prev);
      expect(cur).toBeGreaterThanOrEqual(STROKE_WIDTH.STANDARD * 0.32 - 1e-9);
      prev = cur;
    }
    expect(adaptiveStrokeWidth(STROKE_WIDTH.STANDARD, 73) / STROKE_WIDTH.STANDARD).toBeGreaterThan(0.32);
    for (const k of [74, 84, 140, 200, 500]) {
      expect(adaptiveStrokeWidth(STROKE_WIDTH.STANDARD, k)).toBeCloseTo(STROKE_WIDTH.STANDARD * 0.32, 6);
    }
  });

  it('thickens sparse and thins dense .ttf outlines while preserving valid SFNT checksums', () => {
    const vert: Stroke = [[500, 100], [500, 900]];
    const widthOf = (c: Stroke) => Math.max(...c.map((p) => p[0])) - Math.min(...c.map((p) => p[0]));

    const w2 = widthOf(expandGlyphStrokes([vert, ...makeStrokes(1)], DEFAULT_HALF_WIDTH)[0]);
    const w10 = widthOf(expandGlyphStrokes([vert, ...makeStrokes(9)], DEFAULT_HALF_WIDTH)[0]);
    const w56 = widthOf(expandGlyphStrokes([vert, ...makeStrokes(55)], DEFAULT_HALF_WIDTH)[0]);
    const w58 = widthOf(expandGlyphStrokes([vert, ...makeStrokes(57)], DEFAULT_HALF_WIDTH)[0]);

    expect(w10).toBe(DEFAULT_HALF_WIDTH * 2);
    expect(w2).toBeGreaterThan(w10);
    expect(w56).toBeLessThanOrEqual(w10 * 0.48);
    expect(w58).toBeLessThan(w10 * 0.48);
    expect(w58).toBeGreaterThanOrEqual(Math.floor(DEFAULT_HALF_WIDTH * 2 * 0.32));

    const ttf = buildTrueTypeFont(
      [
        { char: '人', strokes: makeStrokes(2) },
        { char: '愛', strokes: makeStrokes(13) },
        { char: '𰻞', codepoint: 0x30ede, strokes: makeStrokes(58) },
      ],
      { timestamp: 1735689600000 }
    );
    expect(ttf.byteLength % 4).toBe(0);
    expect(calcTableChecksum(ttf)).toBe(0xb1b0afba);
  });

  it('compiles GlyphSvg cleanly and wires adaptiveStrokeWidth + expectedStrokeCount across drawn, active, ghost, and badge elements', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const svgSrc = fs.readFileSync(path.join(root, 'src/lib/components/GlyphSvg.svelte'), 'utf8');
    const compiled = compile(svgSrc, { filename: 'GlyphSvg.svelte', generate: 'server' });
    expect(compiled.warnings).toEqual([]);
    expect(compiled.js.code).toContain('adaptiveStrokeWidth');
    expect(svgSrc).toContain('adaptiveStrokeWidth(strokeWidth, densityStrokeCount)');
    expect(svgSrc).toContain('stroke-width={effectiveStrokeWidth * 0.72}');
    expect(svgSrc).toContain('stroke-width={isActive ? effectiveStrokeWidth * 1.18 : effectiveStrokeWidth}');
    expect(svgSrc).toContain('expectedStrokeCount');

    // Verify all drawing pads & streaming font builder wire into the single shared adaptive pipeline
    const sessionPadSrc = fs.readFileSync(path.join(root, 'src/lib/components/SessionDrawPad.svelte'), 'utf8');
    const quickDrawSrc = fs.readFileSync(path.join(root, 'src/lib/components/QuickDrawGlyphModal.svelte'), 'utf8');
    const streamingFontSrc = fs.readFileSync(path.join(root, 'src/lib/server/streamingFontPart.ts'), 'utf8');
    expect(sessionPadSrc).toContain('expectedStrokeCount');
    expect(quickDrawSrc).toContain('expectedStrokeCount');
    expect(streamingFontSrc).toContain('expandGlyphStrokes');
  });

  it('adapts stroke width in paintDrawingPad across sparse, dense, compact canvases, and expectedStrokeCount', () => {
    const paint = (cssSize: number, count: number, expected = 0) => {
      let lw = 0;
      let dotR = 0;
      const mockCtx = {
        fillStyle: '', strokeStyle: '', lineWidth: 0, lineCap: 'butt', lineJoin: 'miter',
        textAlign: 'left', textBaseline: 'alphabetic', font: '',
        save() {}, restore() {}, setTransform() {}, fillRect() {}, strokeRect() {},
        setLineDash() {}, beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, fillText() {},
        arc(_x: number, _y: number, r: number) { dotR = r; },
        fill() {},
        stroke() { lw = this.lineWidth; },
      };
      const canvas = { width: 0, height: 0, clientWidth: cssSize, getContext: () => mockCtx } as unknown as HTMLCanvasElement;
      paintDrawingPad(canvas, cssSize, '𰻞', makeStrokes(count, true), null, expected);
      return { lw, dotR };
    };

    const m2 = paint(333, 2);
    const m10 = paint(333, 10);
    const m56 = paint(333, 56);
    const m58 = paint(333, 58);
    const firstOf56 = paint(333, 1, 56);
    const compact58 = paint(150, 58);
    const compact84 = paint(150, 84);

    expect(m2.lw).toBeGreaterThan(m10.lw);
    expect(m10.lw).toBeCloseTo((STROKE_WIDTH.STANDARD / 1000) * 333, 4);
    expect(m56.lw).toBeCloseTo((adaptiveStrokeWidth(STROKE_WIDTH.STANDARD, 56) / 1000) * 333, 4);
    expect(m56.lw).toBeLessThan(6.5);
    expect(m58.lw).toBeCloseTo((adaptiveStrokeWidth(STROKE_WIDTH.STANDARD, 58) / 1000) * 333, 4);
    expect(m56.dotR).toBeCloseTo(m56.lw / 2, 4);
    expect(firstOf56.dotR).toBeCloseTo(m56.lw / 2, 4);
    // Compact 150px canvas: 58-stroke (~2.69px) and 84-stroke (~1.97px) must not clamp up to old 2.5px/5px floors
    expect(compact58.lw).toBeCloseTo((adaptiveStrokeWidth(STROKE_WIDTH.STANDARD, 58) / 1000) * 150, 4);
    expect(compact84.lw).toBeCloseTo((adaptiveStrokeWidth(STROKE_WIDTH.STANDARD, 84) / 1000) * 150, 4);
    expect(compact84.lw).toBeLessThan(2.2);
    expect(compact84.lw).toBeGreaterThan(1.5);
  });

  it('adapts cell lineWidth and dot radii in renderSessionCardBlob PNG export', async () => {
    const widths: number[] = [];
    const radii: number[] = [];
    const mockCtx = {
      strokeStyle: '', fillStyle: '', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter',
      font: '', textAlign: 'left', textBaseline: 'alphabetic',
      save() {}, restore() {}, setLineDash() {}, fillRect() {}, beginPath() {}, closePath() {},
      moveTo() {}, lineTo() {}, quadraticCurveTo() {}, arcTo() {}, fill() {}, fillText() {},
      arc(_x: number, _y: number, r: number) { radii.push(r); },
      stroke() {
        if (this.strokeStyle === '#161614' || this.strokeStyle.startsWith('rgb(')) widths.push(this.lineWidth);
      },
      measureText(text: string) { return { width: String(text).length * 14 }; },
    };
    const prevDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      createElement: () => ({
        width: 0, height: 0, getContext: () => mockCtx,
        toBlob: (cb: (b: { type: string; size: number }) => void, mime: string) => cb({ type: mime, size: 512 }),
      }),
    };
    try {
      const m1 = CATALOG_BY_CHAR['人'] || CATALOG_BY_CHAR['一']!;
      const m2 = CATALOG_BY_CHAR['線']!;
      const m3 = CATALOG_BY_CHAR['龍'] || CATALOG_BY_CHAR['線']!;
      await renderSessionCardBlob({
        originId: 'tw', nickname: '', dict: getDictionary('en'),
        items: [
          { glyphId: m1.id, meta: m1, strokes: makeStrokes(2, true) },
          { glyphId: m2.id, meta: m2, strokes: makeStrokes(10, true) },
          { glyphId: m3.id, meta: m3, strokes: makeStrokes(58, true) },
        ],
      });
      expect(widths[0]).toBeCloseTo(adaptiveStrokeWidth(9.8, 2), 5);
      expect(widths[1]).toBeCloseTo(9.8, 5);
      expect(widths[widths.length - 1]).toBeCloseTo(adaptiveStrokeWidth(9.8, 58), 5);
      expect(radii[0]).toBeCloseTo(adaptiveStrokeWidth(9.8, 2) / 2, 5);
      expect(radii[1]).toBeCloseTo(9.8 / 2, 5);
      expect(radii[2]).toBeCloseTo(adaptiveStrokeWidth(9.8, 58) / 2, 5);
    } finally {
      if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
      else (globalThis as { document?: unknown }).document = prevDoc;
    }
  });
});
