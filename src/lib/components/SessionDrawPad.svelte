<script lang="ts">
  import { untrack } from 'svelte';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { StrokeCaptureSession, type CaptureStateSnapshot } from '$lib/utils/strokeCapture';
  import {
    StylusPointerGuard, attachDrawingSurfaceGuards, getEventTimestamp,
    tryReleasePointerCapture, trySetPointerCapture,
  } from '$lib/utils/stylusGuard';
  import { trackEvent } from '$lib/utils/telemetry';
  import { getAppState } from '$lib/state/appState.svelte';
  import { t, type Dict } from '$lib/i18n';
  import type { GlyphMeta, LangCode, Stroke } from '$lib/types';
  import GlyphSvg from './GlyphSvg.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    lang: LangCode;
    dict: Dict;
    glyph: GlyphMeta;
    stepIdx: number;
    totalSteps: number;
    stepBadgeText?: string;
    progressPct?: number;
    isLastStep?: boolean;
    strokes: Stroke[];
    captureState?: CaptureStateSnapshot | null;
    onStrokesChange: (next: Stroke[], capture?: CaptureStateSnapshot) => void;
    onBack: () => void;
    onNext: () => void;
    onClose: () => void;
  }

  let {
    lang,
    dict,
    glyph,
    stepIdx,
    totalSteps,
    stepBadgeText,
    progressPct,
    isLastStep,
    strokes,
    captureState = null,
    onStrokesChange,
    onBack,
    onNext,
    onClose,
  }: Props = $props();

  const appState = getAppState();
  let canvasEl = $state<HTMLDivElement | null>(null);
  let activeStroke = $state.raw<Stroke | null>(null);
  let showTraceGuide = $state(false);
  let isPenInput = $state(false);
  let prevIsPenInput = false;
  let reportedPointer = false;
  let syncedStepKey = '';
  let activeRect: DOMRect | null = null;
  let pendingRaf = 0;
  const capture = new StrokeCaptureSession();
  const guard = new StylusPointerGuard();
  const liveStrokeBase = $derived(isPenInput ? STROKE_WIDTH.STYLUS_LIVE : STROKE_WIDTH.STANDARD);
  const previewStrokes = $derived(activeStroke ? [...strokes, activeStroke] : strokes);
  const badgeText = $derived(stepBadgeText ?? `${stepIdx + 1} / ${totalSteps}`);
  const fillPct = $derived(progressPct ?? ((stepIdx + 1) / Math.max(1, totalSteps)) * 100);
  const finalStep = $derived(isLastStep ?? stepIdx + 1 >= totalSteps);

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
    showTraceGuide = false;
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
    e.preventDefault();
    window.getSelection?.()?.removeAllRanges?.();
    if (decision.priorPointerId !== null && decision.priorPointerId !== decision.pointerId) {
      tryReleasePointerCapture(canvasEl, decision.priorPointerId);
    }
    if (decision.prior === 'commit') commitCapturedStroke(null, { force: true, appendFinalPoint: false });
    else if (decision.prior === 'discard') discardActiveStroke();
    prevIsPenInput = isPenInput;
    isPenInput = e.pointerType === 'pen';
    trySetPointerCapture(canvasEl, decision.pointerId);
    if (!reportedPointer) {
      reportedPointer = true;
      trackEvent('drawing_input', { dim: 'session', ptr: e.pointerType || 'unknown', lang });
    }
    const rect = canvasEl.getBoundingClientRect();
    activeRect = rect;
    const pts = capture.beginStroke(e, rect, window.devicePixelRatio);
    if (pts) activeStroke = [...pts];
  }

  function handlePointerMove(e: PointerEvent): void {
    if (!guard.onPointerMove(e) || !capture.isDrawing || !canvasEl) return;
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

<div class="session-progress-bar" aria-hidden="true">
  <div class="session-progress-fill" style="width:{fillPct}%;"></div>
</div>

<div class="modal-header" style="padding:10px 16px;">
  <span class="session-step-badge">{badgeText}</span>
  <div style="display:flex;align-items:center;gap:8px;">
    <span style="font-size:13px;letter-spacing:0.5px;">{glyph.flags}</span>
    <span class="session-prompt-char">{glyph.char}</span>
  </div>
  <button type="button" class="menu-trigger" onclick={onClose} aria-label={t(dict, 'close')}>
    <Icon name="x" size={20} />
  </button>
</div>

<div class="modal-body session-draw-body">
  <div
    bind:this={canvasEl}
    class="canvas-frame session-draw-canvas"
    id="session-draw-canvas"
    role="application"
    aria-label={glyph.char}
    onpointerenter={(e) => guard.recordPenActivity(e.pointerType, getEventTimestamp(e))}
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
      class="canvas-ink-svg"
    />
  </div>

  <div class="session-draw-controls">
    <div class="session-draw-tools">
      <button type="button" class="btn-ghost" id="session-undo-btn" style="flex:1;padding:8px 12px;" disabled={strokes.length === 0} onclick={handleUndo}>
        <Icon name="undo-2" size={14} /><span>{t(dict, 'undo')}</span>
      </button>
      <button type="button" class="btn-ghost" id="session-clear-btn" style="flex:1;padding:8px 12px;" disabled={strokes.length === 0} onclick={handleClear}>
        <Icon name="trash-2" size={14} /><span>{t(dict, 'clear')}</span>
      </button>
      <button
        type="button"
        class="btn-ghost trace-guide-toggle {showTraceGuide ? 'active' : ''}"
        id="session-guide-btn"
        aria-pressed={showTraceGuide}
        aria-label="Trace guide"
        title="Trace guide"
        onclick={() => (showTraceGuide = !showTraceGuide)}
      >
        <Icon name={showTraceGuide ? 'eye' : 'eye-off'} size={15} />
      </button>
    </div>

    <div class="session-draw-nav">
      {#if stepIdx > 0}
        <button type="button" class="btn-ghost" id="session-back-btn" style="padding:12px 16px;border-radius:999px;font-size:15px;" onclick={onBack}>
          <Icon name="arrow-left" size={16} /><span>{t(dict, 'back')}</span>
        </button>
      {/if}
      <button type="button" class="btn-start-drawing" id="session-next-btn" style="flex:1;width:auto;padding:13px 22px;font-size:16px;" disabled={strokes.length === 0} onclick={onNext}>
        <span>{finalStep ? t(dict, 'seeMyResults') : t(dict, 'next')}</span>
        <Icon name="arrow-right" size={17} />
      </button>
    </div>
  </div>
</div>
