<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import {
    PERSONAL_FONT_MAX_SAMPLES,
    PERSONAL_FONT_STEPS,
    canAddPersonalFontSample,
    createSeededRng,
    isPersonalFontComplete,
    pickPersonalFontRefinePrompt,
    pickPersonalFontSession,
  } from '$lib/domain/personalFontSession';
  import type { PersonalFontPrompt, PersonalFontReference, PersonalFontRegion } from '$lib/domain/personalFontTypes';
  import { fitBox, validateStrokes } from '$lib/domain/strokeGeometry';
  import { STROKE_WIDTH, adaptiveStrokeWidth, pointsToSmoothPath } from '$lib/domain/strokePath';
  import { t, type Dict } from '$lib/i18n';
  import { getAppState } from '$lib/state/appState.svelte';
  import type { LangCode, Stroke } from '$lib/types';
  import type { PersonalFontEngine } from '$lib/utils/personalFontEngine';
  import type { CaptureStateSnapshot } from '$lib/utils/strokeCapture';
  import Icon from './Icon.svelte';
  import PersonalFontPad from './PersonalFontPad.svelte';

  interface Props {
    lang: LangCode;
    dict: Dict;
    engine: PersonalFontEngine;
    region: PersonalFontRegion;
    samples: PersonalFontReference[];
    sessionKey?: number;
    initialSeed?: number;
    onSampleAdded: (sample: PersonalFontReference, capture: CaptureStateSnapshot) => Promise<void> | void;
    onComplete?: () => void;
  }

  let { lang, dict, engine, region, samples, sessionKey = 0, initialSeed = undefined, onSampleAdded, onComplete }: Props = $props();

  const appState = getAppState();

  function label(key: string, fallback: string, vars?: Record<string, string | number>): string {
    const raw = t(dict, key, vars);
    if (raw !== key) return raw;
    if (!vars) return fallback;
    return fallback.replace(/\{(\w+)\}/g, (_, k: string) => (vars[k] !== undefined ? String(vars[k]) : `{${k}}`));
  }

  function buildInitialQueue(reg: PersonalFontRegion, exclude: ReadonlySet<string>, rng: () => number = Math.random): PersonalFontPrompt[] {
    return pickPersonalFontSession(reg, rng).filter((p) => !exclude.has(p.glyphId));
  }

  const seenGlyphIds = new Set<string>(untrack(() => samples.map((s) => s.glyphId)));
  const initialRng = untrack(() => (typeof initialSeed === 'number' ? createSeededRng(initialSeed) : Math.random));
  let promptQueue: PersonalFontPrompt[] = buildInitialQueue(untrack(() => region), seenGlyphIds, initialRng);

  function dequeuePrompt(reg: PersonalFontRegion): PersonalFontPrompt {
    while (promptQueue.length > 0) {
      const next = promptQueue.shift()!;
      if (!seenGlyphIds.has(next.glyphId)) {
        seenGlyphIds.add(next.glyphId);
        return next;
      }
    }
    const next = pickPersonalFontRefinePrompt(reg, seenGlyphIds);
    seenGlyphIds.add(next.glyphId);
    return next;
  }

  let prompt = $state<PersonalFontPrompt>(dequeuePrompt(untrack(() => region)));
  let roundKey = $state(0);
  let step = $state<'write' | 'compare'>('write');
  let drawnStrokes = $state.raw<Stroke[]>([]);
  let drawnCapture = $state.raw<CaptureStateSnapshot | null>(null);
  let predictedStrokes = $state.raw<Stroke[] | null>(null);
  let comparedPredicted = $state.raw<Stroke[]>([]);
  let comparedActual = $state.raw<Stroke[]>([]);
  let comparing = $state(false);
  let adapting = $state(false);
  let adaptError = $state('');
  let predictionError = $state('');

  let predictionSeq = 0;
  let predictionPromise: Promise<Stroke[]> | null = null;
  let adaptPromise: Promise<void> = Promise.resolve();
  let active = false;
  let prevSessionKey = untrack(() => sessionKey);
  let prevRegion = untrack(() => region);

  const canCompare = $derived(drawnCapture !== null && validateStrokes(drawnStrokes).ok);
  const isComplete = $derived(isPersonalFontComplete(samples.length));
  const clampedCount = $derived(Math.min(samples.length, PERSONAL_FONT_STEPS));
  const progressPercent = $derived(Math.min(100, (clampedCount / PERSONAL_FONT_STEPS) * 100));
  const inspectLabel = $derived(t(dict, 'playInspectChar'));
  const headingText = $derived(label('myFontRefineHeading', 'Learning your handwriting'));
  const learningCueText = $derived(adapting ? label('myFontRefineUpdating', 'Updating your style…') : headingText);
  const overlayPredictedWidth = $derived(adaptiveStrokeWidth(STROKE_WIDTH.STANDARD, comparedPredicted.length || 1));
  const overlayActualWidth = $derived(adaptiveStrokeWidth(STROKE_WIDTH.STANDARD, comparedActual.length || 1));

  function prefetchPrediction(target: PersonalFontPrompt, targetRegion: PersonalFontRegion, targetSamples: PersonalFontReference[]): void {
    const seq = ++predictionSeq;
    predictedStrokes = null;
    predictionError = '';
    predictionPromise = adaptPromise
      .catch(() => {})
      .then(() => engine.preview([target.char], targetRegion, targetSamples))
      .then((glyphs) => {
        const found = glyphs.find((g) => g.char === target.char) ?? glyphs[0];
        const strokes = found?.strokes ?? [];
        if (active && seq === predictionSeq) predictedStrokes = strokes;
        return strokes;
      })
      .catch((err: unknown) => {
        if (active && seq === predictionSeq) {
          predictedStrokes = [];
          predictionError = (err as Error)?.message || 'Could not predict this character.';
        }
        return [];
      });
  }

  function resetLoop(reg: PersonalFontRegion): void {
    seenGlyphIds.clear();
    promptQueue = buildInitialQueue(reg, seenGlyphIds);
    const first = dequeuePrompt(reg);
    prompt = first;
    roundKey += 1;
    step = 'write';
    drawnStrokes = [];
    drawnCapture = null;
    comparedPredicted = [];
    comparedActual = [];
    comparing = false;
    adapting = false;
    adaptError = '';
    predictionError = '';
    adaptPromise = Promise.resolve();
    if (active) prefetchPrediction(first, reg, []);
  }

  $effect(() => {
    const sk = sessionKey;
    if (sk !== prevSessionKey) {
      prevSessionKey = sk;
      untrack(() => resetLoop(region));
    }
  });

  $effect(() => {
    const nextRegion = region;
    if (nextRegion !== prevRegion) {
      prevRegion = nextRegion;
      untrack(() => {
        if (active && step === 'write' && drawnStrokes.length === 0) {
          seenGlyphIds.delete(prompt.glyphId);
          promptQueue = buildInitialQueue(nextRegion, seenGlyphIds);
          const next = dequeuePrompt(nextRegion);
          prompt = next;
          roundKey += 1;
          prefetchPrediction(next, nextRegion, samples);
        } else {
          promptQueue = buildInitialQueue(nextRegion, seenGlyphIds);
          if (active && step === 'write') {
            prefetchPrediction(prompt, nextRegion, samples);
          }
        }
      });
    }
  });

  function handlePadChange(strokes: Stroke[], capture: CaptureStateSnapshot): void {
    drawnStrokes = strokes;
    drawnCapture = capture;
  }

  async function handleCompare(): Promise<void> {
    if (comparing || step !== 'write' || !canCompare || !drawnCapture || isComplete) return;
    comparing = true;
    const rawStrokes = drawnStrokes;
    const capture = drawnCapture;
    const target = prompt;
    const currentRegion = region;

    let pred = predictedStrokes;
    if (pred === null && predictionPromise) {
      pred = await predictionPromise;
    }
    pred = pred ?? [];
    if (!active) return;

    // Keep neural prediction in canonical D1 0..1000 space (no double fitBox distortion); fitBox raw user strokes to match.
    comparedPredicted = pred;
    comparedActual = fitBox(rawStrokes);
    step = 'compare';
    comparing = false;

    const sample: PersonalFontReference = {
      char: target.char,
      glyphId: target.glyphId,
      strokes: rawStrokes,
      region: currentRegion,
    };

    const willUpdate = canAddPersonalFontSample(samples.length);
    adapting = willUpdate;
    adaptError = '';

    const run = Promise.resolve(onSampleAdded(sample, capture))
      .catch((err: unknown) => {
        if (active) adaptError = (err as Error)?.message || 'Could not update your handwriting model.';
      })
      .finally(() => {
        if (active) adapting = false;
      });
    adaptPromise = run;
  }

  function handleNext(): void {
    if (isPersonalFontComplete(samples.length) || samples.length >= PERSONAL_FONT_MAX_SAMPLES) {
      onComplete?.();
      return;
    }
    for (const s of samples) seenGlyphIds.add(s.glyphId);
    const next = dequeuePrompt(region);
    prompt = next;
    roundKey += 1;
    drawnStrokes = [];
    drawnCapture = null;
    comparedPredicted = [];
    comparedActual = [];
    adaptError = '';
    step = 'write';
    prefetchPrediction(next, region, samples);
  }

  function handleFinish(): void {
    onComplete?.();
  }

  onMount(() => {
    void lang;
    active = true;
    prefetchPrediction(prompt, region, samples);
    return () => {
      active = false;
      predictionSeq += 1;
    };
  });
