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
    expect(['modeTenChars', 'modeThreePhrases', 'session-mode-switch', 'phrase-dir-pill', 'charStart}–{phraseStep.charEnd'].every((s) => !modalSrc.includes(s))).toBe(true);
    expect(modalSrc).toContain('fetchPhraseRoundApi(chosen.id, 2, seenPhrases, true)');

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
