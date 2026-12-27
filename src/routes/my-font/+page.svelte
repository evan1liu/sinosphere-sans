<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import type { PageData } from './$types';
  import {
    PERSONAL_FONT_BMP_FALLBACK_COUNT,
    PERSONAL_FONT_MAX_SAMPLES,
    PERSONAL_FONT_REGIONS,
    PERSONAL_FONT_STEPS,
    isPersonalFontUnlocked,
    resolveDefaultPersonalFontRegion,
  } from '$lib/domain/personalFontSession';
  import type {
    PersonalFontBuildResult,
    PersonalFontProgress,
    PersonalFontReference,
    PersonalFontRegion,
  } from '$lib/domain/personalFontTypes';
  import { validateStrokes } from '$lib/domain/strokeGeometry';
  import { t } from '$lib/i18n';
  import { getAppState } from '$lib/state/appState.svelte';
  import { submitDrawingApi } from '$lib/utils/drawApi';
  import { buildClientDrawingMeta, type CaptureStateSnapshot } from '$lib/utils/strokeCapture';
  import { formatCount } from '$lib/utils/formatNumber';
  import { fetchMyFontManifest, PersonalFontEngine } from '$lib/utils/personalFontEngine';
  import BackButton from '$lib/components/BackButton.svelte';
  import Icon from '$lib/components/Icon.svelte';
  import PersonalFontLetterStudio from '$lib/components/PersonalFontLetterStudio.svelte';
  import PersonalFontRefine from '$lib/components/PersonalFontRefine.svelte';
  import SeoHead from '$lib/components/SeoHead.svelte';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();

  type StudioTab = 'refine' | 'letter';

  let studioTab = $state<StudioTab>('refine');
  let region = $state<PersonalFontRegion>(resolveDefaultPersonalFontRegion(appState.lang, appState.selectedOriginId));
  let regionUserPicked = $state(false);
  let name = $state('');
  let samples = $state.raw<PersonalFontReference[]>([]);
  let sessionKey = $state(0);

  const engine = new PersonalFontEngine();

  let bmpCount = $state(PERSONAL_FONT_BMP_FALLBACK_COUNT);
  let building = $state(false);
  let reencodingRegion = $state(false);
  let regionEncodeSeq = 0;
  let buildProgress = $state<PersonalFontProgress | null>(null);
  let buildError = $state('');
  let buildResult = $state<(PersonalFontBuildResult & { downloadUrl: string }) | null>(null);

  const unlocked = $derived(isPersonalFontUnlocked(samples.length));
  const fontDisplayName = $derived(name.trim() || t(appState.dict, 'myFontYourStyle'));

  // Follow the user's already-selected language/country until they explicitly pick a regional standard at download.
  $effect(() => {
    if (!regionUserPicked) {
      region = resolveDefaultPersonalFontRegion(appState.lang, appState.selectedOriginId);
    }
  });

  function tabLabel(key: string, fallback: string): string {
    const val = t(appState.dict, key);
    return val !== key ? val : fallback;
  }

  function clearBuildResult(): void {
    if (buildResult) {
      URL.revokeObjectURL(buildResult.downloadUrl);
      buildResult = null;
    }
  }

  function submitSampleContribution(
    sample: Pick<PersonalFontReference, 'glyphId' | 'strokes' | 'region'>,
    capture: CaptureStateSnapshot | null
  ): void {
    if (!validateStrokes(sample.strokes).ok) return;
    const meta = buildClientDrawingMeta(capture, { surface: 'quick_draw', uiLang: appState.lang, strokes: sample.strokes });
    void submitDrawingApi({
      glyphId: sample.glyphId,
      strokes: sample.strokes,
      region: sample.region ?? region,
      meta,
      displayName: name.trim(),
    }).catch(() => {});
  }

  /** Append every newly written character (from #1 up to 64), silently contribute it, and re-encode style live. */
  async function handleSampleAdded(sample: PersonalFontReference, capture: CaptureStateSnapshot): Promise<void> {
    submitSampleContribution(sample, capture);
    if (samples.length >= PERSONAL_FONT_MAX_SAMPLES) return;
    const nextSamples = [...samples.filter((s) => s.glyphId !== sample.glyphId), sample].slice(0, PERSONAL_FONT_MAX_SAMPLES);
    samples = nextSamples;
    clearBuildResult();
    await engine.encode(nextSamples, region);
  }

  function handleRegionChange(nextRegion: PersonalFontRegion): void {
    regionUserPicked = true;
    if (nextRegion === region) return;
    region = nextRegion;
    clearBuildResult();
    buildError = '';
    if (samples.length > 0) {
      const mySeq = ++regionEncodeSeq;
      reencodingRegion = true;
      void engine
        .encode(samples, nextRegion)
        .catch(() => {})
        .finally(() => {
          if (mySeq === regionEncodeSeq) reencodingRegion = false;
        });
    }
  }

  function handleRestart(): void {
    if (building) return;
    samples = [];
    clearBuildResult();
    buildError = '';
    sessionKey += 1;
    studioTab = 'refine';
    void engine.reset().catch(() => {});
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
      const res = await engine.buildFont({
        tier: 'bmp',
        region,
        familyName: name.trim(),
        refs: samples,
        onProgress: (p) => (buildProgress = p),
      });
      clearBuildResult();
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
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('tab') === 'letter') {
      studioTab = 'letter';
    }
    // Warm ONNX WASM + models in the background so character #1 adapts immediately after writing.
    void engine.init().catch(() => {});
    void fetchMyFontManifest()
      .then((m) => {
        if (m?.bmpCount > 0) bmpCount = m.bmpCount;
      })
      .catch(() => {});
  });

  onDestroy(() => {
    clearBuildResult();
    engine.dispose();
  });
