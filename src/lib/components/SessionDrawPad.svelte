<script lang="ts">
  import { untrack } from 'svelte';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { StrokeCaptureSession, type CaptureStateSnapshot } from '$lib/utils/strokeCapture';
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
  let activeStroke = $state<Stroke | null>(null);
  let reportedPointer = false;
  let syncedStepKey = '';
  const capture = new StrokeCaptureSession();
  const previewStrokes = $derived(activeStroke ? [...strokes, activeStroke] : strokes);
  const badgeText = $derived(stepBadgeText ?? `${stepIdx + 1} / ${totalSteps}`);
  const fillPct = $derived(progressPct ?? ((stepIdx + 1) / Math.max(1, totalSteps)) * 100);
  const finalStep = $derived(isLastStep ?? stepIdx + 1 >= totalSteps);

  $effect(() => {
    const key = `${stepIdx}:${glyph.id}`;
    if (key === syncedStepKey) return;
    syncedStepKey = key;
    activeStroke = null;
    capture.reset(untrack(() => captureState ?? null));
  });

  function handlePointerDown(e: PointerEvent): void {
    if (capture.isDrawing || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    window.getSelection?.()?.removeAllRanges?.();
    try { (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
    if (!reportedPointer) {
      reportedPointer = true;
      trackEvent('drawing_input', { dim: 'session', ptr: e.pointerType || 'unknown', lang });
    }
    const pts = capture.beginStroke(e, canvasEl!.getBoundingClientRect(), window.devicePixelRatio);
    if (pts) activeStroke = [...pts];
  }

  function handlePointerMove(e: PointerEvent): void {
    if (!capture.isDrawing) return;
    e.preventDefault();
    if (capture.moveStroke(e, canvasEl!.getBoundingClientRect()) && capture.activeStroke) {
      activeStroke = [...capture.activeStroke];
    }
  }

  function handlePointerUp(e: PointerEvent): void {
    if (!capture.isDrawing) return;
    const finished = capture.endStroke(e);
    if (!finished) return;
    e.preventDefault();
    activeStroke = null;
    onStrokesChange([...strokes, finished.stroke], finished.snapshot);
  }

  function handleUndo(): void {
    if (strokes.length === 0) return;
    const snap = capture.undo();
    onStrokesChange(strokes.slice(0, -1), snap);
  }

  function handleClear(): void {
    if (strokes.length === 0 && !activeStroke) return;
    activeStroke = null;
    const snap = capture.clear();
    onStrokesChange([], snap);
  }
</script>

<div class="session-progress-bar" aria-hidden="true">
  <div class="session-progress-fill" style="width:{fillPct}%;"></div>
</div>

<div class="modal-header" style="padding:12px 16px;">
  <span class="session-step-badge">{badgeText}</span>
  <div style="display:flex;align-items:center;gap:8px;">
    <span style="font-size:13px;letter-spacing:0.5px;">{glyph.flags}</span>
    <span style="font-family:var(--font-cjk);font-size:26px;font-weight:600;line-height:1;">{glyph.char}</span>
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
    onpointerdown={handlePointerDown}
    onpointermove={handlePointerMove}
    onpointerup={handlePointerUp}
    onpointercancel={handlePointerUp}
    onlostpointercapture={handlePointerUp}
    oncontextmenu={(e) => e.preventDefault()}
  >
    <GlyphSvg
      strokes={previewStrokes}
      expectedStrokeCount={glyph.expectedStrokeCount ?? null}
      strokeWidth={STROKE_WIDTH.STANDARD}
      colorByOrder
      darkMode={appState.isDark}
      showGrid="tian"
      ghostChar={glyph.char}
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