</script>

<section class="lab-panel mf-refine-card" id="my-font-refine" aria-label={headingText}>
  <div class="session-progress-bar mf-refine-progress" aria-hidden="true">
    <div class="session-progress-fill" style="width:{progressPercent}%;"></div>
  </div>

  <div class="mf-refine-head">
    <div class="mf-refine-cue" role="status" aria-live="polite">
      <span class="mf-learning-dot {adapting ? 'is-updating' : ''}" aria-hidden="true"></span>
      <h2 class="mf-refine-title" id="my-font-learning-cue">{learningCueText}</h2>
    </div>
    <span class="mf-refine-status" id="my-font-refine-progress">
      {clampedCount} / {PERSONAL_FONT_STEPS}
    </span>
  </div>

  {#if step === 'write' && !isComplete}
    <div class="mf-refine-stage" data-step="write">
      <div class="mf-refine-prompt-row">
        <button
          type="button"
          class="mf-refine-prompt-btn"
          id="my-font-refine-prompt-char"
          title={inspectLabel}
          aria-label={`${inspectLabel}: ${prompt.char}`}
          onclick={() => appState.openCharModal(prompt.char, prompt.glyphId)}
        >
          <span class="session-prompt-char" lang="und">{prompt.char}</span>
        </button>
      </div>

      <div class="mf-refine-pad-wrap">
        <PersonalFontPad
          char={prompt.char}
          stepKey={`${roundKey}:${prompt.glyphId}`}
          initialStrokes={[]}
          initialCapture={null}
          onChange={handlePadChange}
        />
      </div>

      <button
        type="button"
        class="btn-start-drawing mf-refine-cta"
        id="my-font-refine-compare-btn"
        disabled={!canCompare || comparing}
        onclick={handleCompare}
      >
        {#if comparing}
          <Icon name="loader-2" size={16} class="mf-spin" />
        {/if}
        <span>{label('myFontRefineCompare', 'Compare with prediction')}</span>
      </button>
    </div>
  {:else if step === 'compare'}
    <div class="mf-refine-stage" data-step="compare">
      <div class="mf-refine-prompt-row">
        <button
          type="button"
          class="mf-refine-prompt-btn"
          id="my-font-refine-compared-char"
          title={inspectLabel}
          aria-label={`${inspectLabel}: ${prompt.char}`}
          onclick={() => appState.openCharModal(prompt.char, prompt.glyphId)}
        >
          <span class="session-prompt-char" lang="und">{prompt.char}</span>
        </button>
      </div>

      <div class="mf-overlay-wrap" id="my-font-refine-overlay-box">
        <div class="mf-specimen-box mf-specimen-box-overlay">
          <svg viewBox="0 0 1000 1000" width="100%" height="100%" aria-hidden="true" style="display: block; overflow: visible;">
            <rect
              x="115"
              y="115"
              width="770"
              height="770"
              fill="none"
              stroke="var(--grid-inner, rgba(140, 125, 105, 0.22))"
              stroke-width="2"
            />
            {#if comparedPredicted.length > 0}
              <g class="mf-overlay-predicted" fill="none" stroke="var(--seal)" stroke-width={overlayPredictedWidth} stroke-linecap="round" stroke-linejoin="round">
                {#each comparedPredicted as stroke, k (k)}
                  <path d={pointsToSmoothPath(stroke)} />
                {/each}
              </g>
            {/if}
            <g class="mf-overlay-actual" fill="none" stroke="var(--glyph-ink, var(--ink))" stroke-width={overlayActualWidth} stroke-linecap="round" stroke-linejoin="round">
              {#each comparedActual as stroke, k (k)}
                <path d={pointsToSmoothPath(stroke)} />
              {/each}
            </g>
          </svg>
        </div>
        <div class="mf-overlay-legend">
          <span class="mf-legend-item">
            <span class="mf-legend-swatch is-predicted" aria-hidden="true"></span>
            <span>{label('myFontRefinePredicted', 'Predicted')}</span>
          </span>
          <span class="mf-legend-item">
            <span class="mf-legend-swatch is-actual" aria-hidden="true"></span>
            <span>{label('myFontRefineActual', 'You wrote')}</span>
          </span>
        </div>
      </div>

      {#if predictionError}
        <div class="inline-alert error mf-refine-alert" role="alert">{predictionError}</div>
      {/if}
      {#if adaptError}
        <div class="inline-alert error mf-refine-alert" role="alert">{adaptError}</div>
      {/if}

      {#if isComplete}
        <button
          type="button"
          class="btn-start-drawing mf-refine-cta"
          id="my-font-refine-finish-btn"
          onclick={handleFinish}
        >
          <Icon name="check" size={16} />
          <span>{label('myFontRefineFinish', 'Finish')}</span>
        </button>
      {:else}
        <button
          type="button"
          class="btn-start-drawing mf-refine-cta"
          id="my-font-refine-next-btn"
          onclick={handleNext}
        >
          <span>{label('myFontRefineNext', 'Next character')}</span>
          <Icon name="arrow-right" size={16} />
        </button>
      {/if}
    </div>
  {/if}
</section>

<style>
  .mf-refine-card {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 16px;
    padding: 20px 20px 24px;
    overflow: hidden;
  }

  .mf-refine-progress {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
  }

  .mf-refine-progress :global(.session-progress-fill) {
    transition: width 0.34s var(--ease-apple, cubic-bezier(0.22, 1, 0.36, 1));
  }

  .mf-refine-stage {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 16px;
    width: 100%;
    animation: mf-stage-in 0.22s var(--ease-apple, cubic-bezier(0.22, 1, 0.36, 1)) both;
  }

  @keyframes mf-stage-in {
    from {
      opacity: 0;
      transform: translateY(4px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .mf-refine-stage {
      animation: none;
    }
  }

  .mf-refine-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 6px 14px;
    width: 100%;
  }

  .mf-refine-cue {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .mf-learning-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--seal);
    flex-shrink: 0;
    opacity: 0.85;
    animation: mf-learn-pulse 2.4s ease-in-out infinite;
  }

  .mf-learning-dot.is-updating {
    opacity: 1;
    box-shadow: 0 0 0 3px var(--seal-soft);
    animation: mf-learn-pulse 0.85s ease-in-out infinite;
  }

  @keyframes mf-learn-pulse {
    0%, 100% {
      opacity: 0.45;
      transform: scale(0.9);
    }
    50% {
      opacity: 1;
      transform: scale(1.08);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .mf-learning-dot {
      animation: none;
      opacity: 0.85;
    }
  }

  .mf-refine-title {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    letter-spacing: -0.015em;
    color: var(--ink);
  }

  .mf-refine-status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
    color: var(--ink-muted);
    font-variant-numeric: tabular-nums;
  }

  .mf-refine-prompt-row {
    display: flex;
    justify-content: center;
  }

  .mf-refine-prompt-btn {
    display: inline-flex;
    font: inherit;
    color: inherit;
    background: none;
    border: 0;
    padding: 2px 10px;
    margin: 0;
    border-radius: 8px;
    cursor: pointer;
    transition: background 0.14s ease, color 0.14s ease;
  }

  .mf-refine-prompt-btn:hover {
    background: var(--paper-deep);
    color: var(--seal);
  }

  .mf-refine-prompt-btn:focus-visible {
    outline: 2px solid var(--seal);
    outline-offset: 2px;
  }

  .mf-refine-pad-wrap {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    width: 100%;
  }

  .mf-refine-cta {
    width: min(360px, 100%);
    gap: 8px;
    font-size: 15px;
    padding: 12px 20px;
    cursor: pointer;
  }

  .mf-refine-cta:disabled {
    cursor: default;
  }

  .mf-specimen-box {
    width: 100%;
    aspect-ratio: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--canvas-bg);
    border: 1px solid var(--hairline-strong);
    border-radius: var(--radius-md);
    overflow: hidden;
  }

  .mf-overlay-wrap {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    width: min(308px, 100%);
  }

  .mf-specimen-box-overlay {
    width: 100%;
  }

  .mf-overlay-predicted {
    opacity: 0.44;
  }

  .mf-overlay-legend {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 20px;
    font-size: 12.5px;
    color: var(--ink-soft);
  }

  .mf-legend-item {
    display: inline-flex;
    align-items: center;
    gap: 7px;
  }

  .mf-legend-swatch {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .mf-legend-swatch.is-predicted {
    background: var(--seal);
    opacity: 0.6;
  }

  .mf-legend-swatch.is-actual {
    background: var(--glyph-ink, var(--ink));
  }

  .mf-refine-alert {
    width: 100%;
    margin: 0;
  }

  @media (max-width: 480px) {
    .mf-refine-card {
      padding: 16px 14px 20px;
    }
  }
</style>
