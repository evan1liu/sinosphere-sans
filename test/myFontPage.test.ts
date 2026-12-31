import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';
import {
  FALLBACK_FAMILY_NAME,
  PERSONAL_FONT_MAX_SAMPLES,
  PERSONAL_FONT_POOLS,
  PERSONAL_FONT_REGIONS,
  PERSONAL_FONT_SESSION_MIX,
  PERSONAL_FONT_STEPS,
  canAddPersonalFontSample,
  charToGlyphId,
  collectUncachedChars,
  isPanSinosphereChar,
  isPersonalFontComplete,
  isPersonalFontUnlocked,
  pickPersonalFontRefinePrompt,
  pickPersonalFontSession,
  resolveDefaultPersonalFontRegion,
  resolveFontNaming,
} from '$lib/domain/personalFontSession';
import { formatCount } from '$lib/utils/formatNumber';
import { _buildMyFontSeo, load } from '../src/routes/my-font/+page.server';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = (p: string) => path.join(ROOT, p);
const read = (p: string) => fs.readFileSync(rel(p), 'utf8');

const PAGE = 'src/routes/my-font/+page.svelte';
const PAD = 'src/lib/components/PersonalFontPad.svelte';
const REFINE = 'src/lib/components/PersonalFontRefine.svelte';
const STUDIO = 'src/lib/components/PersonalFontLetterStudio.svelte';
const LETTER_PAPER = 'src/lib/components/LetterPaper.svelte';
const COMPOSER = 'src/lib/components/LetterComposerBar.svelte';
const HERO = 'src/lib/components/SpecimenHero.svelte';
const LETTER_PAGE = 'src/routes/letter/+page.svelte';
const LETTER_CSS = 'src/lib/styles/letter.css';
const WORKER = 'src/lib/workers/personalFontWorker.ts';
const ENGINE = 'src/lib/utils/personalFontEngine.ts';
const SESSION = 'src/lib/domain/personalFontSession.ts';
const TYPES = 'src/lib/domain/personalFontTypes.ts';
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

/** Slice of a source file from `start` up to (not including) `end`. */
function sliceBetween(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  expect(i, `missing ${start}`).toBeGreaterThanOrEqual(0);
  const j = src.indexOf(end, i + start.length);
  expect(j, `missing ${end} after ${start}`).toBeGreaterThan(i);
  return src.slice(i, j);
}

