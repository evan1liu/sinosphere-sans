import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import {
  defaultShowTraceGuide,
  isHistoricalGlyph,
  isIntricateHistoricalGlyph,
} from '$lib/domain/catalogRanges';
import { STROKE_WIDTH, adaptiveStrokeWidth } from '$lib/domain/strokePath';
import { GHOST_PROBE_SIZE, measureGhostOpticalFit, resetGhostOpticalCacheForTest } from '$lib/utils/ghostOpticalFit';
import {
  GHOST_FILL_DARK,
  GHOST_FILL_HIGH_CONTRAST_DARK,
  GHOST_FILL_HIGH_CONTRAST_LIGHT,
  GHOST_FILL_LIGHT,
  paintDrawingPad,
} from '$lib/utils/padPainter';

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
  opts: {
    cssSize?: number;
    expected?: number;
    darkMode?: boolean;
    showGhost?: boolean;
    baseWidth?: number;
    showInnerFrame?: boolean;
    highContrastGhost?: boolean;
  } = {}
) {
  const { cssSize = 360, expected = 4, darkMode = false, showGhost, baseWidth, showInnerFrame, highContrastGhost } = opts;
  const rects: Array<{ x: number; y: number; w: number; h: number; strokeStyle: string; lineWidth: number }> = [];
  let fillTextCalls = 0;
  let ghostFillStyle = '';
  let ghostFont = '';
  let strokeLw = 0;
  const padCtx = {
    fillStyle: '', strokeStyle: '', lineWidth: 0, lineCap: 'butt', lineJoin: 'miter',
    textAlign: 'left', textBaseline: 'alphabetic', font: '',
    save() {}, restore() {}, setTransform() {}, fillRect() {}, setLineDash() {},
    beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, arc() {}, fill() {},
    strokeRect(x: number, y: number, w: number, h: number) {
      rects.push({ x, y, w, h, strokeStyle: this.strokeStyle, lineWidth: this.lineWidth });
    },
    fillText() {
      fillTextCalls += 1;
      ghostFillStyle = this.fillStyle;
      ghostFont = this.font;
    },
    stroke() { strokeLw = this.lineWidth; },
  };
  const canvas = { width: 0, height: 0, clientWidth: cssSize, getContext: () => padCtx } as unknown as HTMLCanvasElement;
  const stroke = [[[200, 200], [800, 200]]] as [[number, number], [number, number]][];
  if (showGhost === undefined && baseWidth === undefined && showInnerFrame === undefined && highContrastGhost === undefined) {
    paintDrawingPad(canvas, cssSize, char, stroke, null, expected, darkMode);
  } else {
    paintDrawingPad(
      canvas,
      cssSize,
      char,
      stroke,
      null,
      expected,
      darkMode,
      showGhost ?? true,
      baseWidth ?? STROKE_WIDTH.STANDARD,
      showInnerFrame ?? false,
      highContrastGhost
    );
  }
  return { rects, fillTextCalls, strokeLw, ghostFillStyle, ghostFont };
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
    expect(sessionSrc).toMatch(/syncedStepKey = key;\s*showTraceGuide = defaultShowTraceGuide\(untrack\(\(\) => glyph\)\);/);
    for (const tok of [
      'let showTraceGuide = $state(defaultShowTraceGuide(untrack(() => glyph)));',
      'showGrid="tian"',
      'ghostChar={glyph.char}',
      'showGhost={showTraceGuide}',
      'highContrastGhost={isIntricateHistorical}',
      'class="session-prompt-char',
      'aria-pressed={showTraceGuide}',
      'aria-label="Trace guide"',
      "showTraceGuide ? 'eye' : 'eye-off'",
    ]) {
      expect(sessionSrc).toContain(tok);
    }

    const quickSrc = readSrc('src/lib/components/QuickDrawGlyphModal.svelte');
    expect(quickSrc).toMatch(/syncedGlyphId = id;\s*showTraceGuide = defaultShowTraceGuide\(untrack\(\(\) => glyphMeta\)\);/);
    expect(quickSrc).toMatch(/paintDrawingPad\([\s\S]*appState\.isDark,\s*showTraceGuide,\s*liveStrokeBase,\s*true,\s*isIntricateHistorical[\s\S]*\)/);
    for (const tok of [
      'let showTraceGuide = $state(defaultShowTraceGuide(untrack(() => glyphMeta)));',
      'void showTraceGuide;',
      'aria-pressed={showTraceGuide}',
      'aria-label="Trace guide"',
      "showTraceGuide ? 'eye' : 'eye-off'",
    ]) {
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

describe('Small Seal & historical script drawing legibility (no faux-bold, default trace guide, zoom reference)', () => {
  const prevDoc = (globalThis as { document?: unknown }).document;

  afterEach(() => {
    resetGhostOpticalCacheForTest();
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
  });

  it('defaults showTraceGuide=true for Small Seal & intricate ancient scripts while keeping modern CJK/Kana/Hangul/Bopomofo false', () => {
    const sealChar = String.fromCodePoint(0x3d000);
    const tangutChar = String.fromCodePoint(0x17000);
    const jurchenChar = String.fromCodePoint(0x18e00);
    const khitanChar = String.fromCodePoint(0x18b00);
    const nushuChar = String.fromCodePoint(0x1b170);

    // Small Seal (by scriptType 'seal', alias 'small_seal', or codepoint alone before hydration)
    expect(defaultShowTraceGuide({ char: sealChar, scriptType: 'seal', tier: 4 })).toBe(true);
    expect(defaultShowTraceGuide({ char: sealChar, scriptType: 'small_seal' })).toBe(true);
    expect(defaultShowTraceGuide({ char: sealChar, scriptType: '' })).toBe(true);
    expect(defaultShowTraceGuide({ char: tangutChar, scriptType: 'tangut' })).toBe(true);
    expect(defaultShowTraceGuide({ char: jurchenChar, scriptType: 'jurchen' })).toBe(true);
    expect(defaultShowTraceGuide({ char: khitanChar, scriptType: 'khitan' })).toBe(true);
    expect(defaultShowTraceGuide({ char: nushuChar, scriptType: 'nushu' })).toBe(true);
    expect(defaultShowTraceGuide({ scriptType: 'oracle_bone' })).toBe(true);

    // Modern scripts MUST remain clean freeform (showTraceGuide = false) [R437]
    for (const modern of [
      { char: '愛', scriptType: 'hanzi_shared', tier: 1 },
      { char: '爱', scriptType: 'hanzi_simp', tier: 1 },
      { char: '𰻞', scriptType: 'hanzi_shared', tier: 3 },
      { char: 'あ', scriptType: 'hiragana', tier: 1 },
      { char: 'ア', scriptType: 'katakana', tier: 1 },
      { char: '한', scriptType: 'hangul_syllable', tier: 1 },
      { char: 'ㅂ', scriptType: 'hangul_jamo', tier: 1 },
      { char: 'ㄅ', scriptType: 'bopomofo', tier: 1 },
      { char: '。', scriptType: 'punctuation', tier: 1 },
    ]) {
      expect(defaultShowTraceGuide(modern), `${modern.char} (${modern.scriptType})`).toBe(false);
      expect(isIntricateHistoricalGlyph(modern), `${modern.char} intricate`).toBe(false);
      expect(isHistoricalGlyph(modern), `${modern.char} historical`).toBe(false);
    }

    // Tier-3 historical scripts avoid faux-bold via isHistoricalGlyph without forcing trace guide on
    expect(isHistoricalGlyph({ char: String.fromCodePoint(0x1b001), scriptType: 'hentaigana', tier: 3 })).toBe(true);
    expect(isHistoricalGlyph({ char: String.fromCodePoint(0x1100), scriptType: 'old_hangul', tier: 3 })).toBe(true);
    expect(defaultShowTraceGuide({ char: String.fromCodePoint(0x1b001), scriptType: 'hentaigana', tier: 3 })).toBe(false);
  });

  it('uses higher-legibility ghost opacity for Small Seal in both light & dark modes while preserving modern ghost fills', () => {
    const sealChar = String.fromCodePoint(0x3d000);

    // Modern CJK keeps existing subtle watermark opacity
    const modernLight = runPaint('愛', { darkMode: false, showGhost: true });
    const modernDark = runPaint('愛', { darkMode: true, showGhost: true });
    expect(modernLight.ghostFillStyle).toBe(GHOST_FILL_LIGHT);
    expect(modernDark.ghostFillStyle).toBe(GHOST_FILL_DARK);
    expect(modernLight.ghostFont).toMatch(/^400 /);

    // Small Seal auto-detects high-contrast ghost fill in both light & dark modes
    const sealLight = runPaint(sealChar, { darkMode: false, showGhost: true });
    const sealDark = runPaint(sealChar, { darkMode: true, showGhost: true });
    expect(sealLight.ghostFillStyle).toBe(GHOST_FILL_HIGH_CONTRAST_LIGHT);
    expect(sealDark.ghostFillStyle).toBe(GHOST_FILL_HIGH_CONTRAST_DARK);
    expect(sealLight.ghostFont).toMatch(/^400 /);
    expect(sealDark.ghostFont).toMatch(/^400 /);

    // Explicit toggle off still hides ghost cleanly
    expect(runPaint(sealChar, { darkMode: true, showGhost: false }).fillTextCalls).toBe(0);

    // SVG trace guide (SessionDrawPad / CharDetailPanel) matches light & dark high-contrast fills
    const indexCss = readSrc('src/lib/styles/index.css');
    const themeCss = readSrc('src/lib/styles/theme.css');
    expect(indexCss).toContain('--canvas-ghost-fill-hist: rgba(22, 22, 20, 0.22);');
    expect(indexCss).toMatch(/\.canvas-ghost-char\.is-high-contrast\s*\{[^}]*fill:\s*var\(--canvas-ghost-fill-hist\)/);
    expect((themeCss.match(/--canvas-ghost-fill-hist:\s*rgba\(241,\s*236,\s*226,\s*0\.28\);/g) || []).length).toBe(2);
  });

  it('eliminates synthetic faux-bold on Small Seal / historical glyphs across all prompt, header, card, and modal surfaces', () => {
    const quickCss = readSrc('src/lib/styles/quickDraw.css');
    expect(quickCss).toMatch(/\.quick-draw-char\s*\{[^}]*font-synthesis:\s*none;[^}]*font-synthesis-weight:\s*none;/);
    expect(quickCss).toMatch(/\.quick-draw-char\.is-historical\s*\{[^}]*font-weight:\s*400;[^}]*font-synthesis:\s*none;[^}]*font-synthesis-weight:\s*none;/);
    expect(quickCss).toMatch(/\.quick-draw-char\.is-intricate\s*\{[^}]*font-size:\s*54px;/);

    const indexCss = readSrc('src/lib/styles/index.css') + '\n' + readSrc('src/lib/styles/playStudio.css');
    expect(indexCss).toMatch(/\.session-prompt-char\.is-historical\s*\{[^}]*font-weight:\s*400;[^}]*font-synthesis:\s*none;[^}]*font-synthesis-weight:\s*none;/);
    expect(indexCss).toMatch(/\.session-prompt-char\.is-intricate\s*\{[^}]*font-size:\s*54px;/);
    expect(indexCss).toMatch(/\.canvas-ghost-char\s*\{[^}]*font-weight:\s*400;[^}]*font-synthesis:\s*none;[^}]*font-synthesis-weight:\s*none;/);
    expect(indexCss).toMatch(/\.char-page-h1-glyph\.is-historical\s*\{[^}]*font-weight:\s*400;/);
    expect(indexCss).toMatch(/\.results-ref-char\.is-historical\s*\{[^}]*font-weight:\s*400;/);

    const historicalCss = readSrc('src/lib/styles/historical.css');
    expect(historicalCss).toMatch(/\.m-card\.is-historical\s+\.cell-ghost-char\s*\{[^}]*font-weight:\s*400;[^}]*font-synthesis:\s*none;[^}]*font-synthesis-weight:\s*none;/);
    expect(historicalCss).toMatch(/\.seal-ancestor-glyph\s*\{[^}]*font-weight:\s*400;[^}]*font-synthesis:\s*none;[^}]*font-synthesis-weight:\s*none;/);

    const studioSrc = readSrc('src/lib/components/DrawStudioModal.svelte');
    expect(studioSrc).toContain('isHistoricalGlyph(resolvedMeta)');
    expect(studioSrc).toContain('font-weight:400;font-synthesis:none;font-synthesis-weight:none;');

    const tofuSrc = readSrc('src/lib/domain/tofuGuard.ts');
    expect(tofuSrc).toContain("weight: '400'");
    expect(tofuSrc).toContain("style: 'normal'");
  });

  it('wires tap-to-enlarge (~200px) reference zoom popover in QuickDrawGlyphModal with scrim click-outside & Escape dismissal', () => {
    const quickSrc = readSrc('src/lib/components/QuickDrawGlyphModal.svelte');
    for (const tok of [
      'let refZoomOpen = $state(false);',
      'refZoomOpen = false;',
      'class="quick-draw-ref-btn"',
      'aria-expanded={refZoomOpen}',
      'onclick={() => (refZoomOpen = !refZoomOpen)}',
      '{#if refZoomOpen && isIntricateHistorical}',
      'class="quick-draw-zoom-scrim"',
      'onpointerdown={(e) => e.stopPropagation()}',
      'onclick={(e) => { e.preventDefault(); e.stopPropagation(); refZoomOpen = false; }}',
      'class="quick-draw-zoom-card"',
      'class="quick-draw-zoom-char"',
      'if (refZoomOpen) { e.preventDefault(); refZoomOpen = false; return; }',
    ]) {
      expect(quickSrc).toContain(tok);
    }

    const quickCss = readSrc('src/lib/styles/quickDraw.css');
    expect(quickCss).toMatch(/\.quick-draw-zoom-char\s*\{[^}]*204px[^}]*font-weight:\s*400;[^}]*font-synthesis:\s*none;[^}]*font-synthesis-weight:\s*none;/);
    expect(quickCss).toMatch(/\.quick-draw-ref-btn\s*\{[^}]*cursor:\s*pointer;/);
    expect(quickCss).toMatch(/\.quick-draw-zoom-scrim\s*\{[^}]*cursor:\s*pointer;/);

    // Every modified Svelte component compiles cleanly for SSR and client with zero warnings
    for (const rel of [
      'src/lib/components/QuickDrawGlyphModal.svelte',
      'src/lib/components/SessionDrawPad.svelte',
      'src/lib/components/DrawStudioModal.svelte',
      'src/lib/components/GlyphSvg.svelte',
      'src/lib/components/Icon.svelte',
      'src/lib/components/MatrixGrid.svelte',
      'src/lib/components/SessionResultsView.svelte',
      'src/lib/components/RelatedCharactersGrid.svelte',
      'src/routes/char/[char]/+page.svelte',
    ]) {
      for (const target of ['server', 'client'] as const) {
        expect(compile(readSrc(rel), { filename: path.basename(rel), generate: target }).warnings, `${rel} (${target})`).toEqual([]);
      }
    }
  });
});
