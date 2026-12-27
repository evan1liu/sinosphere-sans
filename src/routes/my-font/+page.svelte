<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import type { PageData } from './$types';
  import {
    PERSONAL_FONT_BMP_FALLBACK_COUNT,
    PERSONAL_FONT_REGIONS,
    PERSONAL_FONT_STEPS,
    autosavePersonalFontSample,
    isPersonalFontUnlocked,
    orderedPersonalFontSamples,
    personalFontSelectorColumns,
    pickPersonalFontSession,
    resolveDefaultPersonalFontRegion,
    takePendingPersonalFontContributions,
    type PersonalFontSampleMap,
  } from '$lib/domain/personalFontSession';
  import type {
    PersonalFontBuildResult,
    PersonalFontProgress,
    PersonalFontPrompt,
    PersonalFontRegion,
  } from '$lib/domain/personalFontTypes';
  import { validateStrokes } from '$lib/domain/strokeGeometry';
  import { pointsToSmoothPath } from '$lib/domain/strokePath';
  import type { Stroke } from '$lib/types';
  import { t } from '$lib/i18n';
  import { getAppState } from '$lib/state/appState.svelte';
  import { submitDrawingApi } from '$lib/utils/drawApi';
  import { buildClientDrawingMeta, type CaptureStateSnapshot } from '$lib/utils/strokeCapture';
  import { formatCount } from '$lib/utils/formatNumber';
  import { fetchMyFontManifest, PersonalFontEngine } from '$lib/utils/personalFontEngine';
  import BackButton from '$lib/components/BackButton.svelte';
  import Icon from '$lib/components/Icon.svelte';
  import PersonalFontLetterStudio from '$lib/components/PersonalFontLetterStudio.svelte';
  import PersonalFontPad from '$lib/components/PersonalFontPad.svelte';
  import SeoHead from '$lib/components/SeoHead.svelte';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();

  type Phase = 'setup' | 'write' | 'learning' | 'studio';

  let phase = $state<Phase>('setup');
  let region = $state<PersonalFontRegion>(resolveDefaultPersonalFontRegion(appState.lang));
  let name = $state('');
  let prompts = $state.raw<PersonalFontPrompt[]>([]);
  let activeIdx = $state(0);
  /** Autosaved drawings for this session, keyed by glyph id (entries are removed when cleared to 0 strokes). */
  let samplesByGlyphId = $state.raw<PersonalFontSampleMap<CaptureStateSnapshot>>({});
  /** Revision of each glyph's drawing last contributed to the dataset (dedupes silent background submits). */
  const contributedRev = new Map<string, number>();

  let engine = $state.raw<PersonalFontEngine | null>(null);
  let learnProgress = $state<PersonalFontProgress | null>(null);
  let learnError = $state('');
  let learnSeq = 0;

  let bmpCount = $state(PERSONAL_FONT_BMP_FALLBACK_COUNT);
  let building = $state(false);
  let buildProgress = $state<PersonalFontProgress | null>(null);
  let buildError = $state('');
  let buildResult = $state<(PersonalFontBuildResult & { downloadUrl: string }) | null>(null);

  const currentPrompt = $derived(prompts[activeIdx] ?? null);
  const currentSample = $derived(currentPrompt ? samplesByGlyphId[currentPrompt.glyphId] : undefined);
  const samples = $derived(orderedPersonalFontSamples(prompts, samplesByGlyphId));
  const writtenCount = $derived(samples.length);
  const unlocked = $derived(isPersonalFontUnlocked(writtenCount));
  const selectorTiles = $derived(prompts.map((prompt) => ({ prompt, saved: samplesByGlyphId[prompt.glyphId] })));
  const selectorCols = $derived(personalFontSelectorColumns(prompts.length || PERSONAL_FONT_STEPS));
  const fontDisplayName = $derived(name.trim() || t(appState.dict, 'myFontYourStyle'));
  const inspectLabel = $derived(t(appState.dict, 'playInspectChar'));

  function ensureEngine(): PersonalFontEngine {
    if (!engine) engine = new PersonalFontEngine();
    return engine;
  }

  function startSession(): void {
    contributePending();
    prompts = pickPersonalFontSession(region);
    samplesByGlyphId = {};
    contributedRev.clear();
    activeIdx = 0;
    learnError = '';
    learnProgress = null;
    buildError = '';
    if (buildResult) URL.revokeObjectURL(buildResult.downloadUrl);
    buildResult = null;
    phase = 'write';
  }

  /** Autosave after every finished stroke, undo, and clear (0 strokes removes the entry). */
  function handleAutosave(strokes: Stroke[], capture: CaptureStateSnapshot): void {
    const prompt = currentPrompt;
    if (!prompt) return;
    samplesByGlyphId = autosavePersonalFontSample(samplesByGlyphId, prompt, strokes, region, capture);
  }

  /** Silent, fire-and-forget contribution of new or changed drawings to the Sinosphere Sans dataset. */
  function contributePending(glyphIds?: string[]): void {
    for (const s of takePendingPersonalFontContributions(samplesByGlyphId, contributedRev, glyphIds)) {
      if (!validateStrokes(s.strokes).ok) continue;
      const meta = buildClientDrawingMeta(s.capture, { surface: 'quick_draw', uiLang: appState.lang, strokes: s.strokes });
      void submitDrawingApi({ glyphId: s.glyphId, strokes: s.strokes, region: s.region, meta, displayName: name.trim() }).catch(() => {});
    }
  }

  /** Tap any character to switch the pad to it; the character being left is contributed if it changed. */
  function selectPrompt(idx: number): void {
    if (idx === activeIdx || !prompts[idx]) return;
    const leaving = prompts[activeIdx];
    activeIdx = idx;
    if (leaving) contributePending([leaving.glyphId]);
  }

  function handleGenerate(): void {
    if (!unlocked) return;
    contributePending();
    void runLearning();
  }

  async function runLearning(): Promise<void> {
    if (!isPersonalFontUnlocked(samples.length)) return;
    const mySeq = ++learnSeq;
    phase = 'learning';
    learnError = '';
    learnProgress = null;
    try {
      await ensureEngine().encode(samples, region, (p) => {
        if (mySeq === learnSeq) learnProgress = p;
      });
      if (mySeq === learnSeq) phase = 'studio';
    } catch (err) {
      if (mySeq === learnSeq) learnError = (err as Error)?.message || 'Could not learn your handwriting style.';
    }
  }

  function triggerBlobDownload(url: string, filename: string): void {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function handleDownload(): Promise<void> {
    if (!unlocked || building) return;
    building = true;
    buildError = '';
    buildProgress = { phase: 'loading_assets', current: 0, total: bmpCount, percent: 4, message: '' };
    try {
      const res = await ensureEngine().buildFont({
        tier: 'bmp',
        region,
        familyName: name.trim(),
        refs: samples,
        onProgress: (p) => (buildProgress = p),
      });
      if (buildResult) URL.revokeObjectURL(buildResult.downloadUrl);
      const downloadUrl = URL.createObjectURL(res.blob);
      buildResult = { ...res, downloadUrl };
      triggerBlobDownload(downloadUrl, res.filename);
    } catch (err) {
      const msg = (err as Error)?.message || 'Font generation failed.';
      if (!/cancelled/i.test(msg)) buildError = msg;
    } finally {
      building = false;
    }
  }

  onMount(() => {
    // Warm ONNX WASM + models in the background so the style is ready the moment every character is written.
    void ensureEngine().init().catch(() => {});
    void fetchMyFontManifest()
      .then((m) => {
        if (m?.bmpCount > 0) bmpCount = m.bmpCount;
      })
      .catch(() => {});
  });

  onDestroy(() => {
    contributePending();
    if (buildResult) URL.revokeObjectURL(buildResult.downloadUrl);
    engine?.dispose();
    engine = null;
  });
</script>

<SeoHead seo={data.seo} />

<main class="page-container mf-page {phase === 'studio' ? 'letter-page' : ''}">
  {#if phase !== 'studio'}
    <h1 class="sr-only">{t(appState.dict, 'myFontTitle')}</h1>
  {/if}
  <BackButton fallbackHref="/" />

  {#if phase === 'setup'}
    <section class="mf-stage">
      <div class="modal-sheet modal-sheet-compact mf-sheet" id="my-font-setup">
        <div class="modal-header">
          <strong class="mf-sheet-title">{t(appState.dict, 'myFontTitle')}</strong>
        </div>
        <div class="modal-body mf-setup-body">
          <p class="mf-intro">{t(appState.dict, 'myFontIntro', { n: PERSONAL_FONT_STEPS })}</p>

          <div class="mf-field">
            <span class="mf-field-label" id="my-font-region-label">{t(appState.dict, 'myFontRegionLabel')}</span>
            <div class="mf-region-grid" role="radiogroup" aria-labelledby="my-font-region-label">
              {#each PERSONAL_FONT_REGIONS as opt (opt.id)}
                <button
                  type="button"
                  class="mf-region-btn {region === opt.id ? 'is-active' : ''}"
                  role="radio"
                  aria-checked={region === opt.id}
                  onclick={() => (region = opt.id)}
                >
                  <span class="mf-region-flag" aria-hidden="true">{opt.flag}</span>
                  <span class="mf-region-code">{opt.label}</span>
                </button>
              {/each}
            </div>
          </div>

          <label class="mf-field">
            <span class="mf-field-label">{t(appState.dict, 'myFontNameLabel')}</span>
            <input
              type="text"
              class="mf-name-input"
              id="my-font-name-input"
              bind:value={name}
              maxlength={32}
              autocomplete="name"
              placeholder=""
            />
          </label>

          <button type="button" class="btn-start-drawing mf-start-btn" id="my-font-start-btn" onclick={startSession}>
            <span>{t(appState.dict, 'myFontStartWriting')}</span>
            <Icon name="arrow-right" size={17} />
          </button>
        </div>
      </div>
    </section>
  {:else if phase === 'write' && currentPrompt}
    <section class="mf-stage">
      <div class="modal-sheet modal-sheet-compact mf-sheet" id="my-font-writing">
        <div class="session-progress-bar" aria-hidden="true">
          <div class="session-progress-fill" style="width:{(writtenCount / PERSONAL_FONT_STEPS) * 100}%;"></div>
        </div>
        <div class="modal-header mf-step-header">
          <button
            type="button"
            class="mf-prompt-btn"
            id="my-font-prompt-char"
            title={inspectLabel}
            aria-label={`${inspectLabel}: ${currentPrompt.char}`}
            onclick={() => appState.openCharModal(currentPrompt.char, currentPrompt.glyphId)}
          >
            <span class="session-prompt-char" lang="und">{currentPrompt.char}</span>
          </button>
        </div>
        <div class="modal-body mf-write-body">
          <div
            class="mf-selector"
            id="my-font-char-selector"
            role="group"
            aria-label={t(appState.dict, 'myFontSelectorLabel')}
            style="--mf-cols:{selectorCols};"
          >
            {#each selectorTiles as { prompt, saved }, i (prompt.glyphId)}
              <button
                type="button"
                class="mf-tile {i === activeIdx ? 'is-active' : ''} {saved ? 'is-written' : ''}"
                aria-label={prompt.char}
                aria-current={i === activeIdx ? 'step' : undefined}
                onclick={() => selectPrompt(i)}
              >
                {#if saved}
                  <svg class="mf-tile-ink" viewBox="0 0 1000 1000" aria-hidden="true">
                    {#each saved.strokes as stroke, k (k)}
                      <path d={pointsToSmoothPath(stroke)} />
                    {/each}
                  </svg>
                  <span class="mf-tile-done" aria-hidden="true"></span>
                {:else}
                  <span class="mf-tile-char" lang="und" aria-hidden="true">{prompt.char}</span>
                {/if}
              </button>
            {/each}
          </div>

          <div class="mf-pad-col">
            <PersonalFontPad
              char={currentPrompt.char}
              stepKey={currentPrompt.glyphId}
              initialStrokes={currentSample?.strokes ?? []}
              initialCapture={currentSample?.capture ?? null}
              onChange={handleAutosave}
            />
          </div>

          <button
            type="button"
            class="btn-start-drawing mf-generate-btn"
            id="my-font-generate-btn"
            disabled={!unlocked}
            onclick={handleGenerate}
          >
            <span>{t(appState.dict, 'myFontGenerate')}</span>
            {#if !unlocked}
              <span class="mf-generate-count">{writtenCount} / {PERSONAL_FONT_STEPS}</span>
            {/if}
          </button>
        </div>
      </div>
    </section>
  {:else if phase === 'learning'}
    <section class="mf-stage">
      <div class="modal-sheet modal-sheet-compact mf-sheet" id="my-font-learning">
        <div class="session-progress-bar" aria-hidden="true">
          <div class="session-progress-fill" style="width:100%;"></div>
        </div>
        <div class="modal-body mf-learning-body" role="status" aria-live="polite">
          {#if learnError}
            <p class="mf-learning-text">{learnError}</p>
            <button type="button" class="btn-ghost mf-retry-btn" onclick={runLearning}>
              <Icon name="rotate-ccw" size={14} /><span>{t(appState.dict, 'retry')}</span>
            </button>
          {:else}
            <Icon name="loader-2" size={22} class="mf-spin" />
            <p class="mf-learning-text">{t(appState.dict, 'myFontLearning')}</p>
            <div class="mf-progress-track" aria-hidden="true">
              <div class="mf-progress-fill" style="width:{Math.max(6, learnProgress?.percent ?? 6)}%;"></div>
            </div>
          {/if}
        </div>
      </div>
    </section>
  {:else if phase === 'studio' && unlocked && engine}
    <PersonalFontLetterStudio
      lang={appState.lang}
      dict={appState.dict}
      {engine}
      {region}
      {samples}
      displayName={name}
    />

    <section class="lab-panel mf-download-card" aria-label={t(appState.dict, 'myFontDownloadTtf')}>
      <div class="mf-download-head">
        <div class="mf-font-id">
          <span class="mf-font-name" id="my-font-name">{fontDisplayName}</span>
          <span class="mf-font-meta">
            <span>{formatCount(bmpCount)} {t(appState.dict, 'myFontGlyphsUnit')}</span>
            <span>{region.toUpperCase()}</span>
            <span>.ttf</span>
          </span>
        </div>
        <div class="mf-download-actions">
          {#if building}
            <button type="button" class="btn-ghost mf-cancel-btn" onclick={() => engine?.cancel()}>
              <span>{t(appState.dict, 'myFontCancel')}</span>
            </button>
          {/if}
          <button
            type="button"
            class="cta-pill mf-download-btn"
            id="my-font-download-btn"
            disabled={building}
            onclick={handleDownload}
          >
            <Icon name={building ? 'loader-2' : 'download'} size={16} class={building ? 'mf-spin' : ''} />
            <span>{t(appState.dict, 'myFontDownloadTtf')}</span>
          </button>
        </div>
      </div>

      <p class="mf-unlock-note">{t(appState.dict, 'myFontUnlockNote')}</p>

      {#if building && buildProgress}
        <div class="mf-build-progress" role="status" aria-live="polite">
          <div class="mf-status-row">
            <span>{buildProgress.message}</span>
            {#if buildProgress.total > 0}
              <span class="mf-status-pct">{formatCount(buildProgress.current)} / {formatCount(buildProgress.total)}</span>
            {/if}
          </div>
          <div class="mf-progress-track" aria-hidden="true">
            <div class="mf-progress-fill" style="width:{Math.max(4, buildProgress.percent)}%;"></div>
          </div>
        </div>
      {/if}

      {#if buildError}
        <div class="inline-alert error mf-build-alert" role="alert">{buildError}</div>
      {/if}

      {#if buildResult && !building}
        <div class="mf-ready-box" role="status" aria-live="polite">
          <a class="mf-redownload-link" href={buildResult.downloadUrl} download={buildResult.filename}>
            <Icon name="check" size={15} />
            <span>{buildResult.filename}</span>
          </a>
          <p class="mf-install-tip">{t(appState.dict, 'myFontInstallTip')}</p>
        </div>
      {/if}

      <div class="mf-restart-row">
        <button type="button" class="btn-ghost mf-restart-btn" id="my-font-restart-btn" disabled={building} onclick={startSession}>
          <Icon name="rotate-ccw" size={14} />
          <span>{t(appState.dict, 'myFontRestart', { n: PERSONAL_FONT_STEPS })}</span>
        </button>
      </div>
    </section>
  {/if}
</main>

<style>
  .mf-page {
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex: 1;
  }

  .mf-page :global(.page-back-btn) {
    align-self: flex-start;
  }

  .mf-stage {
    display: flex;
    justify-content: center;
    width: 100%;
    padding: 4px 0 24px;
  }

  .mf-sheet {
    max-height: none;
    margin: 0 auto;
    box-shadow: var(--shadow-card);
  }

  .mf-sheet-title {
    font-size: 16px;
    font-weight: 600;
    letter-spacing: -0.01em;
  }

  .mf-setup-body {
    display: flex;
    flex-direction: column;
    gap: 18px;
    padding: 18px 20px 22px;
  }

  .mf-intro {
    margin: 0;
    font-size: 14px;
    line-height: 1.5;
    color: var(--ink-soft);
    text-wrap: balance;
  }

  .mf-field {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .mf-field-label {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--ink-muted);
  }

  .mf-region-grid {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 8px;
  }

  .mf-region-btn {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    padding: 10px 4px;
    border-radius: var(--radius-sm);
    border: 1.5px solid var(--hairline-strong);
    background: var(--paper);
    color: var(--ink);
    cursor: pointer;
    transition: border-color 0.14s ease, background 0.14s ease, transform 0.12s ease;
  }

  .mf-region-btn:hover {
    border-color: var(--ink-soft);
    background: var(--surface);
  }

  .mf-region-btn:active {
    transform: scale(0.98);
  }

  .mf-region-btn.is-active {
    border-color: var(--ink);
    background: var(--surface);
    box-shadow: inset 0 0 0 1px var(--ink);
  }

  .mf-region-btn:focus-visible,
  .mf-prompt-btn:focus-visible {
    outline: 2px solid var(--seal);
    outline-offset: 2px;
  }

  .mf-region-flag {
    font-size: 22px;
    line-height: 1.1;
  }

  .mf-region-code {
    font-size: 12.5px;
    font-weight: 600;
    letter-spacing: 0.02em;
  }

  .mf-name-input {
    height: 44px;
    padding: 0 12px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--hairline-strong);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 15px;
    outline: none;
    transition: border-color 0.14s ease;
  }

  .mf-name-input:focus {
    border-color: var(--ink);
  }

  .mf-start-btn {
    width: 100%;
    margin-top: 2px;
  }

  .mf-step-header {
    display: flex;
    justify-content: center;
    padding: 10px 16px;
  }

  .mf-write-body {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 16px;
    padding: 16px 16px 22px;
  }

  /* Balanced, scannable character grid: 6 x 2 at 12 characters; widens to 8 columns for 20 / 24 / 30. */
  .mf-selector {
    display: grid;
    grid-template-columns: repeat(var(--mf-cols, 6), minmax(0, 1fr));
    gap: 6px;
    width: min(100%, calc(var(--mf-cols, 6) * 56px + (var(--mf-cols, 6) - 1) * 6px));
  }

  .mf-tile {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    aspect-ratio: 1;
    min-width: 0;
    padding: 0;
    border-radius: 10px;
    border: 1px solid var(--hairline-strong);
    background: var(--paper);
    color: var(--ink-soft);
    cursor: pointer;
    transition: border-color 0.14s ease, background 0.14s ease, transform 0.12s ease;
  }

  .mf-tile:hover {
    border-color: var(--ink-soft);
    background: var(--surface);
  }

  .mf-tile:active {
    transform: scale(0.96);
  }

  .mf-tile.is-written {
    background: var(--surface);
  }

  .mf-tile.is-active {
    border-color: var(--ink);
    box-shadow: inset 0 0 0 1px var(--ink);
  }

  .mf-tile:focus-visible {
    outline: 2px solid var(--seal);
    outline-offset: 2px;
  }

  .mf-tile-char {
    font-family: var(--font-cjk);
    font-size: 21px;
    font-weight: 500;
    line-height: 1;
  }

  .mf-tile-ink {
    width: 78%;
    height: 78%;
    fill: none;
    stroke: var(--ink);
    stroke-width: 58;
    stroke-linecap: round;
    stroke-linejoin: round;
    pointer-events: none;
  }

  .mf-tile-done {
    position: absolute;
    top: 5px;
    right: 5px;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--seal);
    opacity: 0.85;
  }

  .mf-pad-col {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    width: 100%;
  }

  .mf-generate-btn {
    width: min(360px, 100%);
    gap: 10px;
    font-size: 15px;
    padding: 12px 20px;
    cursor: pointer;
  }

  .mf-generate-btn:disabled {
    cursor: default;
  }

  .mf-generate-count {
    font-size: 13px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    opacity: 0.85;
  }

  .mf-prompt-btn {
    display: inline-flex;
    font: inherit;
    color: inherit;
    background: none;
    border: 0;
    padding: 2px 8px;
    margin: 0;
    border-radius: 8px;
    cursor: pointer;
    transition: background 0.14s ease, color 0.14s ease;
  }

  .mf-prompt-btn:hover {
    background: var(--paper-deep);
    color: var(--seal);
  }

  .mf-learning-body {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 14px;
    padding: 40px 28px 36px;
    text-align: center;
    color: var(--ink-soft);
  }

  .mf-learning-text {
    margin: 0;
    font-size: 15px;
    font-weight: 500;
    color: var(--ink);
  }

  .mf-retry-btn,
  .mf-cancel-btn,
  .mf-restart-btn {
    cursor: pointer;
  }

  .mf-retry-btn:disabled,
  .mf-restart-btn:disabled {
    cursor: default;
  }

  .mf-progress-track {
    width: 100%;
    max-width: 280px;
    height: 4px;
    border-radius: 999px;
    background: var(--paper-deep);
    overflow: hidden;
  }

  .mf-build-progress .mf-progress-track {
    max-width: none;
  }

  .mf-progress-fill {
    height: 100%;
    border-radius: 999px;
    background: var(--seal);
    transition: width 0.22s var(--ease-apple);
  }

  .mf-download-card {
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin-top: 22px;
  }

  .mf-download-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px 16px;
  }

  .mf-font-id {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }

  .mf-font-name {
    font-size: 17px;
    font-weight: 600;
    letter-spacing: -0.015em;
    color: var(--ink);
    overflow-wrap: anywhere;
  }

  .mf-font-meta {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 4px 14px;
    font-size: 12.5px;
    color: var(--ink-muted);
    font-variant-numeric: tabular-nums;
  }

  .mf-download-actions {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  .mf-download-btn {
    min-height: 42px;
    padding: 0 20px;
    font-size: 14px;
    cursor: pointer;
  }

  .mf-download-btn:disabled {
    opacity: 0.6;
    cursor: default;
    transform: none;
    box-shadow: none;
  }

  .mf-cancel-btn {
    min-height: 42px;
    padding: 0 14px;
  }

  .mf-unlock-note {
    margin: 0;
    font-size: 12.5px;
    line-height: 1.5;
    color: var(--ink-muted);
    text-wrap: pretty;
  }

  .mf-build-progress {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .mf-status-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    font-size: 13px;
    color: var(--ink-soft);
  }

  .mf-status-pct {
    font-size: 12px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--ink-muted);
    white-space: nowrap;
  }

  .mf-build-alert {
    margin: 0;
  }

  .mf-ready-box {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px 14px;
    border-radius: var(--radius-sm);
    background: var(--ok-bg);
    border: 1px solid var(--ok-border);
  }

  .mf-redownload-link {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13.5px;
    font-weight: 600;
    color: var(--ok-ink);
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
    overflow-wrap: anywhere;
  }

  .mf-install-tip {
    margin: 0;
    font-size: 12.5px;
    color: var(--ink-soft);
    line-height: 1.5;
  }

  .mf-restart-row {
    display: flex;
    justify-content: flex-start;
    padding-top: 10px;
    border-top: 1px solid var(--hairline);
  }

  :global(.mf-spin) {
    animation: mf-spin 0.9s linear infinite;
  }

  @keyframes mf-spin {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
  }

  @media (prefers-reduced-motion: reduce) {
    :global(.mf-spin) {
      animation: none;
    }
  }

  @media (orientation: landscape) and (max-height: 540px) {
    .mf-write-body {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas: 'selector pad' 'generate pad';
      align-items: center;
      gap: 12px 18px;
      padding: 10px 14px;
    }

    .mf-selector {
      grid-area: selector;
      justify-self: center;
    }

    .mf-pad-col {
      grid-area: pad;
      width: auto;
    }

    .mf-generate-btn {
      grid-area: generate;
      justify-self: center;
    }
  }

  @media (max-width: 560px) {
    .mf-download-actions {
      width: 100%;
    }

    .mf-download-btn {
      flex: 1;
    }
  }
</style>
