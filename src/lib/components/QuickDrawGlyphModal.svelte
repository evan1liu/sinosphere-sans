<script lang="ts">
  import { untrack } from 'svelte';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { validateStrokes } from '$lib/domain/strokeGeometry';
  import type { DrawingSurface } from '$lib/domain/drawingMetaCodec';
  import { defaultShowTraceGuide, isHistoricalGlyph, isIntricateHistoricalGlyph } from '$lib/domain/catalogRanges';
  import { ensureExtFontLoaded, extFontSliceSlug } from '$lib/domain/tofuGuard';
  import { ORIGIN_CHOICES, ORIGIN_BY_ID } from '$lib/constants';
  import { t, type Dict } from '$lib/i18n';
  import { paintDrawingPad } from '$lib/utils/padPainter';
  import { invalidateGhostOpticalCache } from '$lib/utils/ghostOpticalFit';
  import { buildClientDrawingMeta, StrokeCaptureSession, type CaptureRect } from '$lib/utils/strokeCapture';
  import {
    StylusPointerGuard, attachDrawingSurfaceGuards, getEventTimestamp,
    tryReleasePointerCapture, trySetPointerCapture, type StylusPointerType,
  } from '$lib/utils/stylusGuard';
  import { trackEvent } from '$lib/utils/telemetry';
  import { getAppState } from '$lib/state/appState.svelte';
  import Icon from './Icon.svelte';
  import type { GlyphMeta, LangCode, RegionId, Stroke, SubmitDrawingParams, SubmitDrawingResult } from '$lib/types';
  import '$lib/styles/quickDraw.css';

  interface Props {
    lang: LangCode;
    dict: Dict;
    glyphMeta: GlyphMeta;
    expectedStrokeCount?: number | null;
    initialRegion?: RegionId | null;
    submitLabelKey?: string;
    surface?: DrawingSurface;
    onSelectRegion?: (rid: RegionId) => void;
    onSubmitDrawing: (params: SubmitDrawingParams) => Promise<SubmitDrawingResult>;
    onClose: (result?: SubmitDrawingResult) => void;
  }

  let {
    lang, dict, glyphMeta, expectedStrokeCount = null, initialRegion = null, submitLabelKey = 'addToLetterAndTypeface',
    surface = 'quick_draw', onSelectRegion, onSubmitDrawing, onClose,
  }: Props = $props();

  const REGION_KEY = 'sinosphere_region';
  const LANG_REGION: Record<string, RegionId> = { 'zh-CN': 'cn', 'zh-HK': 'hk', ja: 'jp', ko: 'kr', 'zh-TW': 'tw' };

  function resolveInitialRegion(): RegionId {
    const initReg = untrack(() => initialRegion);
    const initLang = untrack(() => lang);
    if (initReg && ORIGIN_BY_ID[initReg]) return initReg;
    try {
      const saved = typeof window !== 'undefined' ? window.localStorage.getItem(REGION_KEY) : null;
      if (saved && ORIGIN_BY_ID[saved]) return saved as RegionId;
    } catch { /* ignore */ }
    return LANG_REGION[initLang] || 'other';
  }
  const saveRegion = (id: RegionId) => { try { window.localStorage.setItem(REGION_KEY, id); } catch { /* ignore */ } };

  let region = $state<RegionId>(resolveInitialRegion());
  let strokes = $state.raw<Stroke[]>([]);
  let error = $state('');
  let submitting = $state(false);
  let showTraceGuide = $state(defaultShowTraceGuide(untrack(() => glyphMeta)));
  let refZoomOpen = $state(false);
  let isPenInput = $state(false);
  let prevIsPenInput = false;
  let padEl = $state<HTMLDivElement | null>(null);
  let canvasEl = $state<HTMLCanvasElement | null>(null);

  const appState = getAppState();
  let cssSize = 340, insideSheet = false, reportedPtr = false, syncedGlyphId = '';
  let activeRect: CaptureRect | null = null;
  let pendingRaf = 0;
  const capture = new StrokeCaptureSession();
  const guard = new StylusPointerGuard();
  const isHistorical = $derived(isHistoricalGlyph(glyphMeta));
  const isIntricateHistorical = $derived(isIntricateHistoricalGlyph(glyphMeta));
  const liveStrokeBase = $derived(isPenInput ? STROKE_WIDTH.STYLUS_LIVE : STROKE_WIDTH.STANDARD);
  const redraw = () =>
    paintDrawingPad(
      canvasEl,
      cssSize,
      glyphMeta.char,
      strokes,
      capture.activeStroke,
      expectedStrokeCount ?? 0,
      appState.isDark,
      showTraceGuide,
      liveStrokeBase,
      true,
      isIntricateHistorical
    );

  function cancelPendingFrame(): void {
    if (pendingRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(pendingRaf);
    pendingRaf = 0;
  }

  function scheduleRedraw(): void {
    if (typeof requestAnimationFrame !== 'function') { redraw(); return; }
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
    if (!finished) { redraw(); return; }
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
    const id = glyphMeta.id;
    if (id === syncedGlyphId) return;
    syncedGlyphId = id;
    showTraceGuide = defaultShowTraceGuide(untrack(() => glyphMeta));
    refZoomOpen = false;
    cancelPendingFrame();
    guard.resetActive();
    activeRect = null;
    capture.reset(null);
  });
  $effect(() => { void strokes; void glyphMeta.char; void expectedStrokeCount; void appState.isDark; void showTraceGuide; void liveStrokeBase; void isIntricateHistorical; redraw(); });

  $effect(() => {
    const ch = glyphMeta.char;
    if (extFontSliceSlug(ch.codePointAt(0) ?? 0)) {
      let cancelled = false;
      void ensureExtFontLoaded(ch).then((ok) => {
        if (ok && !cancelled) {
          invalidateGhostOpticalCache(ch);
          redraw();
        }
      });
      return () => { cancelled = true; };
    }
  });

  $effect(() => {
    if (!padEl) return;
    const detachPad = attachDrawingSurfaceGuards(padEl);
    const detachCanvas = attachDrawingSurfaceGuards(canvasEl);
    const sync = () => {
      activeRect = null;
      if (!padEl) return;
      const side = Math.round(Math.min(padEl.clientWidth, padEl.clientHeight || padEl.clientWidth));
      if (side > 0) { cssSize = side; redraw(); }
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
      if (e.key === 'Escape') {
        if (refZoomOpen) { e.preventDefault(); refZoomOpen = false; return; }
        if (!submitting) { e.preventDefault(); onClose(); }
      } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && strokes.length && !submitting) {
        e.preventDefault(); handleUndo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  function onPointerDown(e: PointerEvent): void {
    if (submitting || !canvasEl) return;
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
    if (submitting || !canvasEl) return;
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
    if (!reportedPtr) {
      reportedPtr = true;
      trackEvent('drawing_input', { dim: surface === 'letter' ? 'letter' : 'quick_draw', ptr: decision.pointerType, lang });
    }
    const rect = resolveLiveRect()!;
    activeRect = rect;
    capture.beginStroke(e, rect, window.devicePixelRatio);
    if (error) error = '';
    redraw();
  }

  function onPointerMove(e: PointerEvent): void {
    if (submitting || !canvasEl) return;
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
    if (decision.action === 'discard') { discardActiveStroke(); return; }
    commitCapturedStroke(e, { appendFinalPoint: decision.appendFinalPoint });
  }

  function handleWindowBlur(): void {
    const decision = guard.onPointerEnd(null, 'blur');
    if (decision.action === 'ignore') return;
    if (decision.action === 'discard') { discardActiveStroke(); return; }
    commitCapturedStroke(null, { force: true, appendFinalPoint: false });
  }

  const handleUndo = () => { if (!submitting && strokes.length) { error = ''; capture.undo(); strokes = strokes.slice(0, -1); } };
  const handleClear = () => {
    if (!submitting) {
      cancelPendingFrame();
      guard.resetActive();
      activeRect = null;
      capture.clear();
      strokes = [];
      error = '';
      redraw();
    }
  };

  async function handleSubmit(): Promise<void> {
    if (submitting || strokes.length === 0) return;
    const check = validateStrokes(strokes);
    if (!check.ok) { error = check.reason || 'Drawing could not be saved.'; return; }
    error = ''; submitting = true; saveRegion(region);
    try {
      const meta = buildClientDrawingMeta(capture.getSnapshot(), { surface, uiLang: lang, strokes });
      const result = await onSubmitDrawing({ glyphId: glyphMeta.id, strokes, region, meta });
      if (!result.ok) { error = result.error || result.reason || 'Drawing could not be saved.'; submitting = false; return; }
      onClose(result);
    } catch {
      error = 'Drawing could not be saved.'; submitting = false;
    }
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="modal-backdrop quick-draw-backdrop"
  onpointerdown={(e) => { if (e.target === e.currentTarget) insideSheet = false; }}
  onclick={(e) => {
    e.preventDefault(); e.stopPropagation();
    if (insideSheet) { insideSheet = false; return; }
    if (e.target === e.currentTarget && !submitting) onClose();
  }}
  role="dialog" aria-modal="true" aria-label={glyphMeta.char} tabindex="-1"
>
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
  <div class="modal-sheet modal-sheet-compact quick-draw-modal" onpointerdown={() => (insideSheet = true)} onclick={(e) => { insideSheet = false; e.stopPropagation(); }}>
    <div class="modal-header">
      <div class="quick-draw-target">
        {#if isIntricateHistorical}
          <button
            type="button"
            class="quick-draw-ref-btn"
            aria-expanded={refZoomOpen}
            aria-label={`Zoom reference: ${glyphMeta.char}`}
            title="Zoom reference"
            disabled={submitting}
            onclick={() => (refZoomOpen = !refZoomOpen)}
          >
            <span class="quick-draw-char is-historical is-intricate">{glyphMeta.char}</span>
            <span class="quick-draw-ref-zoom-badge" aria-hidden="true">
              <Icon name="zoom-in" size={11} />
            </span>
          </button>
        {:else}
          <span class="quick-draw-char {isHistorical ? 'is-historical' : ''}">{glyphMeta.char}</span>
        {/if}
        {#if glyphMeta.flags}<span class="quick-draw-flags">{glyphMeta.flags}</span>{/if}
      </div>
      <button type="button" class="menu-trigger" disabled={submitting} onclick={() => onClose()} aria-label={t(dict, 'close')}>
        <Icon name="x" size={20} />
      </button>
    </div>

    <div class="modal-body quick-draw-body">
      <div class="quick-draw-regions" role="group" aria-label={t(dict, 'whereAreYouFrom')}>
        {#each ORIGIN_CHOICES as opt (opt.id)}
          {const active = $derived(region === opt.id)}
          {const label = $derived(t(dict, `region_${opt.id}`))}
          <button
            type="button" class="quick-draw-region-pill {active ? 'is-active' : ''}"
            aria-pressed={active} aria-label={label} title={label} disabled={submitting}
            onclick={() => { region = opt.id; saveRegion(opt.id); onSelectRegion?.(opt.id); }}
          >
            <span class="quick-draw-region-flag">{opt.flag}</span>
            {#if active}<span>{label}</span>{/if}
          </button>
        {/each}
      </div>

      <div
        bind:this={padEl}
        class="canvas-frame quick-draw-pad"
        role="presentation"
        onpointerenter={(e) => guard.recordPenActivity(e, getEventTimestamp(e))}
        onpointerdown={(e) => { if (e.target === padEl) onPointerDown(e); }}
        onpointermove={(e) => { if (e.target === padEl) onPointerMove(e); }}
      >
        <canvas
          bind:this={canvasEl} class="quick-draw-canvas" aria-label={glyphMeta.char}
          onpointerenter={(e) => guard.recordPenActivity(e, getEventTimestamp(e))}
          onpointerdown={onPointerDown} onpointermove={onPointerMove}
          onpointerup={(e) => handlePointerEnd(e, 'up')}
          onpointercancel={(e) => handlePointerEnd(e, 'cancel')}
          onlostpointercapture={(e) => handlePointerEnd(e, 'lostcapture')}
          oncontextmenu={(e) => e.preventDefault()}
        ></canvas>
        {#if strokes.length > 0}
          <span class="quick-draw-stroke-badge" aria-hidden="true">{t(dict, 'strokesUnit', { n: strokes.length })}</span>
        {/if}
      </div>

      {#if error}<div class="inline-alert error quick-draw-error" role="alert">{error}</div>{/if}

      <div class="quick-draw-tools">
        <button type="button" class="btn-ghost" disabled={strokes.length === 0 || submitting} onclick={handleUndo}>
          <Icon name="undo-2" size={14} /><span>{t(dict, 'undo')}</span>
        </button>
        <button type="button" class="btn-ghost" disabled={strokes.length === 0 || submitting} onclick={handleClear}>
          <Icon name="trash-2" size={14} /><span>{t(dict, 'clear')}</span>
        </button>
        <button
          type="button"
          class="btn-ghost trace-guide-toggle {showTraceGuide ? 'active' : ''}"
          aria-pressed={showTraceGuide}
          aria-label="Trace guide"
          title="Trace guide"
          disabled={submitting}
          onclick={() => (showTraceGuide = !showTraceGuide)}
        >
          <Icon name={showTraceGuide ? 'eye' : 'eye-off'} size={15} />
        </button>
      </div>

      <button type="button" class="cta-pill quick-draw-submit" disabled={strokes.length === 0 || submitting} onclick={handleSubmit}>
        <Icon name={submitting ? 'loader-2' : 'check'} size={15} class={submitting ? 'quick-draw-spin' : ''} />
        <span>{submitting ? t(dict, 'saving') : t(dict, submitLabelKey)}</span>
      </button>
    </div>
  </div>

  {#if refZoomOpen && isIntricateHistorical}
    <button
      type="button"
      class="quick-draw-zoom-scrim"
      aria-label={`${t(dict, 'close')}: ${glyphMeta.char}`}
      onpointerdown={(e) => e.stopPropagation()}
      onclick={(e) => { e.preventDefault(); e.stopPropagation(); refZoomOpen = false; }}
    >
      <span class="quick-draw-zoom-card">
        <span class="quick-draw-zoom-char">{glyphMeta.char}</span>
      </span>
    </button>
  {/if}
</div>
