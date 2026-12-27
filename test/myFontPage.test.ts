import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';
import {
  FALLBACK_FAMILY_NAME,
  PERSONAL_FONT_POOLS,
  PERSONAL_FONT_REGIONS,
  PERSONAL_FONT_SESSION_MIX,
  PERSONAL_FONT_STEPS,
  charToGlyphId,
  collectUncachedChars,
  isFinalPersonalFontStep,
  isPanSinosphereChar,
  isPersonalFontUnlocked,
  pickPersonalFontSession,
  resolveDefaultPersonalFontRegion,
  resolveFontNaming,
} from '$lib/domain/personalFontSession';
import type { PersonalFontRegion } from '$lib/domain/personalFontTypes';
import { formatCount } from '$lib/utils/formatNumber';
import { _buildMyFontSeo, load } from '../src/routes/my-font/+page.server';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = (p: string) => path.join(ROOT, p);
const read = (p: string) => fs.readFileSync(rel(p), 'utf8');

const PAGE = 'src/routes/my-font/+page.svelte';
const PAD = 'src/lib/components/PersonalFontPad.svelte';
const STUDIO = 'src/lib/components/PersonalFontLetterStudio.svelte';
const LETTER_PAPER = 'src/lib/components/LetterPaper.svelte';
const COMPOSER = 'src/lib/components/LetterComposerBar.svelte';
const WORKER = 'src/lib/workers/personalFontWorker.ts';
const ENGINE = 'src/lib/utils/personalFontEngine.ts';
const SESSION = 'src/lib/domain/personalFontSession.ts';
const I18N = 'src/lib/server/data/i18nData.json';

