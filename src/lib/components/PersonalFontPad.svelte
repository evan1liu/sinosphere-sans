<script lang="ts">
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { validateStrokes } from '$lib/domain/strokeGeometry';
  import type { ClientDrawingMetaPayload } from '$lib/domain/drawingMetaCodec';
  import { t } from '$lib/i18n';
  import { paintDrawingPad } from '$lib/utils/padPainter';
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
    /** Prompt character (accessible label only — the square stays a clean freeform canvas). */
    char: string;
    /** Changing this key clears the pad for the next step. */
    stepKey: string | number;
    primaryLabel: string;
    primaryIcon?: 'arrow-right' | 'check';
    disabled?: boolean;
    onSubmit: (strokes: Stroke[], meta?: ClientDrawingMetaPayload) => void;
  }

  let { char, stepKey, primaryLabel, primaryIcon = 'arrow-right', disabled = false, onSubmit }: Props = $props();

  const appState = getAppState();

  let strokes = $state.raw<Stroke[]>([]);
  let error = $state('');
  let isPenInput = $state(false);
  let prevIsPenInput = false;
  let padEl = $state<HTMLDivElement | null>(null);
  let canvasEl = $state<HTMLCanvasElement | null>(null);

  let cssSize = 320;
  let activeRect: CaptureRect | null = null;
  let pendingRaf = 0;
  let prevStepKey: string | number | null = null;

  const capture = new StrokeCaptureSession();
  const guard = new StylusPointerGuard();

  // Apple Pencil / stylus keeps the balanced thinner live width shared with every other pad.
  const liveStrokeBase = $derived(isPenInput ? STROKE_WIDTH.STYLUS_LIVE : STROKE_WIDTH.STANDARD);

  // Clean square: subtle 回宮格 size guide only (no ghost character, no trace toggle).
  const redraw = () =>
    paintDrawingPad(canvasEl, cssSize, '', strokes, capture.activeStroke, 0, appState.isDark, false, liveStrokeBase, true);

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

  function commitCapturedStroke(e?: PointerEvent | null, opts?: { appendFinalPoint?: boolean; force?: boolean }): void {
    cancelPendingFrame();
    const rect = activeRect ?? resolveLiveRect();
    const finished = capture.endStroke(e, { rect, appendFinalPoint: opts?.appendFinalPoint, force: opts?.force });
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

  function resetPad(): void {
    cancelPendingFrame();
    guard.resetActive();
    activeRect = null;
    capture.reset(null);
    strokes = [];
    error = '';
  }

  $effect(() => {
    const key = stepKey;
    if (prevStepKey !== null && key !== prevStepKey) resetPad();
    prevStepKey = key;
  });

  $effect(() => {
    void strokes;
    void appState.isDark;
    void liveStrokeBase;
    redraw();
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
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (disabled || strokes.length === 0) return;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        handleSubmit();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  function onPointerDown(e: PointerEvent): void {
    if (disabled || !canvasEl) return;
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
    if (disabled || strokes.length === 0) return;
    error = '';
    capture.undo();
    strokes = strokes.slice(0, -1);
  }

  function handleClear(): void {
    if (disabled) return;
    cancelPendingFrame();
    guard.resetActive();
    activeRect = null;
    capture.clear();
    strokes = [];
    error = '';
    redraw();
  }

  function handleSubmit(): void {
    if (disabled || strokes.length === 0) return;
    const check = validateStrokes(strokes);
    if (!check.ok) {
      error = check.reason || 'Drawing could not be saved.';
      return;
    }
    error = '';
    const snapshot = strokes.map((s) => s.map((pt) => [pt[0], pt[1]] as Point));
    const meta = buildClientDrawingMeta(capture.getSnapshot(), {
      surface: 'quick_draw',
      uiLang: appState.lang,
      strokes: snapshot,
    });
    onSubmit(snapshot, meta);
  }
</script>

<div bind:this={padEl} class="canvas-frame session-draw-canvas pf-pad-frame">
  <canvas
    bind:this={canvasEl}
    class="pf-pad-canvas"
    id="my-font-pad-canvas"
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

<div class="session-draw-controls">
  <div class="session-draw-nav pf-pad-toolbar">
    <button
      type="button"
      class="btn-ghost pf-tool-btn"
      id="my-font-undo-btn"
      disabled={strokes.length === 0 || disabled}
      onclick={handleUndo}
    >
      <Icon name="undo-2" size={14} /><span>{t(appState.dict, 'undo')}</span>
    </button>
    <button
      type="button"
      class="btn-ghost pf-tool-btn"
      id="my-font-clear-btn"
      disabled={strokes.length === 0 || disabled}
      onclick={handleClear}
    >
      <Icon name="trash-2" size={14} /><span>{t(appState.dict, 'clear')}</span>
    </button>
    <button
      type="button"
      class="btn-start-drawing pf-next-btn"
      id="my-font-next-btn"
      disabled={strokes.length === 0 || disabled}
      onclick={handleSubmit}
    >
      <span>{primaryLabel}</span>
      <Icon name={primaryIcon} size={16} />
    </button>
  </div>
</div>

<style>
  .pf-pad-frame {
    width: 100%;
    margin: 0 auto;
  }

  .pf-pad-canvas {
    display: block;
    width: 100%;
    height: 100%;
    touch-action: none;
    cursor: crosshair;
  }

  .pf-pad-error {
    width: min(360px, 100%);
    margin: 0;
    font-size: 12.5px;
  }

  .pf-pad-toolbar {
    align-items: stretch;
  }

  .pf-tool-btn {
    flex: 0 0 auto;
    padding: 8px 12px;
    cursor: pointer;
  }

  .pf-next-btn {
    flex: 1;
    width: auto;
    padding: 11px 18px;
    font-size: 15px;
  }

  .pf-tool-btn:disabled {
    cursor: default;
  }
</style>
