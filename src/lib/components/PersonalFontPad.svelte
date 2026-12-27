<script lang="ts">
  import { untrack } from 'svelte';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { validateStrokes } from '$lib/domain/strokeGeometry';
  import type { ClientDrawingMetaPayload } from '$lib/domain/drawingMetaCodec';
  import { ensureExtFontLoaded, extFontSliceSlug } from '$lib/domain/tofuGuard';
  import { t } from '$lib/i18n';
  import { paintDrawingPad } from '$lib/utils/padPainter';
  import { invalidateGhostOpticalCache } from '$lib/utils/ghostOpticalFit';
  import { buildClientDrawingMeta, StrokeCaptureSession, type CaptureRect } from '$lib/utils/strokeCapture';
  import {
    StylusPointerGuard,
    attachDrawingSurfaceGuards,
    getEventTimestamp,
    tryReleasePointerCapture,
    trySetPointerCapture,
  } from '$lib/utils/stylusGuard';
  import { getAppState } from '$lib/state/appState.svelte';
  import Icon from './Icon.svelte';
  import type { Point, Stroke } from '$lib/types';

  interface Props {
    char: string;
    existingStrokes?: Stroke[];
    saving?: boolean;
    disabled?: boolean;
    primarySave?: boolean;
    onSave: (strokes: Stroke[], meta?: ClientDrawingMetaPayload) => void | Promise<void>;
  }

  let {
    char,
    existingStrokes = undefined,
    saving = false,
    disabled = false,
    primarySave = false,
    onSave,
  }: Props = $props();

  const appState = getAppState();

  function cloneStrokes(src?: Stroke[]): Stroke[] {
    if (!Array.isArray(src) || src.length === 0) return [];
    return src.map((s) => s.map((pt) => [pt[0], pt[1]] as Point));
  }

  let strokes = $state.raw<Stroke[]>(cloneStrokes(untrack(() => existingStrokes)));
  let error = $state('');
  let showTraceGuide = $state(false);
  let isPenInput = $state(false);
  let prevIsPenInput = false;
  let padEl = $state<HTMLDivElement | null>(null);
  let canvasEl = $state<HTMLCanvasElement | null>(null);

  let cssSize = 320;
  let activeRect: CaptureRect | null = null;
  let pendingRaf = 0;
  let prevChar = untrack(() => char);
  let userCleared = false;

  const capture = new StrokeCaptureSession();
  const guard = new StylusPointerGuard();

  const isBusy = $derived(saving || disabled);
  const liveStrokeBase = $derived(isPenInput ? STROKE_WIDTH.STYLUS_LIVE : STROKE_WIDTH.STANDARD);

  const redraw = () =>
    paintDrawingPad(
      canvasEl,
      cssSize,
      char,
      strokes,
      capture.activeStroke,
      0,
      appState.isDark,
      showTraceGuide,
      liveStrokeBase,
      true
    );

  function cancelPendingFrame(): void {
    if (pendingRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(pendingRaf);
    pendingRaf = 0;
  }

  function scheduleRedraw(): void {
    if (typeof requestAnimationFrame !== 'function') {
      redraw();
      return;
    }
    if (pendingRaf) return;
    pendingRaf = requestAnimationFrame(() => {
      pendingRaf = 0;
      redraw();
    });
  }

  function resolveLiveRect(): CaptureRect | null {
    if (!canvasEl) return null;
    const r = canvasEl.getBoundingClientRect();
    const liveSide = Math.round(Math.min(r.width, r.height || r.width));
    if (liveSide > 0 && Math.abs(liveSide - cssSize) > 1) cssSize = liveSide;
    return r.width > 0 ? r : { left: r.left, top: r.top, width: cssSize, height: cssSize };
  }

  function commitCapturedStroke(
    e?: PointerEvent | null,
    opts?: { appendFinalPoint?: boolean; force?: boolean }
  ): void {
    cancelPendingFrame();
    const rect = activeRect ?? resolveLiveRect();
    const finished = capture.endStroke(e, {
      rect,
      appendFinalPoint: opts?.appendFinalPoint,
      force: opts?.force,
    });
    activeRect = null;
    if (!finished) {
      redraw();
      return;
    }
    strokes = [...strokes, finished.stroke];
  }

  function discardActiveStroke(): void {
    cancelPendingFrame();
    isPenInput = prevIsPenInput;
    capture.discardActiveStroke();
    activeRect = null;
    redraw();
  }

  $effect(() => {
    const nextChar = char;
    const nextExisting = existingStrokes;
    if (nextChar !== prevChar) {
      prevChar = nextChar;
      userCleared = false;
      showTraceGuide = false;
      error = '';
      cancelPendingFrame();
      guard.resetActive();
      activeRect = null;
      capture.reset(null);
      strokes = cloneStrokes(nextExisting);
      return;
    }
    if (!userCleared && strokes.length === 0 && !capture.isDrawing && nextExisting && nextExisting.length > 0) {
      strokes = cloneStrokes(nextExisting);
    }
  });

  $effect(() => {
    void strokes;
    void char;
    void appState.isDark;
    void showTraceGuide;
    void liveStrokeBase;
    redraw();
  });

  $effect(() => {
    const ch = char;
    if (!ch || !extFontSliceSlug(ch.codePointAt(0) ?? 0)) return;
    let cancelled = false;
    void ensureExtFontLoaded(ch).then((ok) => {
      if (ok && !cancelled) {
        invalidateGhostOpticalCache(ch);
        redraw();
      }
    });
    return () => {
      cancelled = true;
    };
  });

  $effect(() => {
    if (!padEl) return;
    const detachPad = attachDrawingSurfaceGuards(padEl);
    const detachCanvas = attachDrawingSurfaceGuards(canvasEl);
    const sync = () => {
      activeRect = null;
      if (!padEl) return;
      const side = Math.round(Math.min(padEl.clientWidth, padEl.clientHeight || padEl.clientWidth));
      if (side > 0) {
        cssSize = side;
        redraw();
      }
    };
    sync();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null;
    ro?.observe(padEl);
    const onWinUp = (e: PointerEvent) => handlePointerEnd(e, 'up');
    const onWinCancel = (e: PointerEvent) => handlePointerEnd(e, 'cancel');
    const onWinBlur = () => handleWindowBlur();
    window.addEventListener('pointerup', onWinUp);
    window.addEventListener('pointercancel', onWinCancel);
    window.addEventListener('blur', onWinBlur);
    window.addEventListener('orientationchange', sync);
    return () => {
      cancelPendingFrame();
      detachPad();
      detachCanvas();
      ro?.disconnect();
      window.removeEventListener('pointerup', onWinUp);
      window.removeEventListener('pointercancel', onWinCancel);
      window.removeEventListener('blur', onWinBlur);
      window.removeEventListener('orientationchange', sync);
    };
  });

  $effect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && strokes.length > 0 && !isBusy) {
        e.preventDefault();
        handleUndo();
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && strokes.length > 0 && !isBusy) {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  function onPointerDown(e: PointerEvent): void {
    if (isBusy || !canvasEl) return;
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
    const rect = resolveLiveRect()!;
    activeRect = rect;
    capture.beginStroke(e, rect, window.devicePixelRatio);
    if (error) error = '';
    redraw();
  }

  function onPointerMove(e: PointerEvent): void {
    if (!guard.onPointerMove(e) || !capture.isDrawing || !canvasEl) return;
    e.preventDefault();
    const rect = activeRect ?? (activeRect = resolveLiveRect());
    if (rect && capture.moveStroke(e, rect)) scheduleRedraw();
  }

  function handlePointerEnd(e: PointerEvent, kind: 'up' | 'cancel' | 'lostcapture'): void {
    const decision = guard.onPointerEnd(e, kind);
    if (decision.action === 'ignore') return;
    if (kind === 'up' || kind === 'cancel') e.preventDefault();
    if (decision.action === 'discard') {
      discardActiveStroke();
      return;
    }
    commitCapturedStroke(e, { appendFinalPoint: decision.appendFinalPoint });
  }

  function handleWindowBlur(): void {
    const decision = guard.onPointerEnd(null, 'blur');
    if (decision.action === 'ignore') return;
    if (decision.action === 'discard') {
      discardActiveStroke();
      return;
    }
    commitCapturedStroke(null, { force: true, appendFinalPoint: false });
  }

  function handleUndo(): void {
    if (isBusy || strokes.length === 0) return;
    error = '';
    capture.undo();
    strokes = strokes.slice(0, -1);
    if (strokes.length === 0) userCleared = true;
  }

  function handleClear(): void {
    if (isBusy) return;
    cancelPendingFrame();
    guard.resetActive();
    activeRect = null;
    capture.clear();
    strokes = [];
    userCleared = true;
    error = '';
    redraw();
  }

  async function handleSave(): Promise<void> {
    if (isBusy || strokes.length === 0) return;
    const check = validateStrokes(strokes);
    if (!check.ok) {
      error = check.reason || 'Drawing could not be saved.';
      return;
    }
    error = '';
    const snapshot = cloneStrokes(strokes);
    const meta = buildClientDrawingMeta(capture.getSnapshot(), {
      surface: 'quick_draw',
      uiLang: appState.lang,
      strokes: snapshot,
    });
    await onSave(snapshot, meta);
  }
</script>

<div class="pf-pad">
  <div class="pf-pad-head">
    <span class="pf-pad-target" lang="und">{char}</span>
    {#if strokes.length > 0}
      <span class="pf-pad-strokes" aria-live="polite">{t(appState.dict, 'strokesUnit', { n: strokes.length })}</span>
    {/if}
  </div>

  <div bind:this={padEl} class="canvas-frame pf-pad-frame">
    <canvas
      bind:this={canvasEl}
      class="pf-pad-canvas"
      aria-label={char}
      onpointerenter={(e) => guard.recordPenActivity(e.pointerType, getEventTimestamp(e))}
      onpointerdown={onPointerDown}
      onpointermove={onPointerMove}
      onpointerup={(e) => handlePointerEnd(e, 'up')}
      onpointercancel={(e) => handlePointerEnd(e, 'cancel')}
      onlostpointercapture={(e) => handlePointerEnd(e, 'lostcapture')}
      oncontextmenu={(e) => e.preventDefault()}
    ></canvas>
  </div>

  {#if error}
    <div class="inline-alert error pf-pad-error" role="alert">{error}</div>
  {/if}

  <div class="pf-pad-toolbar">
    <div class="pf-pad-tools-left">
      <button
        type="button"
        class="btn-ghost pf-tool-btn"
        disabled={strokes.length === 0 || isBusy}
        onclick={handleUndo}
        title={t(appState.dict, 'undo')}
      >
        <Icon name="undo-2" size={14} />
        <span>{t(appState.dict, 'undo')}</span>
      </button>
      <button
        type="button"
        class="btn-ghost pf-tool-btn"
        disabled={strokes.length === 0 || isBusy}
        onclick={handleClear}
        title={t(appState.dict, 'clear')}
      >
        <Icon name="trash-2" size={14} />
        <span>{t(appState.dict, 'clear')}</span>
      </button>
      <button
        type="button"
        class="btn-ghost pf-tool-icon {showTraceGuide ? 'active' : ''}"
        aria-pressed={showTraceGuide}
        aria-label="Trace guide"
        title="Trace guide"
        disabled={isBusy}
        onclick={() => (showTraceGuide = !showTraceGuide)}
      >
        <Icon name={showTraceGuide ? 'eye' : 'eye-off'} size={15} />
      </button>
    </div>

    <button
      type="button"
      class="{primarySave ? 'cta-pill' : 'pf-save-btn'} pf-save-action"
      disabled={strokes.length === 0 || isBusy}
      onclick={handleSave}
    >
      <Icon name={saving ? 'loader-2' : 'check'} size={15} class={saving ? 'pf-spin' : ''} />
      <span>{saving ? t(appState.dict, 'saving') : t(appState.dict, 'myFontSaveSample')}</span>
    </button>
  </div>
</div>

<style>
  .pf-pad {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .pf-pad-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    min-height: 40px;
  }

  .pf-pad-target {
    font-family: var(--font-cjk);
    font-size: 36px;
    font-weight: 500;
    line-height: 1.05;
    color: var(--ink);
  }

  .pf-pad-strokes {
    font-size: 12px;
    font-weight: 500;
    color: var(--ink-muted);
    font-variant-numeric: tabular-nums;
  }

  .pf-pad-frame {
    width: 100%;
    max-width: 360px;
    margin: 0 auto;
    border-radius: var(--radius-md);
  }

  .pf-pad-canvas {
    display: block;
    width: 100%;
    height: 100%;
    touch-action: none;
  }

  .pf-pad-error {
    margin: 0;
    font-size: 12.5px;
  }

  .pf-pad-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }

  .pf-pad-tools-left {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .pf-tool-btn,
  .pf-tool-icon {
    min-height: 36px;
    cursor: pointer;
  }

  .pf-tool-btn:disabled,
  .pf-tool-icon:disabled {
    cursor: default;
  }

  .pf-tool-icon {
    padding: 0 10px;
  }

  .pf-save-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 14px;
    border-radius: 999px;
    border: 1.5px solid var(--btn-outline-border);
    background: var(--surface);
    color: var(--ink);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.14s ease, border-color 0.14s ease, transform 0.12s ease;
  }

  .pf-save-btn:hover:not(:disabled) {
    background: var(--surface-hover);
    transform: translateY(-1px);
  }

  .pf-save-btn:active:not(:disabled) {
    transform: translateY(0);
  }

  .pf-save-action {
    min-height: 36px;
    padding: 0 15px;
    font-size: 13px;
  }

  .pf-save-action:disabled {
    opacity: 0.45;
    cursor: default;
    transform: none;
    box-shadow: none;
  }

  :global(.pf-spin) {
    animation: pf-pad-spin 0.9s linear infinite;
  }

  @keyframes pf-pad-spin {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
  }
</style>
