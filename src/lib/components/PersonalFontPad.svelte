<script lang="ts">
  import { untrack } from 'svelte';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { t } from '$lib/i18n';
  import { paintDrawingPad } from '$lib/utils/padPainter';
  import { StrokeCaptureSession, type CaptureRect, type CaptureStateSnapshot } from '$lib/utils/strokeCapture';
  import {
    StylusPointerGuard,
    attachDrawingSurfaceGuards,
    getEventTimestamp,
    tryReleasePointerCapture,
    trySetPointerCapture,
    type StylusPointerType,
  } from '$lib/utils/stylusGuard';
  import { getAppState } from '$lib/state/appState.svelte';
  import Icon from './Icon.svelte';
  import type { Point, Stroke } from '$lib/types';

  interface Props {
    /** Prompt character (accessible label only — the square stays a clean freeform canvas). */
    char: string;
    /** Changing this key switches the pad to another character and restores its autosaved drawing. */
    stepKey: string | number;
    /** Autosaved strokes for this character (restored when the writer revisits it). */
    initialStrokes?: Stroke[];
    /** Autosaved capture timing for this character, so revisions keep accurate stroke metadata. */
    initialCapture?: CaptureStateSnapshot | null;
    /** Autosave hook: fires after every finished stroke, undo, and clear with the full current drawing. */
    onChange: (strokes: Stroke[], capture: CaptureStateSnapshot) => void;
  }

  let { char, stepKey, initialStrokes = [], initialCapture = null, onChange }: Props = $props();

  const appState = getAppState();

  const cloneStrokes = (src: ReadonlyArray<Stroke>): Stroke[] => src.map((s) => s.map((pt) => [pt[0], pt[1]] as Point));

  let strokes = $state.raw<Stroke[]>(untrack(() => cloneStrokes(initialStrokes)));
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
  untrack(() => capture.reset(initialCapture));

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
    emitChange();
  }

  function emitChange(): void {
    onChange(cloneStrokes(strokes), capture.getSnapshot());
  }

  function discardActiveStroke(): void {
    cancelPendingFrame();
    isPenInput = prevIsPenInput;
    capture.discardActiveStroke();
    activeRect = null;
    redraw();
  }

  /** Switch characters: drop any in-flight stroke and restore the target character's autosaved drawing. */
  function restorePad(saved: ReadonlyArray<Stroke>, savedCapture: CaptureStateSnapshot | null): void {
    cancelPendingFrame();
    guard.resetActive();
    activeRect = null;
    capture.reset(savedCapture);
    strokes = cloneStrokes(saved);
  }

  $effect(() => {
    const key = stepKey;
    if (prevStepKey !== null && key !== prevStepKey) untrack(() => restorePad(initialStrokes, initialCapture));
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
      if (strokes.length === 0) return;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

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
    isPenInput = decision.pointerType === 'pen';
    trySetPointerCapture(canvasEl, decision.pointerId);
    const rect = resolveLiveRect()!;
    activeRect = rect;
    capture.beginStroke(e, rect, window.devicePixelRatio);
    redraw();
  }

  function onPointerDown(e: PointerEvent): void {
    if (!canvasEl) return;
    const decision = guard.onPointerDown(e);
    if (decision.action === 'ignore') {
      if (decision.reason === 'palm_suppressed') e.preventDefault();
      return;
    }
    startStrokeFromDecision(e, decision);
  }

  function onPointerMove(e: PointerEvent): void {
    if (!canvasEl) return;
    const decision = guard.onPointerMoveDecision(e);
    if (decision.action === 'ignore') return;
    if (decision.action === 'recover_start') {
      startStrokeFromDecision(e, decision);
      return;
    }
    if (!capture.isDrawing) return;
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
    if (strokes.length === 0) return;
    capture.undo();
    strokes = strokes.slice(0, -1);
    emitChange();
  }

  function handleClear(): void {
    if (strokes.length === 0) return;
    cancelPendingFrame();
    guard.resetActive();
    activeRect = null;
    capture.clear();
    strokes = [];
    redraw();
    emitChange();
  }
</script>

<div
  bind:this={padEl}
  class="canvas-frame session-draw-canvas pf-pad-frame"
  role="presentation"
  onpointerenter={(e) => guard.recordPenActivity(e, getEventTimestamp(e))}
  onpointerdown={(e) => { if (e.target === padEl) onPointerDown(e); }}
  onpointermove={(e) => { if (e.target === padEl) onPointerMove(e); }}
>
  <canvas
    bind:this={canvasEl}
    class="pf-pad-canvas"
    id="my-font-pad-canvas"
    aria-label={char}
    onpointerenter={(e) => guard.recordPenActivity(e, getEventTimestamp(e))}
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={(e) => handlePointerEnd(e, 'up')}
    onpointercancel={(e) => handlePointerEnd(e, 'cancel')}
    onlostpointercapture={(e) => handlePointerEnd(e, 'lostcapture')}
    oncontextmenu={(e) => e.preventDefault()}
  ></canvas>
</div>

<div class="session-draw-controls">
  <div class="session-draw-nav pf-pad-toolbar">
    <button type="button" class="btn-ghost pf-tool-btn" id="my-font-undo-btn" disabled={strokes.length === 0} onclick={handleUndo}>
      <Icon name="undo-2" size={14} /><span>{t(appState.dict, 'undo')}</span>
    </button>
    <button type="button" class="btn-ghost pf-tool-btn" id="my-font-clear-btn" disabled={strokes.length === 0} onclick={handleClear}>
      <Icon name="trash-2" size={14} /><span>{t(appState.dict, 'clear')}</span>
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
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    -webkit-tap-highlight-color: transparent;
    cursor: crosshair;
  }

  .pf-pad-toolbar {
    justify-content: center;
  }

  .pf-tool-btn {
    flex: 0 0 auto;
    padding: 8px 14px;
    cursor: pointer;
  }

  .pf-tool-btn:disabled {
    cursor: default;
  }
</style>
