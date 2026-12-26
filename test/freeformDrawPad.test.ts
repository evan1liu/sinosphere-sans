import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { STROKE_WIDTH, adaptiveStrokeWidth } from '$lib/domain/strokePath';
import { GHOST_PROBE_SIZE, measureGhostOpticalFit, resetGhostOpticalCacheForTest } from '$lib/utils/ghostOpticalFit';
import { paintDrawingPad } from '$lib/utils/padPainter';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function installBiangProbe(): void {
  const S = GHOST_PROBE_SIZE;
  const buf = new Uint8ClampedArray(S * S * 4);
  const paint = (x: number, y: number) => { if (x >= 0 && x < S && y >= 0 && y < S) buf[(y * S + x) * 4 + 3] = 255; };
  for (let i = 0; i < 11; i++) {
    const cy = Math.round(60 + (i / 10) * 114);
    for (let x = 68; x < 188; x++) { paint(x, cy); paint(x, cy + 1); }
  }
  for (let i = 0; i < 9; i++) {
    const cx = Math.round(68 + (i / 8) * 118);
    for (let y = 60; y < 176; y++) { paint(cx, y); paint(cx + 1, y); }
  }
  const probeCtx = { fillStyle: '', textAlign: 'left', textBaseline: 'alphabetic', font: '', clearRect() {}, fillText() {}, getImageData: () => ({ data: buf }) };
  (globalThis as { document?: unknown }).document = { createElement: () => ({ width: 0, height: 0, getContext: () => probeCtx }) };
}

function runPaint(
  char: string,
  opts: { cssSize?: number; expected?: number; darkMode?: boolean; showGhost?: boolean; baseWidth?: number; showInnerFrame?: boolean } = {}
) {
  const { cssSize = 360, expected = 4, darkMode = false, showGhost, baseWidth, showInnerFrame } = opts;
  const rects: Array<{ x: number; y: number; w: number; h: number; strokeStyle: string; lineWidth: number }> = [];
  let fillTextCalls = 0;
  let strokeLw = 0;
  const padCtx = {
    fillStyle: '', strokeStyle: '', lineWidth: 0, lineCap: 'butt', lineJoin: 'miter',
    textAlign: 'left', textBaseline: 'alphabetic', font: '',
    save() {}, restore() {}, setTransform() {}, fillRect() {}, setLineDash() {},
    beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, arc() {}, fill() {},
    strokeRect(x: number, y: number, w: number, h: number) {
      rects.push({ x, y, w, h, strokeStyle: this.strokeStyle, lineWidth: this.lineWidth });
    },
    fillText() { fillTextCalls += 1; },
    stroke() { strokeLw = this.lineWidth; },
  };
  const canvas = { width: 0, height: 0, clientWidth: cssSize, getContext: () => padCtx } as unknown as HTMLCanvasElement;
  const stroke = [[[200, 200], [800, 200]]] as [[number, number], [number, number]][];
  if (showGhost === undefined && baseWidth === undefined && showInnerFrame === undefined) {
    paintDrawingPad(canvas, cssSize, char, stroke, null, expected, darkMode);
  } else {
    paintDrawingPad(canvas, cssSize, char, stroke, null, expected, darkMode, showGhost ?? true, baseWidth ?? STROKE_WIDTH.STANDARD, showInnerFrame ?? false);
  }
  return { rects, fillTextCalls, strokeLw };
}

