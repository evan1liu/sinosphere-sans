import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { STROKE_WIDTH, adaptiveStrokeWidth } from '$lib/domain/strokePath';
import {
  GHOST_PROBE_SIZE,
  measureGhostOpticalFit,
  resetGhostOpticalCacheForTest,
} from '$lib/utils/ghostOpticalFit';
import { paintDrawingPad } from '$lib/utils/padPainter';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeGridRgba(w: number, h: number, x0: number, y0: number, x1: number, y1: number, hBars: number, vBars: number) {
  const buf = new Uint8ClampedArray(w * h * 4);
  const paint = (x: number, y: number, a = 255) => {
    if (x < 0 || x >= w || y < 0 || y >= h) return;
    buf[(y * w + x) * 4 + 3] = a;
  };
  const gw = x1 - x0;
  const gh = y1 - y0;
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

describe('freeform single-character draw pads (off-by-default trace guide + preserved R430 thinning)', () => {
  const prevDoc = (globalThis as { document?: unknown }).document;

  afterEach(() => {
    resetGhostOpticalCacheForTest();
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
  });

  it('omits the ghost watermark when paintDrawingPad showGhost=false while preserving R430 stroke-1 optical thinning', () => {
    const S = GHOST_PROBE_SIZE;
    const biangBuf = makeGridRgba(S, S, 68, 60, 188, 176, 11, 9);
    const probeCtx = {
      fillStyle: '', textAlign: 'left', textBaseline: 'alphabetic', font: '',
      clearRect() {},
      fillText() {},
      getImageData: () => ({ data: biangBuf }),
    };
    (globalThis as { document?: unknown }).document = {
      createElement: () => ({ width: 0, height: 0, getContext: () => probeCtx }),
    };

    let fillTextCalls = 0;
    let strokeLw = 0;
    const padCtx = {
      fillStyle: '', strokeStyle: '', lineWidth: 0, lineCap: 'butt', lineJoin: 'miter',
      textAlign: 'left', textBaseline: 'alphabetic', font: '',
      save() {}, restore() {}, setTransform() {}, fillRect() {}, strokeRect() {},
      setLineDash() {}, beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, arc() {}, fill() {},
      fillText() { fillTextCalls += 1; },
      stroke() { strokeLw = this.lineWidth; },
    };
    const padCanvas = { width: 0, height: 0, clientWidth: 333, getContext: () => padCtx } as unknown as HTMLCanvasElement;

    const fit = measureGhostOpticalFit('𰻞');
    expect(fit.estimatedStrokeCount).toBeGreaterThanOrEqual(56);

    // Freeform default (showGhost=false): zero ghost fillText, full R430 stroke-1 thinning on 𰻞
    paintDrawingPad(padCanvas, 333, '𰻞', [[[200, 200], [800, 200]]], null, 0, false, false);
    const expectedLw = (adaptiveStrokeWidth(STROKE_WIDTH.STANDARD, fit.estimatedStrokeCount) / 1000) * 333;
    expect(fillTextCalls).toBe(0);
    expect(strokeLw).toBeCloseTo(expectedLw, 4);
    expect(strokeLw).toBeLessThanOrEqual((STROKE_WIDTH.STANDARD / 1000) * 333 * 0.48);

    // Explicit opt-in (showGhost=true): renders ghost watermark with identical stroke-1 thickness
    paintDrawingPad(padCanvas, 333, '𰻞', [[[200, 200], [800, 200]]], null, 0, false, true);
    expect(fillTextCalls).toBe(1);
    expect(strokeLw).toBeCloseTo(expectedLw, 4);

    // Default parameter remains true so existing callers stay backward-compatible
    paintDrawingPad(padCanvas, 333, '𰻞', [[[200, 200], [800, 200]]], null, 0, false);
    expect(fillTextCalls).toBe(2);
  });

  it('defaults SessionDrawPad and QuickDrawGlyphModal to freeform (showTraceGuide=false) with enlarged prompt and quiet guide toggle', () => {
    const glyphSvgSrc = fs.readFileSync(path.join(ROOT, 'src/lib/components/GlyphSvg.svelte'), 'utf8');
    expect(glyphSvgSrc).toContain('showGhost?: boolean');
    expect(glyphSvgSrc).toContain('showGhost = true');
    expect(glyphSvgSrc).toContain('measureGhostOpticalFit(ghostChar, ghostFontFamily)');
    expect(glyphSvgSrc).toContain('ghostFit?.estimatedStrokeCount ?? 0');
    expect(glyphSvgSrc).toContain('{#if ghostChar && ghostFit && showGhost}');

    const sessionSrc = fs.readFileSync(path.join(ROOT, 'src/lib/components/SessionDrawPad.svelte'), 'utf8');
    expect(sessionSrc).toContain('let showTraceGuide = $state(false);');
    expect(sessionSrc).toMatch(/syncedStepKey = key;\s*showTraceGuide = false;/);
    expect(sessionSrc).toContain('showGrid="tian"');
    expect(sessionSrc).toContain('ghostChar={glyph.char}');
    expect(sessionSrc).toContain('showGhost={showTraceGuide}');
    expect(sessionSrc).toContain('class="session-prompt-char"');
    expect(sessionSrc).toContain('aria-pressed={showTraceGuide}');
    expect(sessionSrc).toContain('aria-label="Trace guide"');
    expect(sessionSrc).toContain("showTraceGuide ? 'eye' : 'eye-off'");

    const quickSrc = fs.readFileSync(path.join(ROOT, 'src/lib/components/QuickDrawGlyphModal.svelte'), 'utf8');
    expect(quickSrc).toContain('let showTraceGuide = $state(false);');
    expect(quickSrc).toMatch(/void glyphMeta\.id;\s*showTraceGuide = false;/);
    expect(quickSrc).toContain('void showTraceGuide;');
    expect(quickSrc).toMatch(/paintDrawingPad\([^)]*appState\.isDark,\s*showTraceGuide\)/);
    expect(quickSrc).toContain('aria-pressed={showTraceGuide}');
    expect(quickSrc).toContain('aria-label="Trace guide"');
    expect(quickSrc).toContain("showTraceGuide ? 'eye' : 'eye-off'");

    const indexCss = fs.readFileSync(path.join(ROOT, 'src/lib/styles/index.css'), 'utf8');
    expect(indexCss).toMatch(/\.session-prompt-char\s*\{[^}]*font-size:\s*38px[^}]*line-height:\s*1\.05/);
    expect(indexCss).toContain('.trace-guide-toggle');

    const quickCss = fs.readFileSync(path.join(ROOT, 'src/lib/styles/quickDraw.css'), 'utf8');
    expect(quickCss).toMatch(/\.quick-draw-char\s*\{[^}]*font-size:\s*36px[^}]*line-height:\s*1\.05/);
    expect(quickCss).toMatch(/\.quick-draw-tools\s*\{[^}]*grid-template-columns:\s*1fr 1fr auto/);
  });

  it('compiles GlyphSvg, SessionDrawPad, QuickDrawGlyphModal, and Icon cleanly for SSR and client with zero warnings', () => {
    const components = [
      'src/lib/components/GlyphSvg.svelte',
      'src/lib/components/SessionDrawPad.svelte',
      'src/lib/components/QuickDrawGlyphModal.svelte',
      'src/lib/components/Icon.svelte',
    ];
    for (const rel of components) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      for (const target of ['server', 'client'] as const) {
        const res = compile(src, { filename: path.basename(rel), generate: target });
        expect(res.warnings, `${rel} (${target}) warnings`).toEqual([]);
      }
    }
  });
});
