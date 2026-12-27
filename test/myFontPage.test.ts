import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import type {
  PersonalFontPrompt,
  PersonalFontReference,
  PersonalFontRegion,
} from '$lib/domain/personalFontTypes';
import { formatCount } from '$lib/utils/formatNumber';
import { _buildMyFontSeo, load } from '../src/routes/my-font/+page.server';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE_PATH = path.join(ROOT, 'src/routes/my-font/+page.svelte');
const PAD_PATH = path.join(ROOT, 'src/lib/components/PersonalFontPad.svelte');
const PREVIEW_PATH = path.join(ROOT, 'src/lib/components/PersonalFontPreview.svelte');
const I18N_PATH = path.join(ROOT, 'src/lib/server/data/i18nData.json');

interface MyFontModuleExports {
  MIN_PERSONAL_FONT_SAMPLES: number;
  LOCAL_SAMPLES_STORAGE_KEY: string;
  PERSONAL_FONT_REGIONS: ReadonlyArray<{ id: PersonalFontRegion; flag: string; label: string }>;
  DEFAULT_PREVIEW_SENTENCES: Record<PersonalFontRegion, string>;
  FALLBACK_PROMPTS_BY_REGION: Record<PersonalFontRegion, PersonalFontPrompt[]>;
  resolveDefaultPersonalFontRegion: (
    selectedOriginId?: string | null,
    lang?: string | null,
    storedRegion?: string | null
  ) => PersonalFontRegion;
  getDefaultPreviewSentence: (region: PersonalFontRegion) => string;
  isPanSinosphereChar: (ch: string) => boolean;
  charToGlyphId: (ch: string) => string;
  sanitizeStoredSamples: (raw: unknown) => PersonalFontReference[];
  mergePersonalFontSamples: (
    d1Refs: PersonalFontReference[],
    localRefs: PersonalFontReference[]
  ) => PersonalFontReference[];
  prioritizeReferencesForRegion: (
    samples: PersonalFontReference[],
    prompts: PersonalFontPrompt[]
  ) => PersonalFontReference[];
}

