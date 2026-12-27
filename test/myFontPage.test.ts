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
  autosavePersonalFontSample,
  charToGlyphId,
  collectUncachedChars,
  isPanSinosphereChar,
  isPersonalFontUnlocked,
  orderedPersonalFontSamples,
  personalFontSelectorColumns,
  pickPersonalFontSession,
  resolveDefaultPersonalFontRegion,
  resolveFontNaming,
  takePendingPersonalFontContributions,
  type PersonalFontSampleMap,
} from '$lib/domain/personalFontSession';
import type { PersonalFontRegion } from '$lib/domain/personalFontTypes';
import type { Stroke } from '$lib/types';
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

const strokeOf = (x: number): Stroke => [[x, 100], [x, 900]];

describe('/my-font randomized 12-character tap-to-autosave flow + Personal Handwriting Letter Studio', () => {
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

  it('autosaves on every stroke / undo / clear, restores on revisit, and unlocks only at 12 / 12', () => {
    expect(PERSONAL_FONT_STEPS).toBe(12);
    for (let n = 0; n < 12; n++) expect(isPersonalFontUnlocked(n)).toBe(false);
    expect(isPersonalFontUnlocked(12)).toBe(true);

    const prompts = pickPersonalFontSession('tw', mulberry32(3));
    const [a, b] = prompts;
    let map: PersonalFontSampleMap<string> = {};
    // Stroke 1 then stroke 2 on character A: each pointerup autosaves the full drawing.
    map = autosavePersonalFontSample(map, a, [strokeOf(100)], 'tw', 'cap-1');
    const rev1 = map[a.glyphId].rev;
    map = autosavePersonalFontSample(map, a, [strokeOf(100), strokeOf(300)], 'tw', 'cap-2');
    expect(map[a.glyphId].strokes).toHaveLength(2);
    expect(map[a.glyphId].capture).toBe('cap-2');
    expect(map[a.glyphId].rev).toBeGreaterThan(rev1);
    // Undo autosaves the shorter drawing; the map is never mutated in place.
    const beforeUndo = map;
    map = autosavePersonalFontSample(map, a, [strokeOf(100)], 'tw', 'cap-3');
    expect(beforeUndo[a.glyphId].strokes).toHaveLength(2);
    expect(map[a.glyphId].strokes).toHaveLength(1);
    // Character B, then revisit A: its saved strokes are still there to restore onto the pad.
    map = autosavePersonalFontSample(map, b, [strokeOf(500)], 'tw', null);
    expect(map[a.glyphId].strokes).toEqual([strokeOf(100)]);
    expect(orderedPersonalFontSamples(prompts, map).map((s) => s.char)).toEqual([a.char, b.char]);
    // Clear to 0 strokes deletes the entry so the written count stays exact.
    map = autosavePersonalFontSample(map, b, [], 'tw', null);
    expect(b.glyphId in map).toBe(false);
    expect(orderedPersonalFontSamples(prompts, map)).toHaveLength(1);

    // Writing all 12 unlocks generation; refs handed to the encoder carry no capture payload.
    let full: PersonalFontSampleMap<string> = {};
    for (const [i, p] of prompts.entries()) {
      full = autosavePersonalFontSample(full, p, [strokeOf(100 + i)], 'tw', `cap-${i}`);
      expect(isPersonalFontUnlocked(orderedPersonalFontSamples(prompts, full).length)).toBe(i === 11);
    }
    const refs = orderedPersonalFontSamples(prompts, full);
    expect(refs.map((r) => r.char)).toEqual(prompts.map((p) => p.char));
    expect(Object.keys(refs[0]).sort()).toEqual(['char', 'glyphId', 'region', 'strokes']);
  });

  it('contributes each new or changed character exactly once (switching back and forth never re-submits)', () => {
    const [a, b] = pickPersonalFontSession('cn', mulberry32(5));
    const sent = new Map<string, number>();
    let map: PersonalFontSampleMap = {};
    map = autosavePersonalFontSample(map, a, [strokeOf(100)], 'cn');
    // Leave A -> submitted once.
    expect(takePendingPersonalFontContributions(map, sent, [a.glyphId]).map((s) => s.char)).toEqual([a.char]);
    // Back and forth without editing -> nothing new.
    expect(takePendingPersonalFontContributions(map, sent, [a.glyphId])).toEqual([]);
    expect(takePendingPersonalFontContributions(map, sent, [b.glyphId])).toEqual([]);
    // Revise A -> submitted again exactly once.
    map = autosavePersonalFontSample(map, a, [strokeOf(100), strokeOf(200)], 'cn');
    expect(takePendingPersonalFontContributions(map, sent, [a.glyphId])).toHaveLength(1);
    expect(takePendingPersonalFontContributions(map, sent, [a.glyphId])).toHaveLength(0);
    // Clear then redraw (new revision) counts as a change even though the stroke count matches.
    map = autosavePersonalFontSample(map, a, [], 'cn');
    map = autosavePersonalFontSample(map, a, [strokeOf(100), strokeOf(200)], 'cn');
    // "Generate personal fonts" flushes every pending character.
    map = autosavePersonalFontSample(map, b, [strokeOf(400)], 'cn');
    expect(takePendingPersonalFontContributions(map, sent).map((s) => s.char).sort()).toEqual([a.char, b.char].sort());
    expect(takePendingPersonalFontContributions(map, sent)).toEqual([]);
  });

  it('lays the selector out in balanced rows that scale from 12 to 20 / 24 / 30 characters', () => {
    const rows = (n: number) => Math.ceil(n / personalFontSelectorColumns(n));
    expect(personalFontSelectorColumns(12)).toBe(6);
    expect(rows(12)).toBe(2);
    expect(personalFontSelectorColumns(20)).toBe(7);
    expect(personalFontSelectorColumns(24)).toBe(8);
    expect(personalFontSelectorColumns(30)).toBe(8);
    for (const n of [1, 6, 8, 12, 16, 20, 24, 30, 36]) {
      const cols = personalFontSelectorColumns(n);
      expect(cols, `cols for ${n}`).toBeLessThanOrEqual(8);
      // Rows stay balanced: the last row has fewer empty slots than there are rows.
      expect(cols * rows(n) - n, `balance for ${n}`).toBeLessThan(rows(n));
    }
  });

  it('writing phase: tap any character tile to switch, pad autosaves and restores, ONE "Generate personal fonts" CTA', () => {
    const pageSrc = read(PAGE);
    const padSrc = read(PAD);
    const writeSrc = sliceBetween(pageSrc, "{:else if phase === 'write' && currentPrompt}", "{:else if phase === 'learning'}");

    // Character selector: every prompt is a tappable tile that switches the pad immediately.
    expect(writeSrc).toContain('{#each selectorTiles as { prompt, saved }, i (prompt.glyphId)}');
    expect(pageSrc).toContain('const selectorTiles = $derived(prompts.map((prompt) => ({ prompt, saved: samplesByGlyphId[prompt.glyphId] })));');
    expect(writeSrc).toContain('onclick={() => selectPrompt(i)}');
    expect(writeSrc).toContain("aria-current={i === activeIdx ? 'step' : undefined}");
    expect(writeSrc).toContain('style="--mf-cols:{selectorCols};"');
    expect(pageSrc).toContain('personalFontSelectorColumns(prompts.length || PERSONAL_FONT_STEPS)');
    expect(writeSrc).toContain('<path d={pointsToSmoothPath(stroke)} />');
    expect(writeSrc).toContain('mf-tile-done');
    expect(pageSrc).toMatch(/\.mf-tile \{[^}]*cursor: pointer;/);
    expect(pageSrc).toContain('const currentPrompt = $derived(prompts[activeIdx] ?? null);');

    // Pad is keyed by glyph id, restores the saved drawing, and autosaves through onChange.
    expect(writeSrc).toContain('stepKey={currentPrompt.glyphId}');
    expect(writeSrc).toContain('initialStrokes={currentSample?.strokes ?? []}');
    expect(writeSrc).toContain('initialCapture={currentSample?.capture ?? null}');
    expect(writeSrc).toContain('onChange={handleAutosave}');
    expect(pageSrc).toContain('samplesByGlyphId = autosavePersonalFontSample(samplesByGlyphId, prompt, strokes, region, capture);');
    expect(pageSrc).toContain('const samples = $derived(orderedPersonalFontSamples(prompts, samplesByGlyphId));');
    expect(pageSrc).toContain('const unlocked = $derived(isPersonalFontUnlocked(writtenCount));');
    // Pad: autosave after pointerup commit, undo, and clear; restore strokes + capture timing on switch.
    const commitFn = sliceBetween(padSrc, 'function commitCapturedStroke(', 'function emitChange(');
    expect(commitFn).toContain('strokes = [...strokes, finished.stroke];\n    emitChange();');
    expect(sliceBetween(padSrc, 'function handleUndo(', 'function handleClear(')).toContain('emitChange();');
    expect(sliceBetween(padSrc, 'function handleClear(', '</script>')).toContain('emitChange();');
    expect(padSrc).toContain('onChange(cloneStrokes(strokes), capture.getSnapshot());');
    expect(padSrc).toContain('untrack(() => restorePad(initialStrokes, initialCapture))');
    expect(padSrc).toContain('capture.reset(savedCapture);');
    expect(padSrc).toContain('let strokes = $state.raw<Stroke[]>(untrack(() => cloneStrokes(initialStrokes)));');
    for (const id of ['my-font-undo-btn', 'my-font-clear-btn']) expect(padSrc).toContain(`id="${id}"`);

    // Zero Next / Complete / Save sample controls anywhere in the flow.
    for (const src of [pageSrc, padSrc]) {
      expect(src).not.toMatch(/my-font-next-btn|onSubmit|primaryLabel|handleStepSubmit|isFinalStep|stepIdx/);
      expect(src).not.toMatch(/'next'|myFontComplete|myFontSaveSample|Save sample|>\s*(Next|Complete)\s*</);
    }
    expect(read(SESSION)).not.toContain('isFinalPersonalFontStep');

    // Exactly one primary action, disabled (default cursor) until all 12 are written, with a plain "5 / 12" count.
    expect(writeSrc.match(/btn-start-drawing/g)).toHaveLength(1);
    expect(writeSrc.match(/<button/g)).toHaveLength(3); // prompt header, tile, Generate
    expect(writeSrc).toContain('id="my-font-generate-btn"');
    expect(writeSrc).toContain('disabled={!unlocked}');
    expect(writeSrc).toContain('onclick={handleGenerate}');
    expect(writeSrc).toContain("{t(appState.dict, 'myFontGenerate')}");
    expect(writeSrc).toContain('<span class="mf-generate-count">{writtenCount} / {PERSONAL_FONT_STEPS}</span>');
    expect(pageSrc).toMatch(/\.mf-generate-btn \{[^}]*cursor: pointer;/);
    expect(pageSrc).toMatch(/\.mf-generate-btn:disabled \{\s*cursor: default;/);
    const generateFn = sliceBetween(pageSrc, 'function handleGenerate(', 'async function runLearning(');
    expect(generateFn).toContain('if (!unlocked) return;');
    expect(generateFn).toContain('contributePending();');
    expect(generateFn).toContain('void runLearning();');
    expect(pageSrc).toContain('if (!isPersonalFontUnlocked(samples.length)) return;');
    expect(pageSrc).toContain('await ensureEngine().encode(samples, region');
    expect(pageSrc).toContain("phase === 'studio' && unlocked && engine");
    expect(pageSrc).toContain("t(appState.dict, 'myFontLearning')");
    expect(pageSrc).toContain('void ensureEngine().init()');

    // Prompt header still opens the universal floating character window without touching the strokes.
    expect(writeSrc).toContain('appState.openCharModal(currentPrompt.char, currentPrompt.glyphId)');
    expect(pageSrc).toContain('pickPersonalFontSession(region)');
  });

  it('silently contributes each changed character in the background, deduplicated, with no checkbox', () => {
    const pageSrc = read(PAGE);
    const selectFn = sliceBetween(pageSrc, 'function selectPrompt(', 'function handleGenerate(');
    expect(selectFn).toContain('if (idx === activeIdx || !prompts[idx]) return;');
    expect(selectFn).toContain('if (leaving) contributePending([leaving.glyphId]);');
    const contributeFn = sliceBetween(pageSrc, 'function contributePending(', 'function selectPrompt(');
    expect(contributeFn).toContain('takePendingPersonalFontContributions(samplesByGlyphId, contributedRev, glyphIds)');
    expect(contributeFn).toContain('validateStrokes(s.strokes).ok');
    expect(contributeFn).toContain("buildClientDrawingMeta(s.capture, { surface: 'quick_draw', uiLang: appState.lang, strokes: s.strokes })");
    expect(contributeFn).toMatch(/void submitDrawingApi\(\{ glyphId: s\.glyphId, strokes: s\.strokes, region: s\.region, meta, displayName: name\.trim\(\) \}\)\.catch\(\(\) => \{\}\);/);
    // submitDrawingApi is only ever called from the deduplicated helper.
    expect(pageSrc.match(/submitDrawingApi\(/g)).toHaveLength(1);
    expect(pageSrc).toContain('const contributedRev = new Map<string, number>();');
    expect(pageSrc).not.toContain('type="checkbox"');
  });

  it('setup card stays calm: region + Start writing; optional name is inside download card', () => {
    const pageSrc = read(PAGE);
    expect(pageSrc).toContain('PERSONAL_FONT_REGIONS');
    const setupSrc = sliceBetween(pageSrc, "phase === 'setup'", "phase === 'write'");
    const downloadSrc = sliceBetween(pageSrc, 'class="lab-panel mf-download-card"', 'class="mf-build-progress"');
    expect(setupSrc).not.toContain('my-font-name-input');
    expect(downloadSrc).toContain('id="my-font-name-input"');
    expect(downloadSrc).toContain('myFontNameOptionalLabel');
    expect(downloadSrc).toContain('placeholder=""');
    expect(pageSrc).toContain("const fontDisplayName = $derived(name.trim() || t(appState.dict, 'myFontYourStyle'));");
    expect(pageSrc).toContain('familyName: name.trim(),');
    expect(pageSrc).toContain('triggerBlobDownload(downloadUrl, res.filename);');
    expect(pageSrc).toContain('id="my-font-start-btn"');
    expect(pageSrc).toContain("t(appState.dict, 'myFontStartWriting')");
    expect(pageSrc).toContain("t(appState.dict, 'myFontIntro', { n: PERSONAL_FONT_STEPS })");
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
    // Every session starts empty: no previous drawings are restored from device or D1.
    expect(sliceBetween(pageSrc, 'function startSession(', 'function handleAutosave(')).toContain('samplesByGlyphId = {};');
    expect(pageSrc).toContain('let samplesByGlyphId = $state.raw<PersonalFontSampleMap<CaptureStateSnapshot>>({});');
    expect(fs.existsSync(rel('src/routes/api/personal-font/my-drawings/+server.ts'))).toBe(false);
    // No custom character adder or 12-chip grid
    expect(pageSrc).not.toMatch(/漢字 \/ 한글|\+ 漢字|handleAddCustomChar|mf-chip|addCharInput|customChar/);
    // No hardcoded preview sentences or legacy default font name (built from parts so a repo-wide grep stays clean)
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
      'const PREVIEW_DEBOUNCE_MS = 90;',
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
    expect(pageSrc).not.toContain('myFontUnlockNote');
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

  it('never copies the writer\'s samples verbatim: previews and the .ttf decode EVERY glyph through the neural decoder', () => {
    const workerSrc = read(WORKER);
    const typesSrc = read(TYPES);
    const studioSrc = read(STUDIO);
    // Verbatim-copy bypass and its flag are gone everywhere.
    for (const src of [workerSrc, typesSrc, studioSrc, read(PAGE), read(ENGINE)]) {
      expect(src).not.toMatch(/userRefByCp|isUserReference|userRef\b/);
    }
    expect(workerSrc).not.toMatch(/strokes: (ref|r|userRef)\.strokes/);
    expect(workerSrc).toContain("await fetchCachedBinary('decoder_int8.onnx')");

    // encodeWriterStyle reads up to 64 references (V4 WriterStyleBank supports variable K <= 64).
    const encodeFn = sliceBetween(workerSrc, 'async function encodeWriterStyle(', 'async function previewText(');
    expect(encodeFn).toContain('refs.slice(0, 64)');
    expect(encodeFn).not.toMatch(/refs\.slice\(0, (12|24|30)\)/);
    // The only place raw user strokes are read is the style encoder input.
    expect(workerSrc.match(/\.strokes\b/g)).toHaveLength(1);
    expect(encodeFn).toContain('resampleCanvasStrokes(ref.strokes)');

    // previewText: every requested char without a cached decode gets a skeleton and is decoded.
    const previewFn = sliceBetween(workerSrc, 'async function previewText(', 'async function buildPersonalFont(');
    expect(previewFn).toContain('if (!cp || skelByCp.has(cp) || decodedGlyphCache.has(cp)) continue;');
    expect(previewFn).toContain('const out = await runDecoder({');
    expect(previewFn).toContain('decodedGlyphCache.set(sk.codepoint, predTensorToCanvasStrokes(pred, i, S, Math.min(MAX_STROKES, sk.numStrokes)));');
    expect(previewFn).toContain('result.push({ char: ch, codepoint: cp, strokes: decodedGlyphCache.get(cp) ?? [] });');
    expect(previewFn.match(/result\.push\(/g)).toHaveLength(1);

    // buildPersonalFont: every base-pack codepoint becomes a decoder target; glyph entries come only from decoder output.
    const buildFn = sliceBetween(workerSrc, 'async function buildPersonalFont(', 'self.onmessage');
    expect(buildFn).toContain('for (const [cp, baseSk] of basePack.entries()) targets.push(regMap.get(cp) ?? baseSk);');
    expect(buildFn.match(/glyphEntries\.push\(/g)).toHaveLength(1);
    expect(sliceBetween(buildFn, 'glyphEntries.push(', '});')).toContain('strokes: predTensorToCanvasStrokes(pred, i, S, sc)');
    expect(buildFn).toContain('const out = await runDecoder({');
    expect(buildFn).not.toContain('basePack.has(cp)');
    expect(typesSrc).toMatch(/export interface PersonalFontPreviewGlyph \{\s*char: string;\s*codepoint: number;[\s\S]*?strokes: Stroke\[\];\s*\}/);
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
    expect(usedKeys.size).toBeGreaterThanOrEqual(15);
    expect(usedKeys.has('myFontGenerate')).toBe(true);
    expect(usedKeys.has('myFontSelectorLabel')).toBe(true);
    expect(i18n.en.myFontGenerate).toBe('Generate personal fonts');
    const obsolete = [
      'myFontCompareCanonical', 'myFontContributeToggle', 'myFontExportCore', 'myFontExportFull',
      'myFontSaveSample', 'myFontNeedMoreSamples', 'myFontSamplesTitle', 'myFontTypePlaceholder', 'myFontFamilyLabel',
      'myFontComplete', 'myFontNext',
    ];
    for (const [locale, dict] of Object.entries(i18n)) {
      for (const key of [...usedKeys, 'letterPreview', 'letterPreviewEnvelope', 'undo', 'clear', 'retry', 'playInspectChar']) {
        expect(typeof dict[key], `missing i18n key ${key} in ${locale}`).toBe('string');
        expect(dict[key].length, `empty i18n key ${key} in ${locale}`).toBeGreaterThan(0);
      }
      for (const key of obsolete) expect(dict[key], `obsolete ${key} in ${locale}`).toBeUndefined();
      expect(dict.myFontNamedStyle).toContain('{name}');
      expect(dict.myFontNameOptionalLabel.length).toBeGreaterThan(0);
      // Step counts come from PERSONAL_FONT_STEPS, so bumping 12 -> 20 / 24 / 30 needs no copy edits.
      expect(dict.myFontIntro).toContain('{n}');
      expect(dict.myFontRestart).toContain('{n}');
      expect(dict.myFontIntro).not.toMatch(/12/);
      expect(dict.myFontRestart).not.toMatch(/12/);
    }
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
});