describe('/my-font R545 live write -> overlay-compare -> adapt loop + Letter Studio + .ttf download', () => {
  it('compiles the page, pad, Refine loop, Letter Studio, hero, /letter redirect, and shared letter components with zero warnings', () => {
    for (const file of [PAGE, PAD, REFINE, STUDIO, LETTER_PAPER, COMPOSER, HERO, LETTER_PAGE]) {
      const src = read(file);
      for (const target of ['client', 'server'] as const) {
        const res = compile(src, { filename: path.basename(file), generate: target });
        expect(res.warnings, `${path.basename(file)} (${target}) warnings`).toEqual([]);
      }
    }
  }, 20_000);

  it('returns clean SSR SEO metadata from +page.server.ts', async () => {
    const prodSeo = _buildMyFontSeo('https://sinosphere-sans.com');
    expect(prodSeo.canonical).toBe('https://sinosphere-sans.com/my-font');
    expect(prodSeo.title).toContain('Personal Handwriting Font');
    expect(prodSeo.description).toContain('Pan-Sinosphere');
    expect(prodSeo.jsonLdScript).toContain('WebApplication');

    const stagingData = await load({
      url: new URL('https://staging.example.pages.dev/my-font'),
      locals: { isProductionHost: false, myFontEnabled: true },
    } as Parameters<typeof load>[0]);
    const loaded = stagingData as { seo: { canonical: string }; sessionSeed: number };
    expect(loaded.seo.canonical).toBe('https://staging.example.pages.dev/my-font');
    expect(Number.isInteger(loaded.sessionSeed)).toBe(true);
    expect(loaded.sessionSeed).toBeGreaterThanOrEqual(0);
  });

  it('orders regions in canonical population order [cn, jp, kr, tw, hk] (R548) and defaults from origin or UI language', () => {
    expect(REGIONS).toEqual(['cn', 'jp', 'kr', 'tw', 'hk']);
    expect(PERSONAL_FONT_REGIONS.map((r) => r.flag)).toEqual(['🇨🇳', '🇯🇵', '🇰🇷', '🇹🇼', '🇭🇰']);
    expect(resolveDefaultPersonalFontRegion('zh-CN')).toBe('cn');
    expect(resolveDefaultPersonalFontRegion('ja')).toBe('jp');
    expect(resolveDefaultPersonalFontRegion('ko')).toBe('kr');
    expect(resolveDefaultPersonalFontRegion('zh-TW')).toBe('tw');
    expect(resolveDefaultPersonalFontRegion('zh-HK')).toBe('hk');
    expect(resolveDefaultPersonalFontRegion('en')).toBe('tw');
    expect(resolveDefaultPersonalFontRegion(null)).toBe('tw');
    // Already-selected country/origin takes precedence over UI language
    expect(resolveDefaultPersonalFontRegion('en', 'jp')).toBe('jp');
    expect(resolveDefaultPersonalFontRegion('en', 'cn')).toBe('cn');
    expect(resolveDefaultPersonalFontRegion('zh-TW', 'kr')).toBe('kr');
    expect(resolveDefaultPersonalFontRegion('ja', 'other')).toBe('jp');
  });

  it('unlocks personal font export/live-adapt starting from character #1, hard-caps sessions at 30 characters, and preserves rich Pan-Sinosphere pools', () => {
    expect(PERSONAL_FONT_STEPS).toBe(30);
    expect(PERSONAL_FONT_MAX_SAMPLES).toBe(30);
    expect(isPersonalFontUnlocked(0)).toBe(false);
    expect(isPersonalFontUnlocked(1)).toBe(true);
    expect(isPersonalFontUnlocked(30)).toBe(true);
    expect(isPersonalFontComplete(0)).toBe(false);
    expect(isPersonalFontComplete(29)).toBe(false);
    expect(isPersonalFontComplete(30)).toBe(true);
    expect(isPersonalFontComplete(31)).toBe(true);
    expect(canAddPersonalFontSample(0)).toBe(true);
    expect(canAddPersonalFontSample(29)).toBe(true);
    expect(canAddPersonalFontSample(30)).toBe(false);

    for (const region of REGIONS) {
      const mix = PERSONAL_FONT_SESSION_MIX[region];
      const pools = PERSONAL_FONT_POOLS[region];
      const total = mix.hanzi + mix.hangul + mix.kana + mix.bopomofo;
      expect(total, `${region} mix sum`).toBe(PERSONAL_FONT_STEPS);
      const totalPoolSize = pools.hanzi.length + pools.hangul.length + pools.kana.length + pools.bopomofo.length;
      expect(totalPoolSize, `${region} pool headroom`).toBeGreaterThanOrEqual(120);
      for (const script of ['hanzi', 'hangul', 'kana', 'bopomofo'] as const) {
        expect(pools[script].length, `${region}.${script} >= 2x mix`).toBeGreaterThanOrEqual(mix[script] * 2);
        expect(new Set(pools[script]).size, `${region}.${script} unique`).toBe(pools[script].length);
        for (const ch of pools[script]) expect(isPanSinosphereChar(ch), `${region}.${script}:${ch}`).toBe(true);
      }
    }
  });

  it('randomizes balanced 30-character queues and picks unseen refinement prompts without duplicates', () => {
    for (const region of REGIONS) {
      const a = pickPersonalFontSession(region, mulberry32(101));
      const b = pickPersonalFontSession(region, mulberry32(202));
      expect(a).toHaveLength(PERSONAL_FONT_STEPS);
      expect(new Set(a.map((p) => p.char)).size).toBe(PERSONAL_FONT_STEPS);
      expect(a.map((p) => p.char)).not.toEqual(b.map((p) => p.char));
      for (const p of a) expect(p.glyphId).toBe(charToGlyphId(p.char));

      const excluded = new Set(a.map((p) => p.glyphId));
      const rng = mulberry32(303);
      for (let i = 0; i < 34; i++) {
        const next = pickPersonalFontRefinePrompt(region, excluded, rng);
        expect(excluded.has(next.glyphId), `${region} refine prompt #${i} unseen`).toBe(false);
        expect(next.glyphId).toBe(charToGlyphId(next.char));
        excluded.add(next.glyphId);
      }
      // Graceful fallback when every pool glyph is excluded
      const pools = PERSONAL_FONT_POOLS[region];
      const allExcluded = new Set(
        [...pools.hanzi, ...pools.hangul, ...pools.kana, ...pools.bopomofo].map(charToGlyphId)
      );
      const fallback = pickPersonalFontRefinePrompt(region, allExcluded, rng);
      expect(isPanSinosphereChar(fallback.char)).toBe(true);
    }
  });

  it('starts directly into the write -> overlay-compare -> live-adapt loop from character #1 (no upfront setup or 30-tile screen, #3799)', () => {
    const pageSrc = read(PAGE);
    const refineSrc = read(REFINE);
    const padSrc = read(PAD);

    // No upfront setup phase, no Start writing gate, no 30-tile selector screen, no blocking learning screen.
    expect(pageSrc).not.toContain('id="my-font-setup"');
    expect(pageSrc).not.toContain('id="my-font-start-btn"');
    expect(pageSrc).not.toContain('id="my-font-writing"');
    expect(pageSrc).not.toContain('id="my-font-char-selector"');
    expect(pageSrc).not.toContain('id="my-font-generate-btn"');
    expect(pageSrc).not.toContain('id="my-font-learning"');
    expect(pageSrc).not.toContain("phase === 'setup'");
    expect(pageSrc).not.toContain("phase === 'write'");
    expect(pageSrc).not.toContain('mf-tile');

    // Lands straight into PersonalFontRefine with region auto-defaulted; top studio tab bar is removed so Write a Letter is never shown before 30 chars.
    expect(pageSrc).not.toContain('id="my-font-tab-refine"');
    expect(pageSrc).not.toContain('id="my-font-tab-letter"');
    expect(pageSrc).not.toContain('mf-studio-tabs');
    expect(pageSrc).toContain('resolveDefaultPersonalFontRegion(appState.lang, appState.selectedOriginId)');
    expect(pageSrc).toContain('{#if showWritingPanel}');
    expect(pageSrc).toContain('<PersonalFontRefine');
    expect(pageSrc).toContain('onSampleAdded={handleSampleAdded}');
    expect(pageSrc).toContain('onComplete={handleWritingComplete}');

    // Live re-encoding from character #1 strictly capped at 30 + silent dataset contribution.
    const addFn = sliceBetween(pageSrc, 'async function handleSampleAdded(', 'function handleWritingComplete(');
    expect(addFn).toContain('if (!canAddPersonalFontSample(samples.length)) return;');
    expect(addFn).toContain('submitSampleContribution(sample, capture)');
    expect(addFn).toContain('.slice(0, PERSONAL_FONT_MAX_SAMPLES)');
    expect(addFn).toContain('await engine.encode(nextSamples, region)');

    // Compact Write a Letter button & Letter Studio are strictly gated behind 30-character completion.
    expect(pageSrc).toContain('const allCharactersDone = $derived(isPersonalFontComplete(samples.length));');
    expect(pageSrc).toContain('const showWritingPanel = $derived(!writingCompleted);');
    expect(pageSrc).toContain('const canWriteLetter = $derived(allCharactersDone && writingCompleted);');
    expect(pageSrc).toContain('{#if canWriteLetter}');
    expect(pageSrc).toContain('id="my-font-write-letter-btn"');
    expect(pageSrc).toContain('{#if canWriteLetter && letterStudioOpen}');
    expect(pageSrc).toContain('transition:slide=');

    // Refine component enforces the 30-character hard cap: never offers a 31st character and swaps Next for Finish at 30.
    expect(refineSrc).toContain('pickPersonalFontSession');
    expect(refineSrc).toContain('pickPersonalFontRefinePrompt');
    expect(refineSrc).toContain('engine.preview([target.char], targetRegion, targetSamples)');
    expect(refineSrc).toContain('if (pred === null && predictionPromise)');
    expect(refineSrc).toContain('comparedPredicted = pred;');
    expect(refineSrc).not.toContain('fitBox(pred)');
    expect(refineSrc).toContain('comparedActual = fitBox(rawStrokes);');
    expect(refineSrc).toContain('onSampleAdded(sample, capture)');
    expect(refineSrc).toContain('id="my-font-refine-compare-btn"');
    expect(refineSrc).toContain('id="my-font-refine-next-btn"');
    expect(refineSrc).toContain('id="my-font-refine-finish-btn"');
    expect(refineSrc).toContain("{#if step === 'write' && !isComplete}");
    const nextFn = sliceBetween(refineSrc, 'function handleNext(', 'function handleFinish(');
    expect(nextFn).toContain('if (isPersonalFontComplete(samples.length) || samples.length >= PERSONAL_FONT_MAX_SAMPLES)');
    expect(nextFn).toContain('onComplete?.();');
    expect(nextFn).toContain('return;');

    // Clean drawing pad controls (only Undo + Clear)
    for (const id of ['my-font-undo-btn', 'my-font-clear-btn']) expect(padSrc).toContain(`id="${id}"`);
    expect(pageSrc).toContain('BackButton fallbackHref="/"');
    expect(pageSrc).toContain('engine.dispose()');
  });

  it('shows overlapping view ONLY (no side-by-side view or mode toggle, #3800) and removes the instructional subtitle (#3801)', () => {
    const refineSrc = read(REFINE);

    // Overlapping view only (#3800)
    expect(refineSrc).toContain('id="my-font-refine-overlay-box"');
    expect(refineSrc).toContain('class="mf-overlay-predicted"');
    expect(refineSrc).toContain('class="mf-overlay-actual"');
    expect(refineSrc).toContain('class="mf-overlay-legend"');
    expect(refineSrc).toContain("label('myFontRefinePredicted', 'Predicted')");
    expect(refineSrc).toContain("label('myFontRefineActual', 'You wrote')");

    // Side-by-side view and mode toggle completely deleted (#3800)
    for (const removed of [
      'my-font-refine-mode-side',
      'my-font-refine-mode-overlay',
      'my-font-refine-side-grid',
      'compareMode',
      'mf-mode-seg',
      'mf-compare-grid',
      'myFontRefineSideBySide',
      'myFontRefineOverlay',
      'GlyphSvg',
    ]) {
      expect(refineSrc, `side-by-side artifact "${removed}" must be removed`).not.toContain(removed);
    }

    // Instructional subtitle above the drawing pad completely deleted (#3801, R270)
    for (const removed of ['myFontRefineHint', 'mf-refine-hint', 'compare it with our prediction']) {
      expect(refineSrc, `subtitle "${removed}" must be removed`).not.toContain(removed);
    }

    // Zero ghost trace toggles, zero negative telemetry percentages, zero middle dots, zero color: var(--on-ink).
    for (const banned of ['showTraceGuide', 'ghostChar', ' · ', 'color: var(--on-ink)', 'My Sinosphere']) {
      expect(refineSrc).not.toContain(banned);
    }
  });

  it('gates the simplified 30/30 completion card behind completion, centers Write a Letter + Download .ttf under one action title, puts ONLY the compact regional standard picker below, and removes font name & clutter', () => {
    const pageSrc = read(PAGE);
    const studioSrc = read(STUDIO);
    const gatedDownloadStage = sliceBetween(pageSrc, '{#if canWriteLetter}', '{#if canWriteLetter && letterStudioOpen}');
    const downloadSrc = sliceBetween(gatedDownloadStage, '<section class="lab-panel mf-download-card', '</section>');

    // Entire completion/download card is strictly gated behind canWriteLetter (30/30 completion)
    // and centers vertically + horizontally with compact card proportions while Letter Studio is closed
    expect(pageSrc).toContain('const isReadyCentered = $derived(canWriteLetter && !letterStudioOpen);');
    expect(pageSrc).toContain("isReadyCentered ? 'is-ready-centered' : ''");
    expect(gatedDownloadStage).toContain('class="mf-download-stage {isReadyCentered ? \'is-centered\' : \'\'}"');
    expect(gatedDownloadStage).toContain('transition:slide=');

    const downloadStageRule = sliceBetween(pageSrc, '.mf-download-stage {', '}');
    expect(downloadStageRule).toContain('display: flex;');
    expect(downloadStageRule).toContain('justify-content: center;');

    const centeredStageRule = sliceBetween(pageSrc, '.mf-download-stage.is-centered {', '}');
    expect(centeredStageRule).toContain('flex: 1;');
    expect(centeredStageRule).toContain('align-items: center;');
    expect(centeredStageRule).toContain('margin-top: 0;');

    const downloadCardRule = sliceBetween(pageSrc, '.mf-download-card {', '}');
    expect(downloadCardRule).toContain('width: min(100%, 456px);');
    expect(downloadCardRule).toContain('gap: 16px;');
    expect(downloadCardRule).toContain('padding: 24px 24px 18px;');

    // Single action-oriented title replaces "Learned from 30 characters" and "30 / 30"
    expect(downloadSrc).toContain('id="my-font-ready-title"');
    expect(downloadSrc).toContain("label('myFontReadyTitle', 'Write a letter or download your font')");
    for (const removed of [
      'my-font-complete-status',
      'myFontRefineTrainedCount',
      'Learned from {n} characters',
      'PERSONAL_FONT_STEPS',
      'mf-complete-row',
      'mf-complete-count',
    ]) {
      expect(downloadSrc, `old completion header artifact "${removed}" must be removed`).not.toContain(removed);
    }

    // Primary hero focus: single title -> Write a Letter + Download .ttf BEFORE compact regional standard bar
    const titleIdx = downloadSrc.indexOf('id="my-font-ready-title"');
    const letterBtnIdx = downloadSrc.indexOf('id="my-font-write-letter-btn"');
    const downloadBtnIdx = downloadSrc.indexOf('id="my-font-download-btn"');
    const optionsIdx = downloadSrc.indexOf('class="mf-download-options"');
    const regionIdx = downloadSrc.indexOf('id="my-font-region-selector"');
    expect(titleIdx).toBeGreaterThanOrEqual(0);
    expect(letterBtnIdx).toBeGreaterThan(titleIdx);
    expect(downloadBtnIdx).toBeGreaterThan(letterBtnIdx);
    expect(optionsIdx).toBeGreaterThan(downloadBtnIdx);
    expect(regionIdx).toBeGreaterThan(optionsIdx);

    // Compact secondary control: regional standard pills only
    expect(downloadSrc).toContain('PERSONAL_FONT_REGIONS');
    expect(downloadSrc).toContain('myFontRegionLabel');
    expect(downloadSrc).toContain('handleRegionChange(opt.id)');

    // Custom font name input & label and completion clutter completely removed everywhere in /my-font
    expect(pageSrc).not.toMatch(/<input\b/);
    for (const removed of [
      'my-font-name-input',
      'mf-option-name',
      'mf-name-input',
      'myFontNameOptionalLabel',
      'myFontNamedStyle',
      'displayName={',
      'myFontYourStyle',
      'myFontGlyphsUnit',
      'mf-font-id',
      'mf-font-name',
      'mf-font-meta',
      'fontDisplayName',
      'my-font-restart-btn',
      'mf-restart-row',
      'myFontRestart',
      'handleRestart',
    ]) {
      expect(pageSrc, `removed completion card artifact "${removed}" must not exist in +page.svelte`).not.toContain(removed);
    }

    // None of the completion card controls appear before the {#if canWriteLetter} completion gate
    const beforeGate = pageSrc.slice(0, pageSrc.indexOf('{#if canWriteLetter}'));
    for (const gatedToken of [
      'mf-download-card',
      'my-font-ready-title',
      'my-font-region-selector',
      'my-font-download-btn',
      'my-font-write-letter-btn',
    ]) {
      expect(beforeGate, `${gatedToken} must not render before 30/30 completion`).not.toContain(gatedToken);
    }

    const downloadFn = sliceBetween(pageSrc, 'async function handleDownload(', 'onMount(');
    expect(downloadFn).toContain('if (!canWriteLetter || !unlocked || building) return;');
    expect(downloadFn).not.toContain('familyName');

    // Switching region re-encodes live and invalidates stale Letter Studio glyphs
    const regionFn = sliceBetween(pageSrc, 'function handleRegionChange(', 'function triggerBlobDownload(');
    expect(regionFn).toContain('regionUserPicked = true;');
    expect(regionFn).toContain('clearBuildResult();');
    expect(regionFn).toContain('engine');
    expect(regionFn).toContain('.encode(samples, nextRegion)');
    expect(studioSrc).toContain('`${region}:${samples.length}');
    expect(pageSrc).toContain('triggerBlobDownload(downloadUrl, res.filename);');
  });

  it('merges Write a Letter into /my-font: removes #hero-letter-cta, redirects bare /letter, and fixes loading placeholder', () => {
    const heroSrc = read(HERO);
    expect(heroSrc).not.toContain('id="hero-letter-cta"');
    expect(heroSrc).toContain('id="hero-my-font-cta"');

    const letterPageSrc = read(LETTER_PAGE);
    expect(letterPageSrc).toContain('/my-font?tab=letter');
    expect(letterPageSrc).toContain('goto(target, { replaceState: true })');
    expect(letterPageSrc).toContain('<LetterView');

    const letterCss = read(LETTER_CSS);
    const loadingRule = sliceBetween(letterCss, '.letter-glyph-cell.is-loading-glyph {', '}');
    expect(loadingRule).toContain('opacity: 0;');
    expect(loadingRule).toContain('border-color: transparent;');
    expect(loadingRule).toContain('background: transparent;');
    expect(loadingRule).toContain('pointer-events: none;');
    expect(letterCss).not.toMatch(/is-loading-glyph[\s\S]*opacity:\s*0\.34/);
    expect(letterCss).not.toContain(":root[data-theme='dark'] .letter-glyph-cell.is-loading-glyph");

    const studioSrc = read(STUDIO);
    expect(studioSrc).toContain('for (const ch of batch) {');
    expect(studioSrc).toContain('if (!(ch in nextMeta)) nextMeta[ch] = null;');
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
    for (const banned of ['showTraceGuide', 'Trace guide', 'eye-off', "'eye'", 'ensureExtFontLoaded', 'Skip', 'existingStrokes', 'ghostChar']) {
      expect(padSrc).not.toContain(banned);
      expect(pageSrc).not.toContain(banned);
    }
    expect(padSrc).toContain("paintDrawingPad(canvasEl, cssSize, '', strokes, capture.activeStroke, 0, appState.isDark, false, liveStrokeBase, true)");
    expect(padSrc).toContain('isPenInput ? STROKE_WIDTH.STYLUS_LIVE : STROKE_WIDTH.STANDARD');
    expect(padSrc).toContain('trySetPointerCapture');
    // No D1 / localStorage preloading
    expect(engineSrc).not.toContain('fetchMyExistingDrawings');
    expect(pageSrc).not.toMatch(/fetchMyExistingDrawings|localStorage|ss_personal_font_samples_v1|getAnonIdSync|fetch\(/);
    expect(pageSrc).toContain('let samples = $state.raw<PersonalFontReference[]>([]);');
    expect(fs.existsSync(rel('src/routes/api/personal-font/my-drawings/+server.ts'))).toBe(false);
    // No custom character adder or 12-chip grid
    expect(pageSrc).not.toMatch(/漢字 \/ 한글|\+ 漢字|handleAddCustomChar|mf-chip|addCharInput|customChar/);
    // No hardcoded preview sentences or legacy default font name
    const bannedStrings = [['My', 'Sinosphere'].join(' '), ['春風', '吹過'].join(''), ['春风', '吹过'].join('')];
    for (const src of [pageSrc, padSrc, studioSrc, workerSrc, engineSrc, read(SESSION), read(TYPES), read(I18N)]) {
      for (const banned of bannedStrings) expect(src).not.toContain(banned);
    }
    expect(studioSrc).toContain("let text = $state('');");
    // No Compare canonical / comparison mode
    expect(fs.existsSync(rel('src/lib/components/PersonalFontPreview.svelte'))).toBe(false);
    expect(pageSrc + studioSrc).not.toMatch(/showCompare|CompareCanonical|canonicalStrokes/);
    // Single full-BMP export path (no 6800 / 3,9806 tier selector)
    expect(pageSrc).not.toMatch(/exportTier|myFontExportCore|myFontExportFull|coreGlyphCount|6800/);
    expect(pageSrc).toContain("tier: 'bmp'");
    expect(pageSrc).toContain('formatCount(buildProgress.total)');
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
      'const PREVIEW_DEBOUNCE_MS = 90;',
      '.preview(batch, currentRegion, currentSamples)',
      'collectUncachedChars(currentText, requested)',
      "let from = $state('');",
      "const attribution = $derived(t(dict, 'myFontYourStyle'));",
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

    expect(studioSrc).not.toContain('displayName');
    expect(studioSrc).not.toContain('myFontNamedStyle');

    const pageSrc = read(PAGE);
    expect(pageSrc).toContain('<PersonalFontLetterStudio');
    expect(pageSrc).toContain('id="my-font-download-btn"');
    expect(pageSrc).not.toContain('id="my-font-restart-btn"');
    expect(pageSrc).not.toContain('myFontUnlockNote');
    expect(pageSrc).toContain("t(appState.dict, 'myFontInstallTip')");
    expect(pageSrc).toContain('engine.cancel()');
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

  it('wires V5.1 hierarchical affine + flow worker inference: fitBox normalization, partial Hungarian alignment, 0-shot char #1 prior, serialized encoder, and neural-only decoding', () => {
    const workerSrc = read(WORKER);
    const typesSrc = read(TYPES);
    const studioSrc = read(STUDIO);
    const engineSrc = read(ENGINE);
    const assetRouteSrc = read('src/routes/api/personal-font/asset/[name]/+server.ts');

    // Verbatim-copy bypass and its flag are gone everywhere.
    for (const src of [workerSrc, typesSrc, studioSrc, read(PAGE), engineSrc]) {
      expect(src).not.toMatch(/userRefByCp|isUserReference|userRef\b/);
    }
    expect(workerSrc).not.toMatch(/strokes: (ref|r|userRef)\.strokes/);

    // V5.2 isolated R2 prefix & manifest/ONNX asset wiring (keeping V5.1 & V4 routes intact for rollback)
    expect(assetRouteSrc).toContain("personal-font/v5.2/manifest_v5_2.json");
    expect(assetRouteSrc).toContain("personal-font/v5.2/encoder_v5_2_int8.onnx");
    expect(assetRouteSrc).toContain("personal-font/v5.2/flow_base_v5_2.onnx");
    expect(assetRouteSrc).toContain("personal-font/v5.2/flow_step_v5_2_int8.onnx");
    expect(assetRouteSrc).toContain("personal-font/v5.1/manifest_v5_1.json");
    expect(assetRouteSrc).toContain("personal-font/v4/manifest_v4.json");
    expect(engineSrc).toContain('/api/personal-font/asset/manifest_v5_2.json');
    expect(workerSrc).toContain("const ENCODER_ASSET = 'encoder_v5_2_int8.onnx';");
    expect(workerSrc).toContain("const FLOW_BASE_ASSET = 'flow_base_v5_2.onnx';");
    expect(workerSrc).toContain("const FLOW_STEP_ASSET = 'flow_step_v5_2_int8.onnx';");
    expect(workerSrc).toContain('await fetchCachedBinary(ENCODER_ASSET, modelVersion)');
    expect(workerSrc).toContain('await fetchCachedBinary(FLOW_BASE_ASSET, modelVersion)');
    expect(workerSrc).toContain('await fetchCachedBinary(FLOW_STEP_ASSET, modelVersion)');
    expect(workerSrc).toContain('resolveModelConfig()');

    // encodeWriterStyle: fitBox + resampleCanvasStrokes + V5.1 partial Hungarian alignment + writer_region + serialized runEncoder + K=1..64.
    const encodeFn = sliceBetween(workerSrc, 'async function encodeWriterStyle(', 'async function previewText(');
    expect(encodeFn).toContain('refs.slice(0, 64)');
    expect(encodeFn).not.toMatch(/refs\.slice\(0, (12|24|30)\)/);
    expect(workerSrc.match(/\.strokes\b/g)).toHaveLength(1);
    expect(encodeFn).toContain('resampleCanvasStrokes(fitBox(ref.strokes))');
    expect(encodeFn).toContain('partialAlignTargetStrokes(xDecoded.data, sx, yData, sy)');
    expect(encodeFn).toContain('ref_y_matched:');
    expect(encodeFn).toContain('ref_match_mask:');
    expect(encodeFn).toContain('writer_region:');
    expect(encodeFn).toContain('await runEncoder({');
    expect(encodeFn).toContain('Write at least 1 character');

    // previewText: supports 0-shot regional skeleton prior for char #1 (refs.length === 0) and V5.1 neural flow decoder for K >= 1.
    const previewFn = sliceBetween(workerSrc, 'async function previewText(', 'async function buildPersonalFont(');
    expect(previewFn).toContain('packedSkeletonToCanvasStrokes(sk)');
    expect(previewFn).toContain('cachedRegion !== region');
    expect(previewFn).toContain('if (!cp || skelByCp.has(cp) || decodedGlyphCache.has(cp)) continue;');
    expect(previewFn).toContain('await runFlowDecode(tgtX, tgtXMask, B, S, cachedZBank!, cachedZGlobal!)');
    expect(previewFn).toContain('decodedGlyphCache.set(sk.codepoint, predTensorToCanvasStrokes(pred, i, S, Math.min(MAX_STROKES, sk.numStrokes)));');

    // buildPersonalFont: every base-pack codepoint becomes a flow target; glyph entries come only from flow decoder output.
    const buildFn = sliceBetween(workerSrc, 'async function buildPersonalFont(', 'self.onmessage');
    expect(buildFn).toContain('cachedRegion !== opts.region');
    expect(buildFn).toContain('for (const [cp, baseSk] of basePack.entries()) targets.push(regMap.get(cp) ?? baseSk);');
    expect(buildFn.match(/glyphEntries\.push\(/g)).toHaveLength(1);
    expect(sliceBetween(buildFn, 'glyphEntries.push(', '});')).toContain('strokes: predTensorToCanvasStrokes(pred, i, S, sc)');
    expect(buildFn).toContain('await runFlowDecode(tgtX, tgtXMask, B, S, zBankSnapshot, zGlobalSnapshot)');
    expect(buildFn).not.toContain('basePack.has(cp)');

    // Reset clears stale session style on restart
    expect(workerSrc).toContain("msg.type === 'reset'");
    expect(engineSrc).toContain('async reset(): Promise<void>');
    expect(typesSrc).toMatch(/export interface PersonalFontPreviewGlyph \{\s*char: string;\s*codepoint: number;[\s\S]*?strokes: Stroke\[\];\s*\}/);
  });

  it('preserves ASCII-safe Handwriting fallback name and 240-char preview cache per style', () => {
    expect(resolveFontNaming('小明')).toEqual({ familyName: FALLBACK_FAMILY_NAME, filename: '小明.ttf' });
    expect(FALLBACK_FAMILY_NAME).toBe('Handwriting');
    expect(resolveFontNaming('Evan Liu')).toEqual({ familyName: 'Evan Liu', filename: 'Evan Liu.ttf' });
    expect(resolveFontNaming('Evan 小明')).toEqual({ familyName: 'Evan', filename: 'Evan 小明.ttf' });
    expect(resolveFontNaming('')).toEqual({ familyName: 'Handwriting', filename: 'Handwriting.ttf' });
    expect(resolveFontNaming()).toEqual({ familyName: 'Handwriting', filename: 'Handwriting.ttf' });
    expect(resolveFontNaming('a/b:c')).toEqual({ familyName: 'a/b:c', filename: 'abc.ttf' });

    const workerSrc = read(WORKER);
    expect(workerSrc).toContain('const MAX_PREVIEW_CHARS = 240;');
    expect(workerSrc).toContain('Array.from(text).slice(0, MAX_PREVIEW_CHARS)');
    expect(workerSrc).toMatch(/cachedStyleKey = [^\n]+\n\s+decodedGlyphCache\.clear\(\);/);
    expect(workerSrc).toContain('decodedGlyphCache.has(cp)');
    expect(workerSrc).toContain("resolveFontNaming(opts.familyName ?? '')");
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
    const letterViewSrc = read('src/lib/components/LetterView.svelte');
    expect(letterViewSrc).not.toContain('attributionOverride');
    expect(letterViewSrc).not.toContain('hideMissingDraw');
    expect(letterViewSrc).toContain('onDrawMissing={openQuickDraw}');
  });

  it('formats glyph counts with myriad commas and verifies every used myFont* key exists in all 6 locales', () => {
    expect(formatCount(39806)).toBe('3,9806');

    const i18n = JSON.parse(read(I18N)) as Record<string, Record<string, string>>;
    expect(Object.keys(i18n).sort()).toEqual(['en', 'ja', 'ko', 'zh-CN', 'zh-HK', 'zh-TW']);
    const combined = [PAGE, PAD, STUDIO, REFINE].map(read).join('\n');
    const usedKeys = new Set(Array.from(combined.matchAll(/['"](myFont[A-Za-z0-9]+)['"]/g), (m) => m[1]));
    expect(usedKeys.size).toBeGreaterThanOrEqual(14);
    expect(usedKeys.has('myFontRefineFinish')).toBe(true);
    expect(usedKeys.has('myFontReadyTitle')).toBe(true);
    // Removed UI controls must not be referenced anywhere in /my-font UI
    expect(usedKeys.has('myFontNameOptionalLabel')).toBe(false);
    expect(usedKeys.has('myFontNamedStyle')).toBe(false);
    expect(usedKeys.has('myFontTabRefine')).toBe(false);
    expect(usedKeys.has('myFontRefineMaxReached')).toBe(false);
    expect(usedKeys.has('myFontRefineTrainedCount')).toBe(false);
    expect(usedKeys.has('myFontRestart')).toBe(false);
    expect(usedKeys.has('myFontGlyphsUnit')).toBe(false);
    expect(usedKeys.has('myFontRefineHint')).toBe(false);
    expect(usedKeys.has('myFontRefineSideBySide')).toBe(false);
    expect(usedKeys.has('myFontRefineOverlay')).toBe(false);
    expect(usedKeys.has('myFontStartWriting')).toBe(false);
    expect(usedKeys.has('myFontGenerate')).toBe(false);

    for (const [locale, dict] of Object.entries(i18n)) {
      for (const key of [...usedKeys, 'letterPreview', 'letterPreviewEnvelope', 'undo', 'clear', 'retry', 'playInspectChar']) {
        expect(typeof dict[key], `missing i18n key ${key} in ${locale}`).toBe('string');
        expect(dict[key].length, `empty i18n key ${key} in ${locale}`).toBeGreaterThan(0);
        expect(dict[key], `no middle dot in ${locale}.${key}`).not.toContain(' · ');
      }
      expect(dict.myFontNameOptionalLabel, `dead myFontNameOptionalLabel must be removed from ${locale}`).toBeUndefined();
      expect(dict.myFontNamedStyle, `dead myFontNamedStyle must be removed from ${locale}`).toBeUndefined();
      if (locale !== 'en') {
        expect(dict.myFontReadyTitle, `no English leakage in ${locale}.myFontReadyTitle`).not.toMatch(/[A-Za-z]/);
      }
    }
    expect(i18n.en.myFontReadyTitle).toBe('Write a letter or download your font');
    expect(i18n['zh-TW'].myFontReadyTitle).toBe('寫一封信，或下載你的字體');
    expect(i18n['zh-HK'].myFontReadyTitle).toBe('寫一封信，或下載你嘅字體');
    expect(i18n['zh-CN'].myFontReadyTitle).toBe('写一封信，或下载你的字体');
    expect(i18n.ja.myFontReadyTitle).toBe('手紙を書くか、フォントをダウンロード');
    expect(i18n.ko.myFontReadyTitle).toBe('편지를 쓰거나 폰트를 다운로드하세요');
  });
});

describe('my-font copy regressions', () => {
  it('removes the unlock staging note from source, tests, and every locale', () => {
    const source = read(PAGE);
    const i18n = read('src/lib/server/data/i18nData.json');
    expect(source).not.toContain('myFontUnlockNote');
    expect(i18n).not.toContain('myFontUnlockNote');
    expect(i18n.toLowerCase()).not.toMatch(/staging.{0,30}preview|preview.{0,30}staging/);
  });

  it('replaces confusing "Write 30 new characters" restart copy across all 6 locales and shows a simple learning-your-handwriting cue', () => {
    const i18nRaw = read(I18N);
    const i18n = JSON.parse(i18nRaw) as Record<string, Record<string, string>>;
    const refineSrc = read(REFINE);

    // Confusing restart wording is completely gone across every locale
    for (const banned of [
      'Write {n} new characters',
      'Write 30 new characters',
      '重新寫 {n} 個字',
      '重新写 {n} 个字',
      '新しく {n} 文字を書く',
      '새 {n}글자 쓰기',
    ]) {
      expect(i18nRaw).not.toContain(banned);
    }

    expect(i18n.en.myFontRestart).toBe('Start over');
    expect(i18n['zh-TW'].myFontRestart).toBe('重新開始');
    expect(i18n['zh-HK'].myFontRestart).toBe('重新開始');
    expect(i18n['zh-CN'].myFontRestart).toBe('重新开始');
    expect(i18n.ja.myFontRestart).toBe('やり直す');
    expect(i18n.ko.myFontRestart).toBe('다시 시작');
    for (const [locale, dict] of Object.entries(i18n)) {
      expect(dict.myFontRestart, `${locale}.myFontRestart must not interpolate {n}`).not.toContain('{n}');
    }

    // Simple learning-your-handwriting cue is rendered in PersonalFontRefine and localized across all 6 locales
    expect(refineSrc).toContain("label('myFontRefineHeading', 'Learning your handwriting')");
    expect(refineSrc).toContain("label('myFontRefineUpdating', 'Updating your style…')");
    expect(refineSrc).toContain('id="my-font-learning-cue"');
    expect(refineSrc).toContain('class="mf-learning-dot');
    expect(refineSrc).toContain('id="my-font-refine-progress"');

    expect(i18n.en.myFontRefineHeading).toBe('Learning your handwriting');
    expect(i18n['zh-TW'].myFontRefineHeading).toBe('正在學習你的筆跡');
    expect(i18n['zh-HK'].myFontRefineHeading).toBe('正在學習你嘅筆跡');
    expect(i18n['zh-CN'].myFontRefineHeading).toBe('正在学习你的笔迹');
    expect(i18n.ja.myFontRefineHeading).toBe('あなたの筆跡を学習中');
    expect(i18n.ko.myFontRefineHeading).toBe('손글씨를 학습하는 중');
    for (const [locale, dict] of Object.entries(i18n)) {
      expect(dict.myFontRefineHeading.length, `${locale}.myFontRefineHeading`).toBeGreaterThan(0);
      expect(dict.myFontRefineUpdating.length, `${locale}.myFontRefineUpdating`).toBeGreaterThan(0);
    }
  });
});