function loadPageModuleHelpers(): MyFontModuleExports {
  const src = fs.readFileSync(PAGE_PATH, 'utf8');
  const match = src.match(/<script\s+module\s+lang="ts">([\s\S]*?)<\/script>/);
  if (!match) throw new Error('Missing <script module lang="ts"> in src/routes/my-font/+page.svelte');
  const transpiled = ts.transpileModule(match[1], {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const mod: { exports: Partial<MyFontModuleExports> } = { exports: {} };
  const fn = new Function('exports', 'module', transpiled.outputText);
  fn(mod.exports, mod);
  return mod.exports as MyFontModuleExports;
}

describe('/my-font Personal Handwriting Font Generator UI', () => {
  const helpers = loadPageModuleHelpers();

  it('compiles PersonalFontPad, PersonalFontPreview, and /my-font/+page.svelte cleanly with zero warnings', () => {
    for (const filePath of [PAD_PATH, PREVIEW_PATH, PAGE_PATH]) {
      const src = fs.readFileSync(filePath, 'utf8');
      for (const target of ['client', 'server'] as const) {
        const res = compile(src, { filename: path.basename(filePath), generate: target });
        expect(res.warnings, `${path.basename(filePath)} (${target}) warnings`).toEqual([]);
      }
    }
  });

  it('returns clean SSR SEO metadata from +page.server.ts', async () => {
    const prodSeo = _buildMyFontSeo('https://sinosphere-sans.com');
    expect(prodSeo.canonical).toBe('https://sinosphere-sans.com/my-font');
    expect(prodSeo.title).toContain('Personal Handwriting Font');
    expect(prodSeo.ogImage).toBe('https://sinosphere-sans.com/og-sinosphere.png');
    expect(prodSeo.jsonLdScript).toContain('application/ld+json');
    expect(prodSeo.jsonLdScript).toContain('WebApplication');

    const stagingData = await load({
      url: new URL('https://staging.example.pages.dev/my-font'),
      locals: { isProductionHost: false },
    } as Parameters<typeof load>[0]);
    expect(stagingData).toBeTruthy();
    expect((stagingData as { seo: { canonical: string } }).seo.canonical).toBe(
      'https://staging.example.pages.dev/my-font'
    );

    const prodData = await load({
      url: new URL('https://sinosphere-sans.com/my-font'),
      locals: { isProductionHost: true },
    } as Parameters<typeof load>[0]);
    expect((prodData as { seo: { canonical: string } }).seo.canonical).toBe(
      'https://sinosphere-sans.com/my-font'
    );
  });

  it('resolves default region from selected origin, stored region, and UI language', () => {
    expect(helpers.resolveDefaultPersonalFontRegion('jp', 'zh-TW', 'cn')).toBe('jp');
    expect(helpers.resolveDefaultPersonalFontRegion('other', 'zh-TW', 'hk')).toBe('hk');
    expect(helpers.resolveDefaultPersonalFontRegion(null, 'zh-TW', null)).toBe('tw');
    expect(helpers.resolveDefaultPersonalFontRegion(null, 'zh-CN', null)).toBe('cn');
    expect(helpers.resolveDefaultPersonalFontRegion(null, 'ja', null)).toBe('jp');
    expect(helpers.resolveDefaultPersonalFontRegion(null, 'ko', null)).toBe('kr');
    expect(helpers.resolveDefaultPersonalFontRegion(null, 'en', null)).toBe('tw');
  });

  it('provides strictly Pan-Sinosphere default preview sentences for all 5 regions (R523, R524)', () => {
    const regions: PersonalFontRegion[] = ['tw', 'cn', 'hk', 'jp', 'kr'];
    for (const r of regions) {
      const sentence = helpers.getDefaultPreviewSentence(r);
      expect(sentence.length).toBeGreaterThanOrEqual(12);
      expect(/[A-Za-z0-9]/.test(sentence)).toBe(false);
    }
    expect(helpers.getDefaultPreviewSentence('tw')).toContain('ㄅ');
    expect(helpers.getDefaultPreviewSentence('cn')).toContain('风');
    expect(helpers.getDefaultPreviewSentence('hk')).toContain('嘅');
    expect(helpers.getDefaultPreviewSentence('jp')).toContain('の');
    expect(helpers.getDefaultPreviewSentence('kr')).toContain('봄');
  });

  it('filters Pan-Sinosphere characters and rejects Latin A-Z and digits (R523)', () => {
    expect(helpers.isPanSinosphereChar('愛')).toBe(true);
    expect(helpers.isPanSinosphereChar('한')).toBe(true);
    expect(helpers.isPanSinosphereChar('あ')).toBe(true);
    expect(helpers.isPanSinosphereChar('ア')).toBe(true);
    expect(helpers.isPanSinosphereChar('ㄅ')).toBe(true);
    expect(helpers.isPanSinosphereChar('A')).toBe(false);
    expect(helpers.isPanSinosphereChar('z')).toBe(false);
    expect(helpers.isPanSinosphereChar('5')).toBe(false);
    expect(helpers.isPanSinosphereChar('Ａ')).toBe(false);
    expect(helpers.isPanSinosphereChar('５')).toBe(false);
    expect(helpers.isPanSinosphereChar('中文')).toBe(false);
    expect(helpers.charToGlyphId('愛')).toBe('U+611B');
    expect(helpers.charToGlyphId('한')).toBe('U+D55C');
  });

  it('merges and deduplicates D1 and local samples with local drawings taking precedence', () => {
    const d1: PersonalFontReference[] = [
      { char: '愛', glyphId: 'U+611B', strokes: [[[100, 100], [500, 500]]], source: 'd1', region: 'tw' },
      { char: '永', glyphId: 'U+6C38', strokes: [[[200, 200], [800, 200]]], source: 'd1', region: 'tw' },
      { char: 'A', glyphId: 'U+0041', strokes: [[[100, 100], [300, 300]]], source: 'd1' },
    ];
    const local: PersonalFontReference[] = [
      {
        char: '愛',
        glyphId: 'U+611B',
        strokes: [
          [[120, 120], [520, 520]],
          [[200, 400], [700, 400]],
        ],
        source: 'drawn',
        region: 'tw',
      },
      { char: '한', glyphId: 'U+D55C', strokes: [[[150, 150], [600, 150]]], source: 'drawn', region: 'tw' },
      { char: '月', glyphId: 'U+6708', strokes: [], source: 'drawn' },
    ];

    const merged = helpers.mergePersonalFontSamples(d1, local);
    expect(merged.map((s) => s.char).sort()).toEqual(['愛', '永', '한'].sort());

    const love = merged.find((s) => s.char === '愛')!;
    expect(love.source).toBe('drawn');
    expect(love.strokes).toHaveLength(2);

    const yong = merged.find((s) => s.char === '永')!;
    expect(yong.source).toBe('d1');
  });

  it('prioritizes active region prompts before extra local and D1 drawings', () => {
    const samples: PersonalFontReference[] = [
      { char: '山', glyphId: 'U+5C71', strokes: [[[100, 100], [100, 800]]], source: 'd1' },
      { char: '川', glyphId: 'U+5DDD', strokes: [[[200, 100], [200, 800]]], source: 'drawn' },
      { char: '한', glyphId: 'U+D55C', strokes: [[[100, 200], [800, 200]]], source: 'd1' },
      { char: '愛', glyphId: 'U+611B', strokes: [[[300, 100], [700, 900]]], source: 'drawn' },
    ];
    const ordered = helpers.prioritizeReferencesForRegion(samples, helpers.FALLBACK_PROMPTS_BY_REGION.kr);
    // In KR prompts, 한 comes before 愛, followed by local drawn 川, then D1 山
    expect(ordered.map((s) => s.char)).toEqual(['한', '愛', '川', '山']);
  });

  it('verifies myriad comma formatting and required /my-font UI contracts', () => {
    expect(formatCount(6800)).toBe('6800');
    expect(formatCount(39806)).toBe('3,9806');

    const pageSrc = fs.readFileSync(PAGE_PATH, 'utf8');
    const padSrc = fs.readFileSync(PAD_PATH, 'utf8');
    const previewSrc = fs.readFileSync(PREVIEW_PATH, 'utf8');

    // Page route structure & lifecycle
    expect(pageSrc).toContain('BackButton fallbackHref="/"');
    expect(pageSrc).toContain('SeoHead');
    expect(pageSrc).toContain('id="my-font-download-btn"');
    expect(pageSrc).toContain('ss_personal_font_samples_v1');
    expect(pageSrc).toContain('fetchMyFontManifest');
    expect(pageSrc).toContain('fetchMyExistingDrawings');
    expect(pageSrc).toContain('PersonalFontEngine');
    expect(pageSrc).toContain('engine?.dispose()');
    expect(pageSrc).toContain('submitDrawingApi');
    expect(pageSrc).toContain('formatCount(');

    // Drawing pad defaults & stylus balance (R510, R518)
    expect(padSrc).toContain('showTraceGuide = $state(false)');
    expect(padSrc).toContain('STROKE_WIDTH.STYLUS_LIVE');
    expect(padSrc).toContain('trySetPointerCapture');

    // Preview rendering, weight modulation, canonical comparison, and modal integration
    expect(previewSrc).toContain('pointsToSmoothPath');
    expect(previewSrc).toContain('strokeWeights');
    expect(previewSrc).toContain('myFontCompareCanonical');
    expect(previewSrc).toContain('openCharModal');

    // All referenced myFont* i18n keys exist in all 5 locales
    const i18n = JSON.parse(fs.readFileSync(I18N_PATH, 'utf8')) as Record<string, Record<string, string>>;
    const combinedSrc = `${pageSrc}\n${padSrc}\n${previewSrc}`;
    const usedKeys = new Set(Array.from(combinedSrc.matchAll(/['"](myFont[A-Za-z0-9]+)['"]/g), (m) => m[1]));
    expect(usedKeys.size).toBeGreaterThanOrEqual(14);
    for (const [locale, dict] of Object.entries(i18n)) {
      for (const key of usedKeys) {
        expect(typeof dict[key], `missing i18n key ${key} in ${locale}`).toBe('string');
        expect(dict[key].length, `empty i18n key ${key} in ${locale}`).toBeGreaterThan(0);
      }
    }
  });
});