describe('freeform single-character draw pads (off-by-default trace guide + preserved R430 thinning)', () => {
  const prevDoc = (globalThis as { document?: unknown }).document;

  afterEach(() => {
    resetGhostOpticalCacheForTest();
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
  });

  it('omits the ghost watermark when paintDrawingPad showGhost=false while preserving R430 stroke-1 optical thinning', () => {
    installBiangProbe();
    const fit = measureGhostOpticalFit('𰻞');
    expect(fit.estimatedStrokeCount).toBeGreaterThanOrEqual(56);
    const expectedLw = (adaptiveStrokeWidth(STROKE_WIDTH.STANDARD, fit.estimatedStrokeCount) / 1000) * 333;

    const hidden = runPaint('𰻞', { cssSize: 333, expected: 0, showGhost: false });
    expect(hidden.fillTextCalls).toBe(0);
    expect(hidden.strokeLw).toBeCloseTo(expectedLw, 4);
    expect(hidden.strokeLw).toBeLessThanOrEqual((STROKE_WIDTH.STANDARD / 1000) * 333 * 0.48);

    const shown = runPaint('𰻞', { cssSize: 333, expected: 0, showGhost: true });
    expect(shown.fillTextCalls).toBe(1);
    expect(shown.strokeLw).toBeCloseTo(expectedLw, 4);

    // Default parameter remains true so existing callers stay backward-compatible
    expect(runPaint('𰻞', { cssSize: 333, expected: 0 }).fillTextCalls).toBe(1);
  });

  it('defaults SessionDrawPad and QuickDrawGlyphModal to freeform (showTraceGuide=false) with enlarged prompt and quiet guide toggle', () => {
    const glyphSvgSrc = readSrc('src/lib/components/GlyphSvg.svelte');
    for (const tok of ['showGhost?: boolean', 'showGhost = true', 'measureGhostOpticalFit(ghostChar, ghostFontFamily)', 'ghostFit?.estimatedStrokeCount ?? 0', '{#if ghostChar && ghostFit && showGhost}']) {
      expect(glyphSvgSrc).toContain(tok);
    }

    const sessionSrc = readSrc('src/lib/components/SessionDrawPad.svelte');
    expect(sessionSrc).toMatch(/syncedStepKey = key;\s*showTraceGuide = false;/);
    for (const tok of ['let showTraceGuide = $state(false);', 'showGrid="tian"', 'ghostChar={glyph.char}', 'showGhost={showTraceGuide}', 'class="session-prompt-char"', 'aria-pressed={showTraceGuide}', 'aria-label="Trace guide"', "showTraceGuide ? 'eye' : 'eye-off'"]) {
      expect(sessionSrc).toContain(tok);
    }

    const quickSrc = readSrc('src/lib/components/QuickDrawGlyphModal.svelte');
    expect(quickSrc).toMatch(/void glyphMeta\.id;\s*showTraceGuide = false;/);
    expect(quickSrc).toMatch(/paintDrawingPad\([\s\S]*appState\.isDark,\s*showTraceGuide,\s*liveStrokeBase,\s*true[\s\S]*\)/);
    for (const tok of ['let showTraceGuide = $state(false);', 'void showTraceGuide;', 'aria-pressed={showTraceGuide}', 'aria-label="Trace guide"', "showTraceGuide ? 'eye' : 'eye-off'"]) {
      expect(quickSrc).toContain(tok);
    }

    const indexCss = readSrc('src/lib/styles/index.css');
    expect(indexCss).toMatch(/\.session-prompt-char\s*\{[^}]*font-size:\s*38px[^}]*line-height:\s*1\.05/);
    expect(indexCss).toContain('.trace-guide-toggle');

    const quickCss = readSrc('src/lib/styles/quickDraw.css');
    expect(quickCss).toMatch(/\.quick-draw-char\s*\{[^}]*font-size:\s*36px[^}]*line-height:\s*1\.05/);
    expect(quickCss).toMatch(/\.quick-draw-tools\s*\{[^}]*grid-template-columns:\s*1fr 1fr auto/);
  });

  it('compiles GlyphSvg, SessionDrawPad, QuickDrawGlyphModal, and Icon cleanly for SSR and client with zero warnings', () => {
    for (const rel of ['src/lib/components/GlyphSvg.svelte', 'src/lib/components/SessionDrawPad.svelte', 'src/lib/components/QuickDrawGlyphModal.svelte', 'src/lib/components/Icon.svelte']) {
      const src = readSrc(rel);
      for (const target of ['server', 'client'] as const) {
        expect(compile(src, { filename: path.basename(rel), generate: target }).warnings, `${rel} (${target}) warnings`).toEqual([]);
      }
    }
  });

  it('renders the 回宮格 inner margin guide ONLY when showInnerFrame=true and adapts live stylus preview ink without breaking R430 or display cards', () => {
    expect(STROKE_WIDTH).toEqual({ STANDARD: 41, COMPACT: 48, SMALL: 51, STYLUS_LIVE: 31 });

    expect(runPaint('心', { showGhost: false, showInnerFrame: false }).rects).toHaveLength(1);

    const lightInner = runPaint('心', { showGhost: false, showInnerFrame: true });
    expect(lightInner.rects).toHaveLength(2);
    expect(lightInner.rects[1].x).toBeCloseTo((115 / 1000) * 360, 4);
    expect(lightInner.rects[1].w).toBeCloseTo((770 / 1000) * 360, 4);
    expect(lightInner.rects[1].strokeStyle).toBe('rgba(140, 125, 105, 0.22)');

    const darkInner = runPaint('心', { darkMode: true, baseWidth: STROKE_WIDTH.STYLUS_LIVE, showGhost: false, showInnerFrame: true });
    expect(darkInner.rects).toHaveLength(2);
    expect(darkInner.rects[1].strokeStyle).toBe('rgba(241, 236, 226, 0.14)');
    expect(darkInner.strokeLw).toBeCloseTo((adaptiveStrokeWidth(STROKE_WIDTH.STYLUS_LIVE, 4) / 1000) * 360, 4);
    expect(darkInner.strokeLw).toBeGreaterThan(lightInner.strokeLw * 0.65);
    expect(darkInner.strokeLw).toBeLessThan(lightInner.strokeLw * 0.85);

    installBiangProbe();
    resetGhostOpticalCacheForTest();
    const biangStylus = runPaint('𰻞', { cssSize: 333, expected: 0, baseWidth: STROKE_WIDTH.STYLUS_LIVE, showGhost: false, showInnerFrame: true });
    const biangTouch = runPaint('𰻞', { cssSize: 333, expected: 0, baseWidth: STROKE_WIDTH.STANDARD, showGhost: false, showInnerFrame: true });
    expect(biangStylus.strokeLw).toBeGreaterThanOrEqual(2.5);
    expect(biangStylus.strokeLw).toBeGreaterThan(biangTouch.strokeLw * 0.65);
    expect(biangStylus.strokeLw).toBeLessThan(biangTouch.strokeLw * 0.85);
    expect(biangStylus.strokeLw).toBeLessThan((STROKE_WIDTH.STYLUS_LIVE / 1000) * 333 * 0.5);

    // GlyphSvg defaults showInnerFrame=false; ONLY interactive drawing pads enable it (never Matrix/Modal/Letter/Contributors [R437])
    const glyphSvgSrc = readSrc('src/lib/components/GlyphSvg.svelte');
    for (const tok of ['showInnerFrame?: boolean;', 'showInnerFrame = false,', '{#if showInnerFrame}', 'class="pad-inner-frame"', 'x="115"', 'width="770"']) {
      expect(glyphSvgSrc).toContain(tok);
    }
    for (const nonPad of ['MatrixGrid.svelte', 'CharDetailPanel.svelte', 'LetterPaper.svelte', 'RunCard.svelte']) {
      expect(readSrc(`src/lib/components/${nonPad}`)).not.toContain('showInnerFrame');
    }

    // SessionDrawPad & QuickDrawGlyphModal update isPenInput strictly AFTER StylusPointerGuard accepts pointerdown
    for (const padRel of ['src/lib/components/SessionDrawPad.svelte', 'src/lib/components/QuickDrawGlyphModal.svelte']) {
      const src = readSrc(padRel);
      expect(src).toContain('let isPenInput = $state(false);');
      expect(src).toContain('const liveStrokeBase = $derived(isPenInput ? STROKE_WIDTH.STYLUS_LIVE : STROKE_WIDTH.STANDARD);');
      const guardIdx = src.indexOf("if (decision.action === 'ignore')");
      expect(guardIdx).toBeGreaterThan(-1);
      expect(src.indexOf("isPenInput = e.pointerType === 'pen';")).toBeGreaterThan(guardIdx);
    }

    const sessionSrc = readSrc('src/lib/components/SessionDrawPad.svelte');
    expect(sessionSrc).toContain('strokeWidth={liveStrokeBase}');
    expect(sessionSrc).toContain('showInnerFrame={true}');
    expect(readSrc('src/lib/styles/index.css')).toContain('--grid-inner: rgba(140, 125, 105, 0.22);');
    expect((readSrc('src/lib/styles/theme.css').match(/--grid-inner:\s*rgba\(241,\s*236,\s*226,\s*0\.14\);/g) || []).length).toBe(2);
  });
});
