import { describe, expect, it } from 'vitest';
import { getDictionary } from '$lib/server/i18n';
import { analyzePhraseCapture } from '$lib/domain/phraseAnalysis';
import type { PhraseStrokeInput } from '$lib/domain/phraseCodec';
import { buildLetterTimeline } from '$lib/utils/letterShare';
import { buildRowALayout, buildRowBLayout, buildThumbnailSvg } from '$lib/utils/phraseLabSvg';
import type { AtlasEntry, GlyphMeta, LangCode } from '$lib/types';

const PHRASE_I18N_KEYS = [
  'modeTenChars', 'modeThreePhrases', 'phrasesTitle', 'phrasesTabPad', 'phrasesTabLab',
  'phraseDirH', 'phraseDirV', 'phraseDirHShort', 'phraseDirVShort', 'phraseGuideBlank',
  'phraseGuideBaseline', 'phraseReplay', 'phraseSaveNext', 'phraseSaveInspect',
  'phraseCustomPlaceholder', 'phraseCustomUse', 'phraseWriteCta', 'phraseWriteOnPad',
  'phraseRowA', 'phraseRowB', 'phraseOverlayCalipers', 'phraseOverlayBoxes',
  'phraseMetricKerning', 'phraseMetricBaseline', 'phraseMetricPause', 'phraseMetricHz',
  'phraseTimelineTitle', 'phraseCrowdKerningTitle', 'phraseRecentTitle',
  'phraseTryLetter', 'phraseDownloadTtf', 'phraseDoneTitle', 'phraseOpenLab',
] as const;

describe('Track 2 Phrase Studio i18n, Kerning Integration & Specimen SVG', () => {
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

    // 1x real-time stroke pacing strictly unchanged [R449]
    expect(kerned.steps).toEqual(base.steps);
    // Clamped kerning on consecutive pair 一|路
    expect(kerned.lines[0][0].kernEm).toBeUndefined();
    expect(kerned.lines[0][1].kernEm).toBe(-0.32);
    // Reset across space and newline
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
});
