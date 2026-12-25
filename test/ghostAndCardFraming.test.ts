import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { STROKE_WIDTH, adaptiveStrokeWidth } from '$lib/domain/strokePath';
import {
  CARD_DEFAULT_VIEWBOX_SIZE, CARD_MIN_VIEWBOX_SIZE, GHOST_BASE_FONT_RATIO,
  GHOST_MAX_SCALE, GHOST_MIN_SCALE, GHOST_PROBE_SIZE, GHOST_TARGET_INK_RATIO,
  computeGhostOpticalFit, computeStrokeCardFrame, estimateStrokeCountFromCrossings,
  invalidateGhostOpticalCache, measureGhostOpticalFit, resetGhostOpticalCacheForTest,
  resolveGhostFontFamily, scanInkMetricsFromRgba,
} from '$lib/utils/ghostOpticalFit';
import { paintDrawingPad } from '$lib/utils/padPainter';
import type { Stroke } from '$lib/types';

function makeGridRgba(w: number, h: number, x0: number, y0: number, x1: number, y1: number, hBars: number, vBars: number) {
  const buf = new Uint8ClampedArray(w * h * 4);
  const paint = (x: number, y: number, a = 255) => {
    if (x < 0 || x >= w || y < 0 || y >= h) return;
    buf[(y * w + x) * 4 + 3] = a;
  };
  const gw = x1 - x0, gh = y1 - y0;
  for (let i = 0; i < hBars; i++) {
    const cy = Math.round(y0 + (hBars === 1 ? gh / 2 : (i / (hBars - 1)) * (gh - 2)));
    for (let x = x0; x < x1; x++) { paint(x, cy); paint(x, cy + 1); }
  }
  for (let i = 0; i < vBars; i++) {
    const cx = Math.round(x0 + (vBars === 1 ? gw / 2 : (i / (vBars - 1)) * (gw - 2)));
    for (let y = y0; y < y1; y++) { paint(cx, y); paint(cx + 1, y); }
  }
  return buf;
}