/** Small deterministic PRNG so randomized sessions are reproducible in tests. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const REGIONS = PERSONAL_FONT_REGIONS.map((r) => r.id);

describe('/my-font randomized 12-step flow + Personal Handwriting Letter Studio', () => {
  it('compiles the page, pad, Letter Studio, and shared letter components with zero warnings', () => {
    for (const file of [PAGE, PAD, STUDIO, LETTER_PAPER, COMPOSER]) {
      const src = read(file);
      for (const target of ['client', 'server'] as const) {
        const res = compile(src, { filename: path.basename(file), generate: target });
        expect(res.warnings, `${path.basename(file)} (${target}) warnings`).toEqual([]);
      }
    }
  });

  it('returns clean SSR SEO metadata from +page.server.ts', async () => {
    const prodSeo = _buildMyFontSeo('https://sinosphere-sans.com');
    expect(prodSeo.canonical).toBe('https://sinosphere-sans.com/my-font');
    expect(prodSeo.title).toContain('Personal Handwriting Font');
    expect(prodSeo.description).toContain('12');
    expect(prodSeo.jsonLdScript).toContain('WebApplication');

    const stagingData = await load({
      url: new URL('https://staging.example.pages.dev/my-font'),
      locals: { isProductionHost: false },
    } as Parameters<typeof load>[0]);
    expect((stagingData as { seo: { canonical: string } }).seo.canonical).toBe('https://staging.example.pages.dev/my-font');
  });

  it('defaults the regional standard from the UI language', () => {
    expect(REGIONS).toEqual(['tw', 'cn', 'hk', 'jp', 'kr']);
    expect(resolveDefaultPersonalFontRegion('zh-TW')).toBe('tw');
    expect(resolveDefaultPersonalFontRegion('zh-CN')).toBe('cn');
    expect(resolveDefaultPersonalFontRegion('ja')).toBe('jp');
    expect(resolveDefaultPersonalFontRegion('ko')).toBe('kr');
    expect(resolveDefaultPersonalFontRegion('en')).toBe('tw');
    expect(resolveDefaultPersonalFontRegion(null)).toBe('tw');
  });

  it('keeps rich, clean Pan-Sinosphere candidate pools for every region', () => {
    for (const region of REGIONS) {
      const mix = PERSONAL_FONT_SESSION_MIX[region];
      const pools = PERSONAL_FONT_POOLS[region];
      expect(Object.values(mix).reduce((a, b) => a + b, 0), `${region} mix`).toBe(PERSONAL_FONT_STEPS);
      for (const [script, count] of Object.entries(mix)) {
        const pool = pools[script as keyof typeof pools];
        expect(new Set(pool).size, `${region}/${script} unique`).toBe(pool.length);
        expect(pool.length, `${region}/${script} pool depth`).toBeGreaterThanOrEqual(Math.max(count * 3, 20));
        for (const ch of pool) {
          expect(isPanSinosphereChar(ch), `${region}/${script} ${ch}`).toBe(true);
          expect(ch).not.toMatch(/[A-Za-z0-9]/);
        }
      }
    }
    // Regional standards differ where the written forms differ.
    expect(PERSONAL_FONT_POOLS.tw.hanzi).toContain('學');
    expect(PERSONAL_FONT_POOLS.cn.hanzi).toContain('学');
    expect(PERSONAL_FONT_POOLS.cn.hanzi).not.toContain('學');
    expect(PERSONAL_FONT_POOLS.jp.hanzi).toContain('桜');
  });

  it('picks 12 random, unique, region-matched characters per session', () => {
    const scriptOf = (s: string) => (s === 'hiragana' || s === 'katakana' ? 'kana' : s);
    for (const region of REGIONS) {
      const session = pickPersonalFontSession(region, mulberry32(7));
      expect(session).toHaveLength(PERSONAL_FONT_STEPS);
      expect(new Set(session.map((p) => p.char)).size).toBe(PERSONAL_FONT_STEPS);
      const counts: Record<string, number> = {};
      for (const p of session) {
        expect(p.glyphId).toBe(charToGlyphId(p.char));
        const script = scriptOf(p.script);
        counts[script] = (counts[script] ?? 0) + 1;
        expect(PERSONAL_FONT_POOLS[region][script as 'hanzi']).toContain(p.char);
      }
      expect(counts).toEqual(PERSONAL_FONT_SESSION_MIX[region]);
    }
    const sig = (region: PersonalFontRegion, seed: number) =>
      pickPersonalFontSession(region, mulberry32(seed)).map((p) => p.char).join('');
    expect(sig('tw', 1)).toBe(sig('tw', 1));
    const distinct = new Set([1, 2, 3, 4, 5, 6].map((seed) => sig('tw', seed)));
    expect(distinct.size).toBeGreaterThan(4);
    expect(charToGlyphId('愛')).toBe('U+611B');
  });

  it('gates Next -> Complete at step 12 and unlocks the font only at 12 / 12', () => {
    expect(PERSONAL_FONT_STEPS).toBe(12);
    for (let i = 0; i < 11; i++) expect(isFinalPersonalFontStep(i)).toBe(false);
    expect(isFinalPersonalFontStep(11)).toBe(true);
    for (let n = 0; n < 12; n++) expect(isPersonalFontUnlocked(n)).toBe(false);
    expect(isPersonalFontUnlocked(12)).toBe(true);

    const pageSrc = read(PAGE);
    const padSrc = read(PAD);
    expect(pageSrc).toContain("isFinalStep ? t(appState.dict, 'myFontComplete') : t(appState.dict, 'next')");
    expect(pageSrc).toContain('{stepIdx + 1} / {PERSONAL_FONT_STEPS}');
    expect(pageSrc).toContain("phase === 'studio' && unlocked && engine");
    expect(pageSrc).toContain('if (!isPersonalFontUnlocked(samples.length)) return;');
    expect(pageSrc).toContain('await ensureEngine().encode(samples, region');
    expect(pageSrc).toContain("t(appState.dict, 'myFontLearning')");
    expect(pageSrc).toContain('void ensureEngine().init()');
    expect(pageSrc).toContain('appState.openCharModal(currentPrompt.char, currentPrompt.glyphId)');
    expect(pageSrc).toContain('pickPersonalFontSession(region)');
    // Next / Complete stays disabled until at least one stroke is drawn
    expect(padSrc).toMatch(/id="my-font-next-btn"\s+disabled=\{strokes\.length === 0 \|\| disabled\}/);
    for (const id of ['my-font-undo-btn', 'my-font-clear-btn', 'my-font-next-btn']) expect(padSrc).toContain(`id="${id}"`);
  });

  it('setup card has region + name (empty placeholder) + Start writing, and silently contributes samples', () => {
    const pageSrc = read(PAGE);
    expect(pageSrc).toContain('PERSONAL_FONT_REGIONS');
    expect(pageSrc).toContain('id="my-font-name-input"');
    expect(pageSrc).toContain('placeholder=""');
    expect(pageSrc).toContain('id="my-font-start-btn"');
    expect(pageSrc).toContain("t(appState.dict, 'myFontStartWriting')");
    expect(pageSrc).toMatch(/void submitDrawingApi\(\{ glyphId: prompt\.glyphId, strokes, region, meta, displayName: name\.trim\(\) \}\)\.catch/);
    expect(pageSrc).toContain('BackButton fallbackHref="/"');
    expect(pageSrc).toContain('engine?.dispose()');
  });

  it('removes every legacy control: contribute checkbox, ghost/trace toggle, history preload, custom chars, tiers, Compare canonical', () => {
    const pageSrc = read(PAGE);
    const padSrc = read(PAD);
    const studioSrc = read(STUDIO);
    const engineSrc = read(ENGINE);
    const workerSrc = read(WORKER);

    // No contribute checkbox
    expect(pageSrc).not.toContain('type="checkbox"');
    expect(pageSrc).not.toMatch(/contributeToCommunity|myFontContributeToggle/);
    // Clean pad: no ghost character, no eye/trace toggle, no Skip; subtle 回宮格 guide + balanced stylus width
    for (const banned of ['showTraceGuide', 'Trace guide', 'eye-off', "'eye'", 'ensureExtFontLoaded', 'Skip', 'existingStrokes']) {
      expect(padSrc).not.toContain(banned);
    }
    expect(padSrc).toContain("paintDrawingPad(canvasEl, cssSize, '', strokes, capture.activeStroke, 0, appState.isDark, false, liveStrokeBase, true)");
    expect(padSrc).toContain('isPenInput ? STROKE_WIDTH.STYLUS_LIVE : STROKE_WIDTH.STANDARD');
    expect(padSrc).toContain('trySetPointerCapture');
    // No D1 / localStorage preloading
    expect(engineSrc).not.toContain('fetchMyExistingDrawings');
    expect(pageSrc).not.toMatch(/fetchMyExistingDrawings|localStorage|ss_personal_font_samples_v1|getAnonIdSync/);
    expect(fs.existsSync(rel('src/routes/api/personal-font/my-drawings/+server.ts'))).toBe(false);
    // No custom character adder or 12-chip grid
    expect(pageSrc).not.toMatch(/漢字 \/ 한글|handleAddCustomChar|mf-chip|addCharInput/);
    // No hardcoded preview sentences or legacy default font name (built from parts so a repo-wide grep stays clean)
    const bannedStrings = [['My', 'Sinosphere'].join(' '), ['春風', '吹過'].join(''), ['春风', '吹过'].join('')];
    for (const src of [pageSrc, studioSrc, workerSrc, read(SESSION), read(I18N)]) {
      for (const banned of bannedStrings) expect(src).not.toContain(banned);
    }
    expect(studioSrc).toContain("let text = $state('');");
    // No Compare canonical / comparison mode
    expect(fs.existsSync(rel('src/lib/components/PersonalFontPreview.svelte'))).toBe(false);
    expect(pageSrc + studioSrc).not.toMatch(/showCompare|CompareCanonical|canonicalStrokes/);
    // Single full-BMP export path (no 6800 / 3,9806 tier selector)
    expect(pageSrc).not.toMatch(/exportTier|myFontExportCore|myFontExportFull|coreGlyphCount|6800/);
    expect(pageSrc).toContain("tier: 'bmp'");
    expect(pageSrc).toContain('formatCount(bmpCount)');
  });

  it('builds the Letter Studio from the native letter pieces with debounced, cached personal glyphs', () => {
    const studioSrc = read(STUDIO);
    for (const tok of [
      "import LetterComposerBar from './LetterComposerBar.svelte'",
      "import LetterPaper from './LetterPaper.svelte'",
      "import '$lib/styles/letter.css'",
      'buildLetterTimeline(text, personalAtlas, metaByChar)',
      'planIncrementalPlayback',
      'timelinePlaybackTokens',
      'getPaperTheme',
      'getSealTheme',
      'const PREVIEW_DEBOUNCE_MS = 140;',
      '.preview(batch, region, samples)',
      'collectUncachedChars(currentText, requested)',
      'let from = $state(untrack(() => displayName.trim()));',
      'attributionOverride={attribution}',
      'hideMissingDraw',
      "heading={t(dict, 'myFontStudioHeading')}",
      'id="my-font-letter-preview-btn"',
      'id="my-font-letter-envelope-btn"',
      'envelope-seal',
      'handleOpenEnvelope',
    ]) {
      expect(studioSrc, tok).toContain(tok);
    }

    const pageSrc = read(PAGE);
    expect(pageSrc).toContain('<PersonalFontLetterStudio');
    expect(pageSrc).toContain('id="my-font-download-btn"');
    expect(pageSrc).toContain('id="my-font-restart-btn"');
    expect(pageSrc).toContain("t(appState.dict, 'myFontUnlockNote')");
    expect(pageSrc).toContain("t(appState.dict, 'myFontInstallTip')");
    expect(pageSrc).toContain('engine?.cancel()');
    // Font card facts are separate spans spaced by layout (no middle-dot concatenation)
    expect(pageSrc).toContain("<span>{formatCount(bmpCount)} {t(appState.dict, 'myFontGlyphsUnit')}</span>");
    expect(pageSrc).toContain('<span>{region.toUpperCase()}</span>');
    expect(pageSrc).not.toContain(' · ');
  });

  it('collects only unique, uncached Pan-Sinosphere characters for decoding', () => {
    expect(collectUncachedChars('春天 Spring 2026 春！ㄅ한', new Set())).toEqual(['春', '天', '！', 'ㄅ', '한']);
    expect(collectUncachedChars('春天花', new Set(['春']))).toEqual(['天', '花']);
    expect(collectUncachedChars('春天花', { 天: null })).toEqual(['春', '花']);
    expect(isPanSinosphereChar('A')).toBe(false);
    expect(isPanSinosphereChar('７')).toBe(false);
    expect(isPanSinosphereChar('𰻞')).toBe(false);
    expect(isPanSinosphereChar('ˇ')).toBe(true);
  });

  it('upgrades the worker: ASCII-safe Handwriting fallback name, 240-char preview cache per style, 12-reference error', () => {
    expect(resolveFontNaming('小明')).toEqual({ familyName: FALLBACK_FAMILY_NAME, filename: '小明.ttf' });
    expect(FALLBACK_FAMILY_NAME).toBe('Handwriting');
    expect(resolveFontNaming('Evan Liu')).toEqual({ familyName: 'Evan Liu', filename: 'Evan Liu.ttf' });
    expect(resolveFontNaming('Evan 小明')).toEqual({ familyName: 'Evan', filename: 'Evan 小明.ttf' });
    expect(resolveFontNaming('')).toEqual({ familyName: 'Handwriting', filename: 'Handwriting.ttf' });
    expect(resolveFontNaming('a/b:c')).toEqual({ familyName: 'a/b:c', filename: 'abc.ttf' });

    const workerSrc = read(WORKER);
    expect(workerSrc).toContain('const MAX_PREVIEW_CHARS = 240;');
    expect(workerSrc).toContain('Array.from(text).slice(0, MAX_PREVIEW_CHARS)');
    expect(workerSrc).toMatch(/cachedStyleKey = [^\n]+\n\s+decodedGlyphCache\.clear\(\);/);
    expect(workerSrc).toContain('decodedGlyphCache.has(cp)');
    expect(workerSrc).toContain('resolveFontNaming(opts.familyName)');
    expect(workerSrc).toContain('Write all 12 characters');
    expect(workerSrc).not.toContain('Draw at least 4');
    expect(workerSrc).not.toContain('39,806');
  });

  it('keeps LetterPaper and LetterComposerBar 100% backward compatible for /letter', () => {
    const paperSrc = read(LETTER_PAPER);
    expect(paperSrc).toContain('attributionOverride?: string;');
    expect(paperSrc).toContain('hideMissingDraw?: boolean;');
    expect(paperSrc).toContain('attributionOverride = undefined, hideMissingDraw = false,');
    expect(paperSrc).toContain("t(dict, 'letterWrittenBy'");
    expect(paperSrc).toContain('onDrawMissing(tok.meta!)');
    const composerSrc = read(COMPOSER);
    expect(composerSrc).toContain('heading?: string;');
    expect(composerSrc).toContain("{heading ?? t(dict, 'letterTitle')}");
    // /letter keeps using the shared components without the new optional props
    const letterViewSrc = read('src/lib/components/LetterView.svelte');
    expect(letterViewSrc).not.toContain('attributionOverride');
    expect(letterViewSrc).not.toContain('hideMissingDraw');
    expect(letterViewSrc).toContain('onDrawMissing={openQuickDraw}');
  });

  it('formats glyph counts with myriad commas and ships every myFont* key in all 5 locales', () => {
    expect(formatCount(39806)).toBe('3,9806');

    const i18n = JSON.parse(read(I18N)) as Record<string, Record<string, string>>;
    expect(Object.keys(i18n).sort()).toEqual(['en', 'ja', 'ko', 'zh-CN', 'zh-TW']);
    const combined = [PAGE, PAD, STUDIO].map(read).join('\n');
    const usedKeys = new Set(Array.from(combined.matchAll(/['"](myFont[A-Za-z0-9]+)['"]/g), (m) => m[1]));
    expect(usedKeys.size).toBeGreaterThanOrEqual(14);
    const obsolete = [
      'myFontCompareCanonical', 'myFontContributeToggle', 'myFontExportCore', 'myFontExportFull',
      'myFontSaveSample', 'myFontNeedMoreSamples', 'myFontSamplesTitle', 'myFontTypePlaceholder', 'myFontFamilyLabel',
    ];
    for (const [locale, dict] of Object.entries(i18n)) {
      for (const key of [...usedKeys, 'letterPreview', 'letterPreviewEnvelope', 'next', 'retry', 'playInspectChar']) {
        expect(typeof dict[key], `missing i18n key ${key} in ${locale}`).toBe('string');
        expect(dict[key].length, `empty i18n key ${key} in ${locale}`).toBeGreaterThan(0);
      }
      for (const key of obsolete) expect(dict[key], `obsolete ${key} in ${locale}`).toBeUndefined();
      expect(dict.myFontNamedStyle).toContain('{name}');
      expect(dict.myFontUnlockNote).toContain('.ttf');
    }
  });
});
