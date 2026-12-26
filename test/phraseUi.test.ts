import fs from 'node:fs';
import path from 'node:path';
import { compile } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';
import { getDictionary } from '$lib/server/i18n';
import {
  PHRASE_CATALOG,
  deriveOcrSlices,
  getPhraseTranslation,
  lookupPhrasePrompt,
  pickGamePhrase,
  pickPhraseDirection,
  pickPhraseRound,
} from '$lib/domain/phraseCatalog';
import { analyzePhraseCapture, extractSegmentedGlyphStrokes } from '$lib/domain/phraseAnalysis';
import type { PhraseStrokeInput } from '$lib/domain/phraseCodec';
import { buildLetterTimeline } from '$lib/utils/letterShare';
import { renderWashiBackdrop } from '$lib/utils/phraseInk';
import { buildRowALayout, buildRowBLayout, buildThumbnailSvg } from '$lib/utils/phraseLabSvg';
import type { AtlasEntry, GlyphMeta, LangCode } from '$lib/types';

const PHRASE_I18N_KEYS = [
  'phrasesTitle', 'phrasesTabPad', 'phrasesTabLab', 'phraseSeoTitle', 'phraseSeoDesc',
  'phraseDirH', 'phraseDirV', 'phraseDirHShort', 'phraseDirVShort',
  'phraseSaveNext', 'phraseSaveInspect', 'phraseSaveError',
  'phraseCustomPlaceholder', 'phraseCustomUse', 'phraseWriteCta', 'phraseWriteOnPad',
  'phraseRowA', 'phraseRowB', 'phraseOverlayCalipers', 'phraseOverlayBoxes',
  'phraseMetricKerning', 'phraseMetricBaseline', 'phraseMetricPause', 'phraseMetricHz',
  'phraseTimelineTitle', 'phraseOcrSpansTitle', 'phraseOcrSpansCaption',
  'phraseCrowdKerningTitle', 'phraseRecentTitle', 'phraseTryLetter', 'phraseDownloadTtf',
  'phraseOpenLab', 'phraseRotatePhoneTip', 'phraseSliceFrom',
  'phraseSliceFromShort', 'phraseCharCountBadge',
] as const;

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
  });

  it('gives every catalog phrase country flags and 5-language translations with zero English leakage in ko/ja/zh', () => {
    const nonEn: LangCode[] = ['zh-TW', 'zh-CN', 'ja', 'ko'];
    for (const p of PHRASE_CATALOG) {
      expect(p.flags, `missing flags on ${p.id}`).toMatch(/[\u{1F1E6}-\u{1F1FF}]{2}/u);
      expect(p.translations.en.trim().length, `missing en translation on ${p.id}`).toBeGreaterThan(0);
      for (const lang of nonEn) {
        const tr = p.translations[lang];
        expect(tr, `missing ${lang} translation on ${p.id}`).toBeTruthy();
        expect(/[A-Za-z]{3,}/.test(tr), `English leaked into ${lang} translation for ${p.id}: ${tr}`).toBe(false);
      }
    }
    const zaoan = lookupPhrasePrompt('早安你好');
    expect(zaoan).not.toBeNull();
    expect(getPhraseTranslation(zaoan, 'ko')).toBe('좋은 아침이에요, 안녕하세요');
    expect(getPhraseTranslation(zaoan, 'ja')).toBe('おはよう、こんにちは');
    expect(getPhraseTranslation(zaoan, 'en')).toBe('Good morning, hello');
    // Same-language identical prompt is omitted to avoid redundant repetition
    expect(getPhraseTranslation(zaoan, 'zh-TW')).toBe('');
  });

  it('randomly assigns horizontal/vertical orientation strongly weighted toward horizontal', () => {
    let hCountTw = 0, vCountTw = 0;
    let hCountKr = 0, vCountKr = 0;
    const samples = 200;
    for (let i = 0; i < samples; i++) {
      const u = (i + 0.5) / samples;
      if (pickPhraseDirection('tw', () => u) === 'h') hCountTw++; else vCountTw++;
      if (pickPhraseDirection('kr', () => u) === 'h') hCountKr++; else vCountKr++;
    }
    expect(hCountTw).toBeGreaterThan(vCountTw * 3);
    expect(vCountTw).toBeGreaterThan(0);
    expect(hCountKr).toBeGreaterThan(hCountTw);
    expect(vCountKr).toBeGreaterThan(0);

    const round = pickPhraseRound('tw', 3, {}, [], () => 0.1);
    expect(round).toHaveLength(3);
    expect(round.every((p) => p.dir === 'h' || p.dir === 'v')).toBe(true);
  });

  it('derives partial OCR slices (e.g. 早安你好 -> 早安你) and keeps unified game prompts within 2–4 chars', () => {
    const zaoan = lookupPhrasePrompt('早安你好')!;
    const slices = deriveOcrSlices(zaoan);
    const sliceTexts = slices.map((s) => s.phrase);
    expect(sliceTexts).toContain('早安你');
    expect(sliceTexts).toContain('安你好');
    expect(sliceTexts).toContain('早安');
    expect(slices.every((s) => s.sourcePhrase === '早安你好' && s.isSlice && s.flags === '🇹🇼')).toBe(true);

    // Unified game phrase always 2..4 chars so (10 - L) single chars + L phrase chars === 10
    let sawSlice = false, sawFull = false;
    for (let step = 0; step < 20; step++) {
      let c = 0;
      const rng = () => ((step * 17 + c++ * 31) % 100) / 100;
      const picked = pickGamePhrase('tw', {}, [], rng);
      expect(picked.chars.length).toBeGreaterThanOrEqual(2);
      expect(picked.chars.length).toBeLessThanOrEqual(4);
      expect(picked.dir === 'h' || picked.dir === 'v').toBe(true);
      expect(picked.flags.length).toBeGreaterThan(0);
      if (picked.isSlice) sawSlice = true; else sawFull = true;
    }
    expect(sawSlice).toBe(true);
    expect(sawFull).toBe(true);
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

  it('builds Row A (live atlas + cluster fallback), Row B (calipers & boxes), and thumbnails cleanly', () => {
    const sampleStrokes: PhraseStrokeInput[] = [
      { pts: [[100, 180], [210, 180]], gapMs: 0, dt: [0, 16] },
      { pts: [[240, 120], [340, 220]], gapMs: 360, dt: [0, 16] },
      { pts: [[260, 170], [330, 170]], gapMs: 90, dt: [0, 16] },
    ];
    const analysis = analyzePhraseCapture('一路', sampleStrokes, 'h');
    const rawPts = sampleStrokes.map((s) => s.pts);
    const singleAtlas: Record<string, AtlasEntry> = {
      'U+4E00': { s: [[[150, 500], [850, 500]]], o: [0], n: 12 },
    };
    const singleMeta: Record<string, GlyphMeta> = {
      '一': { id: 'U+4E00', char: '一', flags: '🇨🇳' } as GlyphMeta,
    };

    const rowA = buildRowALayout('一路', 'h', analysis, rawPts, singleAtlas, singleMeta);
    expect(rowA.cells).toHaveLength(2);
    expect(rowA.cells[0].fromAtlas).toBe(true);
    expect(rowA.cells[1].fromAtlas).toBe(false);
    expect(rowA.cells[1].paths.length).toBeGreaterThan(0);

    const rowB = buildRowBLayout(rawPts, analysis);
    expect(rowB.strokes).toHaveLength(3);
    expect(rowB.clusters).toHaveLength(2);
    expect(rowB.calipers).toHaveLength(1);

    const thumb = buildThumbnailSvg(rawPts, 200, 64);
    expect(thumb.paths).toHaveLength(3);
    expect(thumb.viewBox).toBe('0 0 200 64');
  });

  it('compiles all updated phrase & session Svelte components with zero warnings and enforces UX & i18n guards', () => {
    const root = process.cwd();
    const files = [
      'src/lib/components/PhraseDrawPad.svelte',
      'src/lib/components/PhraseSpecimenLab.svelte',
      'src/lib/components/PhraseStudioView.svelte',
      'src/lib/components/DrawingSessionModal.svelte',
      'src/lib/components/SessionDrawPad.svelte',
      'src/lib/components/SessionResultsView.svelte',
    ];
    for (const rel of files) {
      const src = fs.readFileSync(path.join(root, rel), 'utf8');
      const compiled = compile(src, { filename: path.basename(rel), generate: 'client' });
      expect(compiled.warnings, `Svelte warnings in ${rel}`).toEqual([]);
    }

    const padSrc = fs.readFileSync(path.join(root, 'src/lib/components/PhraseDrawPad.svelte'), 'utf8');
    expect(padSrc).not.toContain('phraseGuideBlank');
    expect(padSrc).not.toContain('phraseGuideBaseline');
    expect(padSrc).not.toContain('phraseReplay');
    expect(padSrc).not.toContain('onDirChange');
    expect(padSrc).not.toContain('phraseDrawHint');
    expect(padSrc).not.toContain('phrase-paper-hint');
    expect(padSrc).not.toContain('phrase-dir-pill');
    expect(padSrc).toContain('phraseRotatePhoneTip');

    const modalSrc = fs.readFileSync(path.join(root, 'src/lib/components/DrawingSessionModal.svelte'), 'utf8');
    expect(modalSrc).not.toContain('modeTenChars');
    expect(modalSrc).not.toContain('modeThreePhrases');
    expect(modalSrc).not.toContain('session-mode-switch');
    expect(modalSrc).not.toContain('phrase-dir-pill');

    // Keep portrait rotate tip ultra-short across all 5 languages
    for (const lang of ['en', 'zh-TW', 'zh-CN', 'ja', 'ko'] as LangCode[]) {
      const tip = getDictionary(lang).phraseRotatePhoneTip;
      expect(tip.length, `rotate tip too verbose in ${lang}: ${tip}`).toBeLessThanOrEqual(32);
    }

    // Clean baseline only with ZERO ghost-character fillText overlay on multi-character phrases [R491]
    for (const dir of ['h', 'v'] as const) {
      let fills = 0, strokes = 0;
      const noop = () => {};
      renderWashiBackdrop({ clearRect: noop, fillRect: noop, save: noop, restore: noop, setLineDash: noop, beginPath: noop, moveTo: noop, lineTo: noop, stroke: () => { strokes++; }, fillText: () => { fills++; }, fillStyle: '', strokeStyle: '', lineWidth: 1 } as unknown as CanvasRenderingContext2D, 760, 260, dir);
      expect(strokes).toBe(1); expect(fills).toBe(0);
    }

    const i18nApiSrc = fs.readFileSync(path.join(root, 'src/routes/api/i18n/+server.ts'), 'utf8');
    expect(i18nApiSrc).toContain("'no-store'");
  });
});
