import fs from 'node:fs';
import path from 'node:path';
import { compile } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';
import { getDictionary } from '$lib/server/i18n';
import { FALLBACK_PHRASE_PROMPTS, fallbackGamePhrase, getPhraseTranslation, pickPhraseDirection } from '$lib/domain/phraseCatalog';
import { getPhraseCorpusStats, lookupServerPhrase, sampleEverydayPhrases } from '$lib/server/phraseAtlas';
import { analyzePhraseCapture, extractSegmentedGlyphStrokes } from '$lib/domain/phraseAnalysis';
import type { PhraseStrokeInput } from '$lib/domain/phraseCodec';
import { buildLetterTimeline } from '$lib/utils/letterShare';
import { buildThumbnailSvg, computePhraseInkWidth, drawCalligraphyStroke, renderWashiBackdrop } from '$lib/utils/phraseInk';
import type { AtlasEntry, GlyphMeta, LangCode } from '$lib/types';

const PHRASE_I18N_KEYS = ['phraseSaving', 'phraseWriteVertically'] as const;

describe('Freehand Phrases UX, i18n, OCR Breakdown & Unified Game Integration', () => {
  it('provides all 5 languages for phrase UI keys with zero middle-dot separators [R316]', () => {
    const langs: LangCode[] = ['en', 'zh-TW', 'zh-CN', 'ja', 'ko'];
    for (const lang of langs) {
      const dict = getDictionary(lang);
      for (const key of PHRASE_I18N_KEYS) {
        const val = dict[key];
        expect(val, `missing ${lang}.${key}`).toBeTruthy();
        expect(val, `middle dot found in ${lang}.${key}`).not.toContain('·');
      }
    }
    expect(getDictionary('en').phraseWriteVertically).toBe('Write vertically');
    expect(getDictionary('zh-CN').phraseWriteVertically).toBe('竖排书写');
    expect(getDictionary('zh-TW').phraseWriteVertically).toBe('直排書寫');
    expect(getDictionary('ja').phraseWriteVertically).toBe('縦書き');
    expect(getDictionary('ko').phraseWriteVertically).toBe('세로쓰기');
  });

  it('backs all 5 regions with 18,000 real everyday 2–4 char words (zero slogans/slices) and non-native glosses [R492]', () => {
    const stats = getPhraseCorpusStats();
    expect(stats.totalPhrases).toBe(18_000);
    for (const r of ['cn', 'tw', 'hk', 'jp', 'kr'] as const) {
      expect(stats.byRegion[r].phrases).toBe(3600);
      expect(stats.byRegion[r].uniqueBigrams).toBeGreaterThanOrEqual(3500);
    }
    expect(stats.byRegion.cn.uniqueChars).toBeGreaterThanOrEqual(2000);
    expect(stats.byRegion.tw.uniqueChars).toBeGreaterThanOrEqual(2000);
    expect(stats.byRegion.hk.uniqueChars).toBeGreaterThanOrEqual(2000);
    expect(stats.byRegion.jp.uniqueChars).toBeGreaterThanOrEqual(1700);
    expect(stats.byRegion.kr.uniqueChars).toBeGreaterThanOrEqual(800);
    expect(lookupServerPhrase('台灣加油')).toBeNull();
    expect(lookupServerPhrase('一齊加油')).toBeNull();
    const women = lookupServerPhrase('我們', 'tw');
    expect(women?.flags).toBe('🇹🇼');
    expect(getPhraseTranslation(women, 'zh-TW')).toBe('');
    expect(getPhraseTranslation(women, 'en')).toContain('we');
    expect(FALLBACK_PHRASE_PROMPTS.every((p) => p.chars.length >= 2 && p.chars.length <= 4)).toBe(true);
    expect(fallbackGamePhrase('tw').chars.length).toBeGreaterThanOrEqual(2);
  });

  it('weights H/V orientation toward horizontal and drives high character+bigram coverage via submodular sampling', () => {
    let hCountTw = 0, vCountTw = 0, hCountKr = 0, vCountKr = 0;
    for (let i = 0; i < 200; i++) {
      const u = (i + 0.5) / 200;
      if (pickPhraseDirection('tw', () => u) === 'h') hCountTw++; else vCountTw++;
      if (pickPhraseDirection('kr', () => u) === 'h') hCountKr++; else vCountKr++;
    }
    expect(hCountTw).toBeGreaterThan(vCountTw * 3);
    expect(vCountTw).toBeGreaterThan(0);
    expect(hCountKr).toBeGreaterThan(hCountTw);

    // 300-draw submodular marginal-gain simulation: live counts push frontier across hundreds of distinct chars & bigrams
    let seed = 1337;
    const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000);
    const counts: Record<string, number> = {};
    const seenChars = new Set<string>(), seenBigrams = new Set<string>();
    for (let step = 0; step < 300; step++) {
      const [picked] = sampleEverydayPhrases({ region: 'tw', count: 1, countsByPhrase: counts, gameMode: false, rng });
      expect(picked.chars.length).toBeGreaterThanOrEqual(2);
      expect(picked.chars.length).toBeLessThanOrEqual(4);
      counts[picked.phrase] = (counts[picked.phrase] || 0) + 1;
      for (const ch of picked.chars) seenChars.add(ch);
      for (let k = 0; k < picked.chars.length - 1; k++) seenBigrams.add(`${picked.chars[k]}|${picked.chars[k + 1]}`);
    }
    expect(Object.keys(counts).length).toBeGreaterThanOrEqual(250);
    expect(seenChars.size).toBeGreaterThanOrEqual(350);
    expect(seenBigrams.size).toBeGreaterThanOrEqual(280);

    // Unified game mode mixes own region (~78%) + neighbor regions (~22%) and respects excludeChars penalty
    const regions = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const [g] = sampleEverydayPhrases({ region: 'jp', count: 1, gameMode: true, excludeChars: ['時', '間'], rng });
      regions.add(g.region);
    }
    expect(regions.has('jp')).toBe(true);
    expect(regions.size).toBeGreaterThan(1);
  });

  it('computes multi-scale OCR sub-sequences (including 早安你 from 早安你好) and segmented char strokes', () => {
    const fourCharStrokes: PhraseStrokeInput[] = [
      { pts: [[40, 120], [110, 120]], gapMs: 0, dt: [0, 16] },
      { pts: [[160, 120], [230, 120]], gapMs: 360, dt: [0, 16] },
      { pts: [[280, 120], [350, 120]], gapMs: 360, dt: [0, 16] },
      { pts: [[400, 120], [470, 120]], gapMs: 360, dt: [0, 16] },
    ];
    const analysis = analyzePhraseCapture('早安你好', fourCharStrokes, 'h');
    expect(analysis.clusters).toHaveLength(4);
    const subTexts = analysis.ocrSubsequences.map((s) => s.text);
    expect(subTexts).toEqual(['早安', '安你', '你好', '早安你', '安你好', '早安你好']);

    const zay = analysis.ocrSubsequences.find((s) => s.text === '早安你')!;
    expect(zay.charStart).toBe(0);
    expect(zay.charEnd).toBe(3);
    expect(zay.strokeCount).toBe(3);

    const segs = extractSegmentedGlyphStrokes(fourCharStrokes.map((s) => s.pts), analysis);
    expect(segs.map((s) => s.char)).toEqual(['早', '安', '你', '好']);
    expect(segs.every((s) => s.strokes.length === 1)).toBe(true);
  });

  it('normalizes mobile-scale segmented phrase glyphs to full ~740-unit span while keeping tiny dots proportional', () => {
    // Two ~90px tall characters in mobile CSS pixel coordinates plus a small ~10px dot character
    const mobilePhraseStrokes: PhraseStrokeInput[] = [
      { pts: [[20, 30], [100, 30], [100, 120], [20, 120]], gapMs: 0, dt: [0, 16, 16, 16] },
      { pts: [[130, 35], [200, 35]], gapMs: 380, dt: [0, 16] },
      { pts: [[130, 35], [130, 125], [200, 125]], gapMs: 90, dt: [0, 16, 16] },
      { pts: [[230, 110], [240, 120]], gapMs: 380, dt: [0, 16] },
    ];
    const analysis = analyzePhraseCapture('駕駛。', mobilePhraseStrokes, 'h');
    expect(analysis.emSize).toBeGreaterThanOrEqual(80);
    expect(analysis.emSize).toBeLessThanOrEqual(110);

    const segs = extractSegmentedGlyphStrokes(mobilePhraseStrokes.map((s) => s.pts), analysis);
    expect(segs).toHaveLength(3);

    const spanOf = (strokes: ReadonlyArray<ReadonlyArray<[number, number]>>) => {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const st of strokes) {
        for (const [x, y] of st) {
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
      }
      return { w: maxX - minX, h: maxY - minY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, minX, maxX, minY, maxY };
    };

    for (const seg of segs.slice(0, 2)) {
      const box = spanOf(seg.strokes);
      expect(Math.max(box.w, box.h)).toBeGreaterThanOrEqual(738);
      expect(Math.max(box.w, box.h)).toBeLessThanOrEqual(742);
      expect(box.cx).toBeCloseTo(500, 0);
      expect(box.cy).toBeCloseTo(500, 0);
      expect(box.minX).toBeGreaterThanOrEqual(0);
      expect(box.maxX).toBeLessThanOrEqual(1000);
      expect(box.minY).toBeGreaterThanOrEqual(0);
      expect(box.maxY).toBeLessThanOrEqual(1000);
    }

    // Tiny punctuation dot stays proportional (not blown up to 740 units)
    const dotBox = spanOf(segs[2].strokes);
    expect(Math.max(dotBox.w, dotBox.h)).toBeLessThan(400);
    expect(dotBox.cx).toBeCloseTo(500, 0);
    expect(dotBox.cy).toBeCloseTo(500, 0);
  });

  it('applies clamped empirical kerning on prose pairs while preserving 1x timing [R449]', () => {
    const meta: Record<string, GlyphMeta> = {
      '一': { id: 'U+4E00', char: '一', flags: '🇨🇳' } as GlyphMeta,
      '路': { id: 'U+8DEF', char: '路', flags: '🇨🇳' } as GlyphMeta,
      '平': { id: 'U+5E73', char: '平', flags: '🇨🇳' } as GlyphMeta,
    };
    const atlas: Record<string, AtlasEntry> = {
      'U+4E00': { s: [[[150, 500], [850, 500]]], o: [0], n: 10 },
      'U+8DEF': { s: [[[200, 200], [800, 200]], [[200, 200], [200, 800]]], o: [0, 1], n: 10 },
      'U+5E73': { s: [[[200, 250], [800, 250]]], o: [0], n: 10 },
    };
    const base = buildLetterTimeline('一路 平\n路', atlas, meta);
    const kerned = buildLetterTimeline('一路 平\n路', atlas, meta, {
      '一|路': { kernEm: -0.65, sampleCount: 12 }, // clamped to -0.32
      '路|平': { kernEm: 0.4, sampleCount: 5 },   // blocked by space
      '平|路': { kernEm: 0.25, sampleCount: 8 },  // blocked by newline
    });

    expect(kerned.steps).toEqual(base.steps);
    expect(kerned.lines[0][0].kernEm).toBeUndefined();
    expect(kerned.lines[0][1].kernEm).toBe(-0.32);
    expect(kerned.lines[0][3].kernEm).toBeUndefined();
    expect(kerned.lines[1][0].kernEm).toBeUndefined();
  });

  it('builds compact phrase thumbnails cleanly', () => {
    const sampleStrokes: PhraseStrokeInput[] = [
      { pts: [[100, 180], [210, 180]], gapMs: 0, dt: [0, 16] },
      { pts: [[240, 120], [340, 220]], gapMs: 360, dt: [0, 16] },
      { pts: [[260, 170], [330, 170]], gapMs: 90, dt: [0, 16] },
    ];
    const thumb = buildThumbnailSvg(sampleStrokes.map((s) => s.pts), 200, 64);
    expect(thumb.paths).toHaveLength(3);
    expect(thumb.viewBox).toBe('0 0 200 64');
  });

  it('compiles all updated phrase & session Svelte components with zero warnings and enforces UX & i18n guards', () => {
    const root = process.cwd();
    expect(fs.existsSync(path.join(root, 'src/routes/phrases'))).toBe(false);
    const files = [
      'src/lib/components/PhraseDrawPad.svelte',
      'src/lib/components/DrawingSessionModal.svelte',
      'src/lib/components/SessionDrawPad.svelte',
      'src/lib/components/SessionResultsView.svelte',
    ];
    for (const rel of files) {
      const src = fs.readFileSync(path.join(root, rel), 'utf8');
      for (const generate of ['client', 'server'] as const) {
        const compiled = compile(src, { filename: path.basename(rel), generate });
        expect(compiled.warnings, `Svelte warnings in ${rel} (${generate})`).toEqual([]);
      }
    }

    const resSrc = fs.readFileSync(path.join(root, 'src/lib/components/SessionResultsView.svelte'), 'utf8');
    expect(['/phrases', 'phraseOpenLab', 'results-phrase-kern', 'results-phrase-segs', 'phraseCharCountBadge'].every((s) => !resSrc.includes(s))).toBe(true);

    const padSrc = fs.readFileSync(path.join(root, 'src/lib/components/PhraseDrawPad.svelte'), 'utf8');
    expect(padSrc).not.toContain('phraseGuideBlank');
    expect(padSrc).not.toContain('phraseGuideBaseline');
    expect(padSrc).not.toContain('phraseReplay');
    expect(padSrc).not.toContain('onDirChange');
    expect(padSrc).not.toContain('phraseDrawHint');
    expect(padSrc).not.toContain('phrase-paper-hint');
    expect(padSrc).not.toContain('phraseRotatePhoneTip');
    expect(padSrc).not.toContain('isPortraitPhone');
    expect(padSrc).not.toContain('phrase-rotate-tip');
    expect(padSrc).toContain('phrase-dir-pill');
    expect(padSrc).toContain('phraseWriteVertically');
    expect(padSrc).toMatch(/\{#if\s+dir\s*===\s*'v'\}[\s\S]*phrase-dir-pill[\s\S]*phraseWriteVertically/);
    // Vertical prompt renders characters top-to-bottom (non-clickable during game) with in-game pronunciation [R560, R566]
    expect(padSrc).toContain('phrase-pad-prompt is-vertical');
    expect(padSrc).toContain('is-vertical-studio');
    expect(padSrc).toMatch(/phrase-pad-prompt is-vertical[\s\S]*phrase-prompt-char-static/);
    expect(padSrc).not.toContain('phrase-prompt-char-btn');
    expect(padSrc).not.toContain('openCharModal');
    expect(padSrc).toContain('id="phrase-pronounce-btn"');
    expect(padSrc).toContain('speakRegionalText(targetRegion, phrase');
    // Shared /play button design system matching SessionDrawPad (no tiny .btn-seal mismatch) [R559]
    expect(padSrc).not.toContain('btn-seal');
    expect(padSrc).toContain('play-draw-tools');
    expect(padSrc).toContain('play-draw-nav');
    expect(padSrc).toContain('btn-ghost play-tool-btn');
    expect(padSrc).toContain('btn-ghost play-nav-back-btn');
    expect(padSrc).toContain('btn-start-drawing play-nav-next-btn');

    const cssSrc = fs.readFileSync(path.join(root, 'src/lib/styles/phrases.css'), 'utf8');
    expect(cssSrc).not.toContain('phrase-rotate-tip');
    expect(cssSrc).not.toContain('phrase-rotate-icon');
    expect(cssSrc).toContain('.phrase-dir-pill');
    expect(cssSrc).toMatch(/\.phrase-pad-prompt\.is-vertical\s*\{[\s\S]*flex-direction:\s*column/);
    // Tight left-specimen / right-canvas vertical studio + unified bottom controls across mobile, desktop & short landscape [R558, R559, R560]
    const vStudioAreas = cssSrc.match(/"prompt canvas"[\s\S]{0,40}"controls controls"/g) ?? [];
    expect(vStudioAreas.length).toBeGreaterThanOrEqual(3);

    const modalSrc = fs.readFileSync(path.join(root, 'src/lib/components/DrawingSessionModal.svelte'), 'utf8');
    expect(['modeTenChars', 'modeThreePhrases', 'session-mode-switch', 'phrase-dir-pill', 'charStart}–{phraseStep.charEnd'].every((s) => !modalSrc.includes(s))).toBe(true);
    expect(modalSrc).toContain('fetchPhraseRoundApi(chosen.id, 2, seenPhrases, true)');

    // Clean directional flow guides (dot -> dashed axis -> chevron arrowhead) with ZERO ghost-character fillText [R491]
    const probeBackdrop = (dir: 'h' | 'v', w: number, h: number, isDark?: boolean) => {
      let textFills = 0, strokes = 0, fills = 0;
      const arcs: Array<[number, number, number]> = [];
      const dashes: number[][] = [];
      const strokeColors: string[] = [];
      const paths: Array<Array<[number, number]>> = [];
      let curPath: Array<[number, number]> = [];
      const ctx = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        clearRect: () => {},
        fillRect: () => {},
        save: () => {},
        restore: () => {},
        setLineDash: (d: number[]) => { dashes.push([...d]); },
        beginPath: () => { curPath = []; },
        moveTo: (x: number, y: number) => { curPath.push([x, y]); },
        lineTo: (x: number, y: number) => { curPath.push([x, y]); },
        arc: (x: number, y: number, r: number) => { arcs.push([x, y, r]); },
        fill: () => { fills++; },
        stroke: () => { strokes++; strokeColors.push(ctx.strokeStyle); paths.push(curPath); },
        fillText: () => { textFills++; },
      };
      if (isDark === undefined) {
        renderWashiBackdrop(ctx as unknown as CanvasRenderingContext2D, w, h, dir);
      } else {
        renderWashiBackdrop(ctx as unknown as CanvasRenderingContext2D, w, h, dir, isDark);
      }
      return { textFills, strokes, fills, arcs, dashes, strokeColors, paths };
    };

    const hLight = probeBackdrop('h', 760, 260);
    expect(hLight.textFills).toBe(0);
    expect(hLight.strokes).toBe(2);
    expect(hLight.fills).toBe(1);
    expect(hLight.arcs).toHaveLength(1);
    expect(hLight.dashes).toEqual([[5, 6], []]);
    // Left start dot -> horizontal baseline -> rightward arrowhead chevron
    expect(hLight.arcs[0][0]).toBeLessThan(30);
    expect(hLight.paths[1]).toHaveLength(3);
    expect(hLight.paths[1][1][0]).toBeGreaterThan(730);
    expect(hLight.paths[1][0][0]).toBeLessThan(hLight.paths[1][1][0]);
    expect(hLight.paths[1][2][0]).toBeLessThan(hLight.paths[1][1][0]);

    const vLight = probeBackdrop('v', 390, 480, false);
    const vDark = probeBackdrop('v', 390, 480, true);
    expect(vLight.textFills).toBe(0);
    expect(vLight.strokes).toBe(2);
    expect(vLight.fills).toBe(1);
    expect(vLight.arcs).toHaveLength(1);
    expect(vLight.dashes).toEqual([[5, 6], []]);
    // Top start dot -> left-aligned vertical guide (so writers write to the right of it [R567]) -> downward arrowhead chevron
    expect(vLight.arcs[0][0]).toBeCloseTo(55.5, 1);
    expect(vLight.arcs[0][0]).toBeLessThan(390 * 0.25);
    expect(vLight.arcs[0][1]).toBeLessThan(30);
    expect(vLight.paths[1]).toHaveLength(3);
    expect(vLight.paths[1][1][1]).toBeGreaterThan(450);
    expect(vLight.paths[1][0][1]).toBeLessThan(vLight.paths[1][1][1]);
    expect(vLight.paths[1][2][1]).toBeLessThan(vLight.paths[1][1][1]);
    expect(vDark.strokeColors[0]).not.toBe(vLight.strokeColors[0]);
    expect(vDark.strokeColors[1]).not.toBe(vLight.strokeColors[1]);

    const i18nApiSrc = fs.readFileSync(path.join(root, 'src/routes/api/i18n/+server.ts'), 'utf8');
    expect(i18nApiSrc).toContain("'no-store'");

    // Balanced pen-adaptive fluid ink width: 3.2–5.2px for stylus vs 3.8–6.0px for touch/mouse
    const phoneTouchH = computePhraseInkWidth(360, 236, false);
    const phoneStylusH = computePhraseInkWidth(360, 236, true);
    const ipadTouchH = computePhraseInkWidth(746, 330, false);
    const ipadStylusH = computePhraseInkWidth(746, 330, true);
    const verticalStylus = computePhraseInkWidth(390, 480, true);
    expect(phoneTouchH).toBeGreaterThanOrEqual(3.8);
    expect(phoneTouchH).toBeLessThanOrEqual(6.0);
    expect(phoneStylusH).toBeGreaterThanOrEqual(3.2);
    expect(phoneStylusH).toBeLessThanOrEqual(5.2);
    expect(phoneStylusH).toBeLessThan(phoneTouchH);
    expect(ipadTouchH).toBeCloseTo(330 * 0.0175, 4);
    expect(ipadStylusH).toBeCloseTo(330 * 0.0145, 4);
    expect(verticalStylus).toBe(5.2);

    // Concave pressure curve keeps everyday Apple Pencil force (p=0.25–0.35) near ~1.0x while preserving dynamic swell
    const pressureWidths: number[] = [];
    const inkCtx = {
      fillStyle: '', strokeStyle: '', lineWidth: 0, lineCap: 'butt', lineJoin: 'miter',
      beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, arc() {}, fill() {},
      stroke() { pressureWidths.push(inkCtx.lineWidth); },
    };
    drawCalligraphyStroke(
      inkCtx as unknown as CanvasRenderingContext2D,
      {
        pts: Array.from({ length: 12 }, (_, i) => [40 + i * 24, 120] as [number, number]),
        dt: Array.from({ length: 12 }, (_, i) => (i === 0 ? 0 : 10)),
        p: [150, 220, 380, 600, 820, 960, 1000, 1000, 950, 680, 350, 160],
      },
      '#161614',
      4.8
    );
    expect(pressureWidths.length).toBeGreaterThan(5);
    expect(Math.max(...pressureWidths)).toBeLessThanOrEqual(4.8 * 1.28 + 1e-6);
    expect(Math.min(...pressureWidths)).toBeGreaterThanOrEqual(4.8 * 0.58 - 1e-6);
    expect(Math.max(...pressureWidths)).toBeGreaterThan(Math.min(...pressureWidths) * 1.2);

    const normalPencilWidths: number[] = [];
    const normalCtx = { ...inkCtx, stroke() { normalPencilWidths.push(normalCtx.lineWidth); } };
    drawCalligraphyStroke(
      normalCtx as unknown as CanvasRenderingContext2D,
      {
        pts: Array.from({ length: 10 }, (_, i) => [40 + i * 24, 120] as [number, number]),
        dt: Array.from({ length: 10 }, (_, i) => (i === 0 ? 0 : 10)),
        p: [180, 240, 280, 300, 300, 290, 280, 260, 240, 200],
      },
      '#161614',
      4.8
    );
    const midNormal = normalPencilWidths[Math.floor(normalPencilWidths.length / 2)];
    expect(midNormal).toBeGreaterThanOrEqual(4.8 * 0.90);

    // PhraseDrawPad updates isPenInput strictly after StylusPointerGuard accepts pointerdown
    expect(padSrc).toContain('let isPenInput = $state(false);');
    expect(padSrc).toContain('computePhraseInkWidth(canvasW, canvasH, isPenInput)');
    const guardIdx = padSrc.indexOf("if (decision.action === 'ignore')");
    const penSetIdx = padSrc.indexOf("isPenInput = decision.pointerType === 'pen';");
    expect(guardIdx).toBeGreaterThan(-1);
    expect(penSetIdx).toBeGreaterThan(-1);
  });
});