describe('ghostOpticalFit & card framing', () => {
  const prevDoc = (globalThis as { document?: unknown }).document;
  afterEach(() => {
    resetGhostOpticalCacheForTest();
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
  });

  it('auto-fits undersized Small Seal/Tangut em-boxes, preserves 一/丨 aspect ratio, and guards tiny dots', () => {
    const probeEm = 72, originX = 72, originY = 100;

    // Undersized Small Seal / Tangut glyph (ink = 68% of em, shifted slightly up)
    const seal = computeGhostOpticalFit({ ink: { minX: 54, minY: 42, maxX: 90, maxY: 91 }, probeEm, originX, originY });
    expect(seal.measured).toBe(true);
    expect(seal.scale).toBeGreaterThan(1.4);
    expect(seal.scale).toBeLessThanOrEqual(GHOST_MAX_SCALE);
    // Resulting ink height fills ~78% of box and centers dead at 0.50
    const sealInkH = ((91 - 42) / probeEm) * seal.fontSizeRatio;
    const sealInkCy = seal.drawYRatio + (((42 + 91) / 2 - originY) / probeEm) * seal.fontSizeRatio;
    expect(sealInkH).toBeCloseTo(GHOST_TARGET_INK_RATIO, 2);
    expect(sealInkCy).toBeCloseTo(0.5, 3);

    // Very small historical em-box hits MAX_SCALE cap cleanly
    const tinyEm = computeGhostOpticalFit({ ink: { minX: 54, minY: 58, maxX: 90, maxY: 94 }, probeEm, originX, originY });
    expect(tinyEm.scale).toBeCloseTo(GHOST_MAX_SCALE, 5);

    // Oversized overflowing glyph scales DOWN cleanly by max(w, h)
    const huge = computeGhostOpticalFit({ ink: { minX: 20, minY: 6, maxX: 124, maxY: 102 }, probeEm, originX, originY });
    expect(huge.scale).toBeLessThan(1);
    expect(huge.scale).toBeGreaterThanOrEqual(GHOST_MIN_SCALE);
    expect(((124 - 20) / probeEm) * huge.fontSizeRatio).toBeCloseTo(GHOST_TARGET_INK_RATIO, 2);
    expect(((102 - 6) / probeEm) * huge.fontSizeRatio).toBeCloseTo(GHOST_TARGET_INK_RATIO * (96 / 104), 2);

    // Wide single stroke 一 (84% wide, 8% tall): uniform scale keeps natural thin height
    const yi = computeGhostOpticalFit({ ink: { minX: 42, minY: 70, maxX: 102, maxY: 76 }, probeEm, originX, originY });
    expect(yi.fontSizeRatio).toBeCloseTo(GHOST_TARGET_INK_RATIO / (60 / probeEm), 3);
    expect((60 / probeEm) * yi.fontSizeRatio).toBeCloseTo(GHOST_TARGET_INK_RATIO, 2);
    expect((6 / probeEm) * yi.fontSizeRatio).toBeLessThan(0.09);

    // Tiny punctuation dots (、, 。, ·, 丶) with maxExtent < 0.35 stay unscaled (scale === 1)
    for (const span of [10, 16, 22]) {
      const dot = computeGhostOpticalFit({ ink: { minX: 50, minY: 80, maxX: 50 + span, maxY: 80 + span }, probeEm, originX, originY });
      expect(dot.scale).toBe(1);
      expect(dot.fontSizeRatio).toBe(GHOST_BASE_FONT_RATIO);
    }

    // Null/degenerate fallback
    const empty = computeGhostOpticalFit(null);
    expect(empty.measured).toBe(false);
    expect(empty.fontSizeRatio).toBe(GHOST_BASE_FONT_RATIO);
    expect(empty.estimatedStrokeCount).toBe(0);
  });

  it('estimates optical stroke complexity monotonically across sparse, medium, dense, and ultra-dense 2D compound glyphs', () => {
    expect(estimateStrokeCountFromCrossings({ meanH: 1.0, p90H: 1, meanV: 1.0, p90V: 1 })).toBe(1); // 一
    expect(estimateStrokeCountFromCrossings({ meanH: 1.8, p90H: 2, meanV: 1.8, p90V: 2 })).toBe(3); // 口
    const med = estimateStrokeCountFromCrossings({ meanH: 2.9, p90H: 4, meanV: 3.8, p90V: 5.5 }); // 愛/語
    const dense = estimateStrokeCountFromCrossings({ meanH: 3.0, p90H: 4, meanV: 9.0, p90V: 12 }); // ~30-stroke Ext B-J
    const biang = estimateStrokeCountFromCrossings({ meanH: 5.7, p90H: 9, meanV: 6.4, p90V: 11 }); // 𰻞 56-stroke 2D compound
    const ultra = estimateStrokeCountFromCrossings({ meanH: 8.5, p90H: 12, meanV: 11.0, p90V: 14.5 }); // 𱁬
    expect(med).toBeGreaterThanOrEqual(10);
    expect(med).toBeLessThanOrEqual(15);
    expect(dense).toBeGreaterThanOrEqual(26);
    expect(dense).toBeLessThanOrEqual(38);
    expect(biang).toBeGreaterThanOrEqual(52);
    expect(biang).toBeLessThanOrEqual(62);
    expect(ultra).toBeGreaterThanOrEqual(56);
    expect(ultra).toBeLessThanOrEqual(72);

    // End-to-end RGBA scanline test at GHOST_PROBE_SIZE: sparse 1-bar, dense 10x4 grid, ultra-dense 𰻞-like 11x9 grid
    const S = GHOST_PROBE_SIZE;
    const sparseScan = scanInkMetricsFromRgba(makeGridRgba(S, S, 76, 124, 180, 134, 1, 0), S, S);
    const denseScan = scanInkMetricsFromRgba(makeGridRgba(S, S, 72, 64, 184, 178, 10, 4), S, S);
    const biangScan = scanInkMetricsFromRgba(makeGridRgba(S, S, 68, 60, 188, 176, 11, 9), S, S);
    expect(estimateStrokeCountFromCrossings(sparseScan?.crossings)).toBeLessThanOrEqual(2);
    expect(estimateStrokeCountFromCrossings(denseScan?.crossings)).toBeGreaterThanOrEqual(24);
    expect(estimateStrokeCountFromCrossings(biangScan?.crossings)).toBeGreaterThanOrEqual(56);
    expect(estimateStrokeCountFromCrossings(biangScan?.crossings)).toBeLessThanOrEqual(72);
  });

  it('caches offscreen measurements, skips caching blank glyphs, invalidates on font load, and drives Stroke-1 S-taper pen thinning in paintDrawingPad', () => {
    const S = GHOST_PROBE_SIZE;
    let probeDraws = 0;
    let currentBuf = new Uint8ClampedArray(S * S * 4);
    const probeCtx = {
      fillStyle: '', textAlign: 'left', textBaseline: 'alphabetic', font: '',
      clearRect() {},
      fillText() { probeDraws++; },
      getImageData: () => ({ data: currentBuf }),
    };
    (globalThis as { document?: unknown }).document = {
      createElement: () => ({ width: 0, height: 0, getContext: () => probeCtx }),
    };

    // Unloaded/blank glyph is NOT cached
    expect(measureGhostOpticalFit('𠾼').measured).toBe(false);
    expect(probeDraws).toBe(1);

    // Once WOFF2 loads, dense Ext B-J glyph is measured once and cached
    currentBuf = makeGridRgba(S, S, 82, 78, 174, 164, 10, 4);
    const fit1 = measureGhostOpticalFit('𠾼');
    const fit2 = measureGhostOpticalFit('𠾼');
    expect(fit1.measured).toBe(true);
    expect(fit1.scale).toBeGreaterThan(1.3);
    expect(fit1.estimatedStrokeCount).toBeGreaterThanOrEqual(24);
    expect(fit2).toBe(fit1);
    expect(probeDraws).toBe(2);
    expect(resolveGhostFontFamily('𠾼').startsWith('"SinosphereExt"')).toBe(true);
    expect(resolveGhostFontFamily('愛').startsWith('"PingFang TC"')).toBe(true);

    // Invalidation forces fresh probe
    invalidateGhostOpticalCache('𠾼');
    measureGhostOpticalFit('𠾼');
    expect(probeDraws).toBe(3);

    // Stroke 1 on paintDrawingPad with expectedStrokeCount=0 uses ghostEstimatedStrokeCount to thin pen immediately
    let strokeLw = 0, ghostFont = '', ghostBaseline = '';
    const padCtx = {
      fillStyle: '', strokeStyle: '', lineWidth: 0, lineCap: 'butt', lineJoin: 'miter',
      textAlign: 'left', textBaseline: 'alphabetic', font: '',
      save() {}, restore() {}, setTransform() {}, fillRect() {}, strokeRect() {},
      setLineDash() {}, beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, arc() {}, fill() {},
      fillText() { ghostFont = this.font; ghostBaseline = this.textBaseline; },
      stroke() { strokeLw = this.lineWidth; },
    };
    const padCanvas = { width: 0, height: 0, clientWidth: 333, getContext: () => padCtx } as unknown as HTMLCanvasElement;
    paintDrawingPad(padCanvas, 333, '𠾼', [[[200, 200], [800, 200]]], null, 0);
    expect(ghostBaseline).toBe('alphabetic');
    expect(ghostFont).toContain('SinosphereExt');
    expect(strokeLw).toBeCloseTo((adaptiveStrokeWidth(STROKE_WIDTH.STANDARD, fit1.estimatedStrokeCount) / 1000) * 333, 3);
    expect(strokeLw).toBeLessThan((STROKE_WIDTH.STANDARD / 1000) * 333 * 0.85);

    // Ultra-dense 𰻞 (expectedStrokeCount=0): Stroke 1 immediately draws thin (<= 0.48x) on a 333px mobile pad
    currentBuf = makeGridRgba(S, S, 68, 60, 188, 176, 11, 9);
    const fitBiang = measureGhostOpticalFit('𰻞');
    expect(fitBiang.estimatedStrokeCount).toBeGreaterThanOrEqual(56);
    expect(fitBiang.estimatedStrokeCount).toBeLessThanOrEqual(72);
    paintDrawingPad(padCanvas, 333, '𰻞', [[[200, 200], [800, 200]]], null, 0);
    expect(strokeLw).toBeCloseTo((adaptiveStrokeWidth(STROKE_WIDTH.STANDARD, fitBiang.estimatedStrokeCount) / 1000) * 333, 3);
    expect(strokeLw).toBeLessThanOrEqual((STROKE_WIDTH.STANDARD / 1000) * 333 * 0.48);
  });

  it('computes strictly 1:1 tight card viewBoxes without distorting 一/丨, blowing up dots, or clipping 84-stroke glyphs', () => {
    // Standard fitBox [130, 870] glyph
    const std = computeStrokeCardFrame([[[130, 130], [870, 870]]], STROKE_WIDTH.STANDARD);
    expect(std.size).toBeLessThan(860);
    expect(std.size).toBeGreaterThan(820);
    expect(std.x).toBeCloseTo(500 - std.size / 2, 1);

    // Wide 一 stays square & centered
    const yi = computeStrokeCardFrame([[[130, 500], [870, 500]]], adaptiveStrokeWidth(STROKE_WIDTH.STANDARD, 1));
    expect(yi.viewBox.split(' ')[2]).toBe(yi.viewBox.split(' ')[3]);
    expect(yi.x).toBeLessThan(130 - 24);
    expect(yi.x + yi.size).toBeGreaterThan(870 + 24);

    // Averaged / undersized historical drawing tightens cleanly down to floor
    const small = computeStrokeCardFrame([[[240, 260], [760, 740]]], STROKE_WIDTH.STANDARD);
    expect(small.size).toBe(CARD_MIN_VIEWBOX_SIZE);

    // Tiny dot stays at default 840 viewBox (never zoomed in!)
    const dot = computeStrokeCardFrame([[[450, 450], [550, 550]]], adaptiveStrokeWidth(STROKE_WIDTH.STANDARD, 1));
    expect(dot.size).toBe(CARD_DEFAULT_VIEWBOX_SIZE);

    // Dense 84-stroke glyph [130, 870] × [130, 870] never clips
    const denseStrokes: Stroke[] = Array.from({ length: 84 }, (_, i) => {
      const x = 130 + ((i % 7) / 6) * 740;
      return [[x, 130], [x, 870]];
    });
    const dense = computeStrokeCardFrame(denseStrokes, adaptiveStrokeWidth(STROKE_WIDTH.STANDARD, 84));
    expect(dense.x).toBeLessThan(120);
    expect(dense.x + dense.size).toBeGreaterThan(880);
    expect(dense.y).toBeLessThan(120);
    expect(dense.y + dense.size).toBeGreaterThan(880);
  });

  it('compiles GlyphSvg cleanly and keeps MatrixGrid card heights synced with index.css', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const svgSrc = fs.readFileSync(path.join(root, 'src/lib/components/GlyphSvg.svelte'), 'utf8');
    const compiled = compile(svgSrc, { filename: 'GlyphSvg.svelte', generate: 'server' });
    expect(compiled.warnings).toEqual([]);
    expect(svgSrc).toContain('measureGhostOpticalFit');
    expect(svgSrc).toContain('computeStrokeCardViewBox');
    expect(svgSrc).toContain('ghostFit?.estimatedStrokeCount');

    const matrixSrc = fs.readFileSync(path.join(root, 'src/lib/components/MatrixGrid.svelte'), 'utf8');
    const matrixCompiled = compile(matrixSrc, { filename: 'MatrixGrid.svelte', generate: 'server' });
    expect(matrixCompiled.warnings).toEqual([]);
    const cssSrc = fs.readFileSync(path.join(root, 'src/lib/styles/index.css'), 'utf8');
    expect(matrixSrc).toContain('autoFit');

    // Mobile (< 560px) 4-column grid synced between MatrixGrid virtualizer and index.css
    const mobileBranch = matrixSrc.match(/if \(vw < 560\)\s*\{[^}]*\}/)?.[0] ?? '';
    expect(mobileBranch).toContain('cols = 4');
    expect(mobileBranch).toContain('gap = 8');
    expect(mobileBranch).toContain('cardH = 112');
    expect(matrixSrc).toContain('cardH = 126');
    expect(matrixSrc).toContain('cardH = 146');

    const museumGridRule = cssSrc.match(/^\.museum-grid\s*\{[^}]*\}/m)?.[0] ?? '';
    expect(museumGridRule).toContain('repeat(4, minmax(0, 1fr))');
    expect(museumGridRule).toContain('gap: 8px');

    const mCardRule = cssSrc.match(/^\.m-card\s*\{[^}]*\}/m)?.[0] ?? '';
    expect(mCardRule).toContain('height: 112px');
    expect(mCardRule).toContain('padding: 6px 4px 6px');

    const cellFlagsRule = cssSrc.match(/^\.cell-flags\s*\{[^}]*\}/m)?.[0] ?? '';
    expect(cellFlagsRule).toContain('font-size: 9px');
    expect(cellFlagsRule).toContain('white-space: nowrap');
    expect(cellFlagsRule).toContain('overflow: hidden');

    const cellGlyphWrapRule = cssSrc.match(/^\.cell-glyph-wrap\s*\{[^}]*\}/m)?.[0] ?? '';
    expect(cellGlyphWrapRule).toContain('width: 64px');
    expect(cellGlyphWrapRule).toContain('height: 64px');

    const cellGhostRule = cssSrc.match(/^\.cell-ghost-char\s*\{[^}]*\}/m)?.[0] ?? '';
    expect(cellGhostRule).toContain('font-size: 46px');

    // Tablet (560–767px) and desktop (>= 768px) card & glyph sizes remain intact
    expect(cssSrc).toContain('height: 126px');
    expect(cssSrc).toContain('height: 146px');
    expect(cssSrc).toContain('height: 78px');
    expect(cssSrc).toContain('width: 94px');
    expect(cssSrc).toContain('height: 94px');

    // Card drawing counts render in black ink (var(--ink)), never red (var(--seal))
    const cellCountRule = cssSrc.match(/^\.cell-count-bottom\s*\{[^}]*\}/m)?.[0] ?? '';
    expect(cellCountRule).toContain('color: var(--ink)');
    expect(cellCountRule).toContain('font-size: 10.5px');
    expect(cellCountRule).not.toContain('var(--seal)');
    expect(cellCountRule).not.toContain('#b8372c');
  });
});
