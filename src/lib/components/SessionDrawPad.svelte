<script lang="ts">
  import { untrack } from 'svelte';
  import { defaultShowTraceGuide, isHistoricalGlyph, isIntricateHistoricalGlyph } from '$lib/domain/catalogRanges';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { StrokeCaptureSession, type CaptureStateSnapshot } from '$lib/utils/strokeCapture';
  import {
    StylusPointerGuard, attachDrawingSurfaceGuards, getEventTimestamp,
    tryReleasePointerCapture, trySetPointerCapture, type StylusPointerType,
  } from '$lib/utils/stylusGuard';
  import { trackEvent } from '$lib/utils/telemetry';
  import { getAppState, pickGameRegionReading } from '$lib/state/appState.svelte';
  import { speakRegionalReading, stopPronunciationSpeech } from '$lib/utils/pronunciationAudio';
  import { t, type Dict } from '$lib/i18n';
  import type { GlyphMeta, LangCode, RegionalReading, RegionId, Stroke } from '$lib/types';
  import GlyphSvg from './GlyphSvg.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    lang: LangCode;
    dict: Dict;
    glyph: GlyphMeta;
    originId?: RegionId | null;
    regionalReadings?: RegionalReading[];
    stepIdx: number;
    totalSteps: number;
    stepBadgeText?: string;
    isLastStep?: boolean;
    strokes: Stroke[];
    captureState?: CaptureStateSnapshot | null;
    onStrokesChange: (next: Stroke[], capture?: CaptureStateSnapshot) => void;
    onBack: () => void;
    onNext: () => void;
  }

  let {
    lang,
    dict,
    glyph,
    originId = null,
    regionalReadings = [],
    stepIdx,
    totalSteps,
    stepBadgeText,
    isLastStep,
    strokes,
    captureState = null,
    onStrokesChange,
    onBack,
    onNext,
  }: Props = $props();

  const appState = getAppState();
  let canvasEl = $state<HTMLDivElement | null>(null);
  let activeStroke = $state.raw<Stroke | null>(null);
  let showTraceGuide = $state(defaultShowTraceGuide(untrack(() => glyph)));
  let isPenInput = $state(false);
  let prevIsPenInput = false;
  let reportedPointer = false;
  let syncedStepKey = '';
  let activeRect: DOMRect | null = null;
  let pendingRaf = 0;
  const capture = new StrokeCaptureSession();
  const guard = new StylusPointerGuard();
  const isHistorical = $derived(isHistoricalGlyph(glyph));
  const isIntricateHistorical = $derived(isIntricateHistoricalGlyph(glyph));
  const liveStrokeBase = $derived(isPenInput ? STROKE_WIDTH.STYLUS_LIVE : STROKE_WIDTH.STANDARD);
  const previewStrokes = $derived(activeStroke ? [...strokes, activeStroke] : strokes);
  const badgeText = $derived(stepBadgeText ?? `${stepIdx + 1} / ${totalSteps}`);
  const finalStep = $derived(isLastStep ?? stepIdx + 1 >= totalSteps);
  // Pronounce in player's own language when used in their country, else in the character's native region [R566].
  const gameReading = $derived(pickGameRegionReading(glyph, regionalReadings, originId, lang));
  const pronounceLabel = $derived(t(dict, 'playPronounceChar') !== 'playPronounceChar' ? t(dict, 'playPronounceChar') : 'Listen');
  let speaking = $state(false);

  function handlePronounce(): void {
    const item = gameReading;
    if (!item) return;
    let ended = false;
    speaking = true;
    const started = speakRegionalReading(item, glyph.char, lang, {
      onStart: () => { if (!ended) speaking = true; },
      onEnd: () => { ended = true; speaking = false; },
    });
    if (!started) speaking = false;
  }

  $effect(() => () => stopPronunciationSpeech());

  function cancelPendingFrame(): void {
    if (pendingRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(pendingRaf);
    pendingRaf = 0;
  }

  function scheduleActivePreview(): void {
    if (typeof requestAnimationFrame !== 'function') {
      if (capture.activeStroke) activeStroke = [...capture.activeStroke];
      return;
    }
    if (pendingRaf) return;
    pendingRaf = requestAnimationFrame(() => {
      pendingRaf = 0;
      if (capture.activeStroke) activeStroke = [...capture.activeStroke];
    });
  }

  function commitCapturedStroke(
    e?: PointerEvent | null,
    opts?: { appendFinalPoint?: boolean; force?: boolean }
  ): void {
    cancelPendingFrame();
    const rect = activeRect ?? canvasEl?.getBoundingClientRect() ?? null;
    const finished = capture.endStroke(e, {
      rect,
      appendFinalPoint: opts?.appendFinalPoint,
      force: opts?.force,
    });
    activeStroke = null;
    activeRect = null;
    if (!finished) return;
    onStrokesChange([...strokes, finished.stroke], finished.snapshot);
  }

  function discardActiveStroke(): void {
    cancelPendingFrame();
    isPenInput = prevIsPenInput;
    capture.discardActiveStroke();
    activeStroke = null;
    activeRect = null;
  }

  $effect(() => {
    const key = `${stepIdx}:${glyph.id}`;
    if (key === syncedStepKey) return;
    syncedStepKey = key;
    showTraceGuide = defaultShowTraceGuide(untrack(() => glyph));
    if (untrack(() => speaking)) { stopPronunciationSpeech(); speaking = false; }
    cancelPendingFrame();
    guard.resetActive();
    activeStroke = null;
    activeRect = null;
    capture.reset(untrack(() => captureState ?? null));
  });

  $effect(() => {
    const el = canvasEl;
    if (!el) return;
    const detachSurface = attachDrawingSurfaceGuards(el);
    const invalidateRect = () => { activeRect = null; };
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(invalidateRect) : null;
    ro?.observe(el);
    const onWinUp = (e: PointerEvent) => handlePointerEnd(e, 'up');
    const onWinCancel = (e: PointerEvent) => handlePointerEnd(e, 'cancel');
    const onWinBlur = () => handleWindowBlur();
    window.addEventListener('pointerup', onWinUp);
    window.addEventListener('pointercancel', onWinCancel);
    window.addEventListener('blur', onWinBlur);
    window.addEventListener('resize', invalidateRect);
    window.addEventListener('orientationchange', invalidateRect);
    return () => {
      cancelPendingFrame();
      detachSurface();
      ro?.disconnect();
      window.removeEventListener('pointerup', onWinUp);
      window.removeEventListener('pointercancel', onWinCancel);
      window.removeEventListener('blur', onWinBlur);
      window.removeEventListener('resize', invalidateRect);
      window.removeEventListener('orientationchange', invalidateRect);
    };
  });

  function handlePointerDown(e: PointerEvent): void {
    if (!canvasEl) return;
    const decision = guard.onPointerDown(e);
    if (decision.action === 'ignore') {
      if (decision.reason === 'palm_suppressed') e.preventDefault();
      return;
    }
    startStrokeFromDecision(e, decision);
  }

  function startStrokeFromDecision(
    e: PointerEvent,
    decision: { pointerId: number; pointerType: StylusPointerType; prior: 'none' | 'commit' | 'discard'; priorPointerId: number | null }
  ): void {
    if (!canvasEl) return;
    e.preventDefault();
    window.getSelection?.()?.removeAllRanges?.();
    if (decision.priorPointerId !== null && decision.priorPointerId !== decision.pointerId) {
      tryReleasePointerCapture(canvasEl, decision.priorPointerId);
    }
    if (decision.prior === 'commit') commitCapturedStroke(null, { force: true, appendFinalPoint: false });
    else if (decision.prior === 'discard') discardActiveStroke();
    prevIsPenInput = isPenInput;
    isPenInput = e.pointerType === 'pen';
    if (decision.pointerType === 'pen') isPenInput = true;
    trySetPointerCapture(canvasEl, decision.pointerId);
    if (!reportedPointer) {
      reportedPointer = true;
      trackEvent('drawing_input', { dim: 'session', ptr: decision.pointerType, lang });
    }
    const rect = canvasEl.getBoundingClientRect();
    activeRect = rect;
    const pts = capture.beginStroke(e, rect, window.devicePixelRatio);
    if (pts) activeStroke = [...pts];
  }

  function handlePointerMove(e: PointerEvent): void {
    if (!canvasEl) return;
    const decision = guard.onPointerMoveDecision(e);
    if (decision.action === 'ignore') return;
    if (decision.action === 'recover_start') {
      startStrokeFromDecision(e, decision);
      return;
    }
    if (!capture.isDrawing) return;
    e.preventDefault();
    const rect = activeRect ?? (activeRect = canvasEl.getBoundingClientRect());
    if (capture.moveStroke(e, rect)) scheduleActivePreview();
  }

  function handlePointerEnd(e: PointerEvent, kind: 'up' | 'cancel' | 'lostcapture'): void {
    const decision = guard.onPointerEnd(e, kind);
    if (decision.action === 'ignore') return;
    if (kind === 'up' || kind === 'cancel') e.preventDefault();
    if (decision.action === 'discard') { discardActiveStroke(); return; }
    commitCapturedStroke(e, { appendFinalPoint: decision.appendFinalPoint });
  }

  function handleWindowBlur(): void {
    const decision = guard.onPointerEnd(null, 'blur');
    if (decision.action === 'ignore') return;
    if (decision.action === 'discard') { discardActiveStroke(); return; }
    commitCapturedStroke(null, { force: true, appendFinalPoint: false });
  }

  function handleUndo(): void {
    if (strokes.length === 0) return;
    const snap = capture.undo();
    onStrokesChange(strokes.slice(0, -1), snap);
  }

  function handleClear(): void {
    if (strokes.length === 0 && !activeStroke) return;
    cancelPendingFrame();
    guard.resetActive();
    activeStroke = null;
    activeRect = null;
    const snap = capture.clear();
    onStrokesChange([], snap);
  }
</script>

<div class="play-char-studio">
  <div class="play-char-prompt">
    <div class="play-char-specimen">
      {#if badgeText}
        <span class="session-step-badge play-step-pill">{badgeText}</span>
      {/if}
      <span
        class="session-prompt-char-display {isIntricateHistorical ? 'is-intricate' : ''}"
        id="game-prompt-char"
      ><span class="session-prompt-char {isHistorical ? 'is-historical' : ''} {isIntricateHistorical ? 'is-intricate' : ''}">{glyph.char}</span></span>
      {#if glyph.flags || gameReading}
        <div class="play-char-meta">
          {#if glyph.flags}
            <span class="play-char-flags" aria-hidden="true">{glyph.flags}</span>
          {/if}
          {#if gameReading}
            <button
              type="button"
              class="game-pronounce-btn {speaking ? 'is-speaking' : ''}"
              id="game-pronounce-btn"
              title={pronounceLabel}
              aria-label={`${pronounceLabel}: ${glyph.char}`}
              aria-pressed={speaking}
              onclick={handlePronounce}
            >
              <Icon name="volume-2" size={15} />
            </button>
          {/if}
        </div>
      {/if}
    </div>
  </div>

  <div
    bind:this={canvasEl}
    class="canvas-frame play-char-canvas"
    id="session-draw-canvas"
    role="application"
    aria-label={glyph.char}
    onpointerenter={(e) => guard.recordPenActivity(e, getEventTimestamp(e))}
    onpointerdown={handlePointerDown}
    onpointermove={handlePointerMove}
    onpointerup={(e) => handlePointerEnd(e, 'up')}
    onpointercancel={(e) => handlePointerEnd(e, 'cancel')}
    onlostpointercapture={(e) => handlePointerEnd(e, 'lostcapture')}
    oncontextmenu={(e) => e.preventDefault()}
  >
    <GlyphSvg
      strokes={previewStrokes}
      expectedStrokeCount={glyph.expectedStrokeCount ?? null}
      strokeWidth={liveStrokeBase}
      colorByOrder
      darkMode={appState.isDark}
      showGrid="tian"
      showInnerFrame={true}
      ghostChar={glyph.char}
      showGhost={showTraceGuide}
      highContrastGhost={isIntricateHistorical}
      class="canvas-ink-svg"
    />
  </div>

  <div class="play-char-controls play-unified-bar">
    <div class="play-draw-tools">
      <button type="button" class="btn-ghost play-tool-btn" id="session-undo-btn" disabled={strokes.length === 0} onclick={handleUndo}>
        <Icon name="undo-2" size={15} /><span>{t(dict, 'undo')}</span>
      </button>
      <button type="button" class="btn-ghost play-tool-btn" id="session-clear-btn" disabled={strokes.length === 0} onclick={handleClear}>
        <Icon name="trash-2" size={15} /><span>{t(dict, 'clear')}</span>
      </button>
      <button
        type="button"
        class="btn-ghost play-tool-btn trace-guide-toggle {showTraceGuide ? 'active' : ''}"
        id="session-guide-btn"
        aria-pressed={showTraceGuide}
        aria-label="Trace guide"
        title="Trace guide"
        onclick={() => (showTraceGuide = !showTraceGuide)}
      >
        <Icon name={showTraceGuide ? 'eye' : 'eye-off'} size={15} />
      </button>
    </div>

    <div class="play-draw-nav">
      {#if stepIdx > 0}
        <button type="button" class="btn-ghost play-nav-back-btn" id="session-back-btn" onclick={onBack}>
          <Icon name="arrow-left" size={16} /><span>{t(dict, 'back')}</span>
        </button>
      {/if}
      <button type="button" class="btn-start-drawing play-nav-next-btn" id="session-next-btn" disabled={strokes.length === 0} onclick={onNext}>
        <span>{finalStep ? t(dict, 'seeMyResults') : t(dict, 'next')}</span>
        <Icon name="arrow-right" size={17} />
      </button>
    </div>
  </div>
</div>

<style>
  .session-prompt-char-display {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font: inherit;
    color: inherit;
    padding: 4px 8px;
    margin: 0;
    border-radius: 12px;
  }
  .session-prompt-char-display.is-intricate {
    min-width: 68px;
    height: 68px;
    padding: 4px 8px;
    border: 1px solid var(--hairline-strong);
    background: var(--surface);
    border-radius: 12px;
  }
  @media (min-width: 720px) {
    .session-prompt-char-display {
      padding: 6px 10px;
    }
    .session-prompt-char-display.is-intricate {
      min-width: 100px;
      height: 100px;
      padding: 6px 10px;
    }
  }
  @media (orientation: landscape) and (max-height: 540px) {
    .session-prompt-char-display {
      padding: 2px 6px;
    }
    .session-prompt-char-display.is-intricate {
      min-width: 68px;
      height: 68px;
      padding: 4px 6px;
    }
  }
</style>