</script>

<SeoHead seo={data.seo} />

<main class="page-container mf-page letter-page">
  <h1 class="sr-only">{t(appState.dict, 'myFontTitle')}</h1>
  <BackButton fallbackHref="/" />

  <div class="mf-studio-tabs" role="tablist" aria-label={t(appState.dict, 'myFontTitle')}>
    <button
      type="button"
      role="tab"
      id="my-font-tab-refine"
      class="mf-studio-tab {studioTab === 'refine' ? 'is-active' : ''}"
      aria-selected={studioTab === 'refine'}
      onclick={() => (studioTab = 'refine')}
    >
      <span>{tabLabel('myFontTabRefine', 'Test & Refine')}</span>
    </button>
    <button
      type="button"
      role="tab"
      id="my-font-tab-letter"
      class="mf-studio-tab {studioTab === 'letter' ? 'is-active' : ''}"
      aria-selected={studioTab === 'letter'}
      onclick={() => (studioTab = 'letter')}
    >
      <span>{tabLabel('myFontTabLetter', 'Write a Letter')}</span>
    </button>
  </div>

  {#if studioTab === 'refine'}
    <PersonalFontRefine
      lang={appState.lang}
      dict={appState.dict}
      {engine}
      {region}
      {samples}
      {sessionKey}
      initialSeed={data.sessionSeed}
      onSampleAdded={handleSampleAdded}
    />
  {:else}
    <PersonalFontLetterStudio
      lang={appState.lang}
      dict={appState.dict}
      {engine}
      {region}
      {samples}
      displayName={name}
    />
  {/if}

  <section class="lab-panel mf-download-card" aria-label={t(appState.dict, 'myFontDownloadTtf')}>
    <div class="mf-download-controls">
      <label class="mf-field mf-download-name-field" for="my-font-name-input">
        <span class="mf-field-label">{t(appState.dict, 'myFontNameOptionalLabel')}</span>
        <input
          type="text"
          class="mf-name-input"
          id="my-font-name-input"
          bind:value={name}
          maxlength={32}
          autocomplete="off"
          placeholder=""
        />
      </label>

      <div class="mf-field mf-download-region-field">
        <span class="mf-field-label" id="my-font-region-label">{t(appState.dict, 'myFontRegionLabel')}</span>
        <div class="mf-region-grid" id="my-font-region-selector" role="radiogroup" aria-labelledby="my-font-region-label">
          {#each PERSONAL_FONT_REGIONS as opt (opt.id)}
            <button
              type="button"
              id="my-font-region-{opt.id}"
              class="mf-region-btn {region === opt.id ? 'is-active' : ''}"
              role="radio"
              aria-checked={region === opt.id}
              disabled={building}
              onclick={() => handleRegionChange(opt.id)}
            >
              <span class="mf-region-flag" aria-hidden="true">{opt.flag}</span>
              <span class="mf-region-code">{opt.label}</span>
            </button>
          {/each}
        </div>
      </div>
    </div>

    <div class="mf-download-head">
      <div class="mf-font-id">
        <span class="mf-font-name">{fontDisplayName}</span>
        <span class="mf-font-meta">
          <span>{formatCount(bmpCount)} {t(appState.dict, 'myFontGlyphsUnit')}</span>
          <span>{region.toUpperCase()}</span>
          <span>.ttf</span>
        </span>
      </div>
      <div class="mf-download-actions">
        {#if building}
          <button type="button" class="btn-ghost mf-cancel-btn" onclick={() => engine.cancel()}>
            <span>{t(appState.dict, 'myFontCancel')}</span>
          </button>
        {/if}
        <button
          type="button"
          class="cta-pill mf-download-btn"
          id="my-font-download-btn"
          disabled={!unlocked || building || reencodingRegion}
          onclick={handleDownload}
        >
          <Icon name={building || reencodingRegion ? 'loader-2' : 'download'} size={16} class={building || reencodingRegion ? 'mf-spin' : ''} />
          <span>{t(appState.dict, 'myFontDownloadTtf')}</span>
        </button>
      </div>
    </div>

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

    {#if samples.length > 0}
      <div class="mf-restart-row">
        <button type="button" class="btn-ghost mf-restart-btn" id="my-font-restart-btn" disabled={building} onclick={handleRestart}>
          <Icon name="rotate-ccw" size={14} />
          <span>{t(appState.dict, 'myFontRestart', { n: PERSONAL_FONT_STEPS })}</span>
        </button>
      </div>
    {/if}
  </section>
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

  .mf-studio-tabs {
    display: inline-grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 3px;
    align-self: center;
    width: min(340px, 100%);
    padding: 3px;
    margin: 2px 0 14px;
    background: var(--surface);
    border: 1px solid var(--hairline);
    border-radius: 10px;
  }

  .mf-studio-tab {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 8px 14px;
    border: 1px solid transparent;
    border-radius: 7px;
    background: transparent;
    color: var(--ink-soft);
    font: inherit;
    font-size: 13.5px;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
    transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
  }

  .mf-studio-tab:hover {
    color: var(--ink);
    background: var(--paper-deep);
  }

  .mf-studio-tab.is-active {
    background: var(--pill-active-bg);
    color: var(--pill-active-ink);
    border-color: var(--pill-active-border);
    font-weight: 600;
  }

  .mf-studio-tab:focus-visible {
    outline: 2px solid var(--seal);
    outline-offset: 2px;
  }

  .mf-field {
    display: flex;
    flex-direction: column;
    gap: 7px;
    min-width: 0;
  }

  .mf-field-label {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--ink-muted);
  }

  .mf-download-controls {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 12px 16px;
    align-items: end;
  }

  .mf-name-input {
    height: 40px;
    padding: 0 12px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--hairline-strong);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 14.5px;
    outline: none;
    transition: border-color 0.14s ease;
  }

  .mf-name-input:focus {
    border-color: var(--ink);
  }

  .mf-region-grid {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 6px;
  }

  .mf-region-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    height: 40px;
    padding: 0 6px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--hairline-strong);
    background: var(--paper);
    color: var(--ink);
    font: inherit;
    cursor: pointer;
    transition: border-color 0.14s ease, background 0.14s ease, transform 0.12s ease;
  }

  .mf-region-btn:hover:not(:disabled) {
    border-color: var(--ink-soft);
    background: var(--surface);
  }

  .mf-region-btn:active:not(:disabled) {
    transform: scale(0.98);
  }

  .mf-region-btn.is-active {
    border-color: var(--ink);
    background: var(--surface);
    box-shadow: inset 0 0 0 1px var(--ink);
  }

  .mf-region-btn:disabled {
    opacity: 0.55;
    cursor: default;
  }

  .mf-region-btn:focus-visible {
    outline: 2px solid var(--seal);
    outline-offset: 2px;
  }

  .mf-region-flag {
    font-size: 16px;
    line-height: 1;
  }

  .mf-region-code {
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.02em;
  }

  .mf-cancel-btn,
  .mf-restart-btn {
    cursor: pointer;
  }

  .mf-restart-btn:disabled {
    cursor: default;
  }

  .mf-progress-track {
    width: 100%;
    height: 4px;
    border-radius: 999px;
    background: var(--paper-deep);
    overflow: hidden;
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
    gap: 14px;
    margin-top: 20px;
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

  @media (max-width: 640px) {
    .mf-download-controls {
      grid-template-columns: minmax(0, 1fr);
    }

    .mf-region-btn {
      flex-direction: column;
      height: 46px;
      gap: 2px;
      padding: 4px 2px;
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
