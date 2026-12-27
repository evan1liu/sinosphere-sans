<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { PhraseStrokeInput } from '$lib/domain/phraseCodec';
  import { computePhraseInkWidth, drawCalligraphyStroke, renderWashiBackdrop } from '$lib/utils/phraseInk';
  import type { PhraseCapturePayload } from '$lib/utils/phraseApi';
  import {
    StylusPointerGuard, attachDrawingSurfaceGuards, extractCoalescedPointerEvents,
    getEventTimestamp, normalizeStylusPointerType, tryReleasePointerCapture, trySetPointerCapture,
  } from '$lib/utils/stylusGuard';
  import { t, type Dict } from '$lib/i18n';
  import { getAppState, isInspectableChar } from '$lib/state/appState.svelte';
  import type { Point } from '$lib/types';
  import Icon from './Icon.svelte';

  const appState = getAppState();

  interface Props {
    dict: Dict;
    phrase: string;
    flags?: string;
    translation?: string;
    dir: 'h' | 'v';
    compact?: boolean;
    hidePromptTitle?: boolean;
    saving?: boolean;
    submitLabel?: string;
    errorText?: string;
    initialStrokes?: PhraseStrokeInput[];
    showBack?: boolean;
    onBack?: () => void;
    onStrokesChange?: (next: PhraseStrokeInput[]) => void;
    onSubmit: (payload: PhraseCapturePayload) => void | Promise<void>;
  }

  let {
    dict,
    phrase,
    flags = '',
    translation = '',
    dir,
    compact = false,
    hidePromptTitle = false,
    saving = false,
    submitLabel,
    errorText = '',
    initialStrokes,
    showBack = false,
    onBack,
    onStrokesChange,
    onSubmit,
  }: Props = $props();

  let frameEl = $state<HTMLDivElement | null>(null);
  let canvasEl = $state<HTMLCanvasElement | null>(null);
  let strokes = $state.raw<PhraseStrokeInput[]>(untrack(() => (initialStrokes ? [...initialStrokes] : [])));
  let activeStroke = $state.raw<PhraseStrokeInput | null>(null);
  let canvasW = $state(760);
  let canvasH = $state(330);
  let isPenInput = $state(false);
  let prevIsPenInput = false;

  const guard = new StylusPointerGuard();
  let lastPtMs = 0, lastStrokeEndMs = 0, firstStrokeStartMs = 0, prevFirstStrokeStartMs = 0;
  let undoCount = 0, clearCount = 0;
  let lastPointerType: 'mouse' | 'touch' | 'pen' | 'unknown' = 'unknown';
  let prevLastPointerType: 'mouse' | 'touch' | 'pen' | 'unknown' = 'unknown';
  let prevResetKey = untrack(() => `${phrase}|${dir}`);
  let activeRect: DOMRect | null = null;
  let pendingRaf = 0;
  let committedLayer: HTMLCanvasElement | null = null;
  let committedLayerKey = '';
  let committedLayerStrokes: PhraseStrokeInput[] | null = null;

  const strokeCount = $derived(strokes.length + (activeStroke ? 1 : 0));
  const inkWidth = $derived(computePhraseInkWidth(canvasW, canvasH, isPenInput));
  const displayTranslation = $derived(translation);
  const phraseChars = $derived(Array.from(phrase));
  const inspectLabel = $derived(t(dict, 'playInspectChar') !== 'playInspectChar' ? t(dict, 'playInspectChar') : 'Inspect character');

  function cancelPendingFrame(): void {
    if (pendingRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(pendingRaf);
    pendingRaf = 0;
  }

  function scheduleRedraw(): void {
    if (typeof requestAnimationFrame !== 'function') { redrawCanvas(); return; }
    if (pendingRaf) return;
    pendingRaf = requestAnimationFrame(() => {
      pendingRaf = 0;
      redrawCanvas();
    });
  }

  function redrawCanvas(): void {
    const canvas = canvasEl;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const needW = Math.max(1, Math.round(canvasW * dpr)), needH = Math.max(1, Math.round(canvasH * dpr));
    if (canvas.width !== needW || canvas.height !== needH) { canvas.width = needW; canvas.height = needH; }
    const isDark = appState.isDark;
    const inkCol = isDark ? '#f1ece2' : '#161614';
    const layerKey = `${needW}x${needH}|${dir}|${isDark ? 1 : 0}|${inkCol}|${inkWidth}`;

    if (typeof document !== 'undefined' && (committedLayerStrokes !== strokes || committedLayerKey !== layerKey)) {
      if (!committedLayer) committedLayer = document.createElement('canvas');
      if (committedLayer.width !== needW || committedLayer.height !== needH) {
        committedLayer.width = needW;
        committedLayer.height = needH;
      }
      const lctx = committedLayer.getContext('2d');
      if (lctx) {
        lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        // Clean directional flow guide only — no ghost-character overlay on multi-character phrases [R491]
        renderWashiBackdrop(lctx, canvasW, canvasH, dir, isDark);
        for (let i = 0; i < strokes.length; i++) drawCalligraphyStroke(lctx, strokes[i], inkCol, inkWidth);
        committedLayerKey = layerKey;
        committedLayerStrokes = strokes;
      }
    }

    if (committedLayer && committedLayerStrokes === strokes && committedLayerKey === layerKey) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, needW, needH);
      ctx.drawImage(committedLayer, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    } else {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      renderWashiBackdrop(ctx, canvasW, canvasH, dir, isDark);
      for (let i = 0; i < strokes.length; i++) drawCalligraphyStroke(ctx, strokes[i], inkCol, inkWidth);
    }
    if (activeStroke) drawCalligraphyStroke(ctx, activeStroke, inkCol, inkWidth);
  }

  function resetPadState(countClear = false, nextInitial: PhraseStrokeInput[] = []): void {
    cancelPendingFrame();
    guard.resetActive();
    if (countClear && strokes.length > 0) clearCount += 1;
    strokes = nextInitial.length > 0 ? [...nextInitial] : [];
    activeStroke = null;
    activeRect = null;
    lastStrokeEndMs = 0;
    firstStrokeStartMs = 0;
    if (!countClear) { undoCount = 0; clearCount = 0; }
    if (countClear) onStrokesChange?.(strokes);
  }

  $effect(() => {
    const key = `${phrase}|${dir}`;
    if (key !== prevResetKey) {
      prevResetKey = key;
      resetPadState(false, untrack(() => initialStrokes ?? []));
    }
  });

  $effect(() => {
    const el = frameEl;
    const detachFrame = attachDrawingSurfaceGuards(el);
    const detachCanvas = attachDrawingSurfaceGuards(canvasEl);
    if (!el || typeof ResizeObserver === 'undefined') {
      return () => { detachFrame(); detachCanvas(); };
    }
    const measure = () => {
      activeRect = null;
      const rect = el.getBoundingClientRect();
      if (rect.width > 40 && rect.height > 40) { canvasW = Math.round(rect.width); canvasH = Math.round(rect.height); }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      detachFrame();
      detachCanvas();
      ro.disconnect();
    };
  });

  $effect(() => {
    void strokes; void phrase; void dir; void canvasW; void canvasH; void appState.isDark; void inkWidth;
    redrawCanvas();
  });

  onMount(() => {
    const updateViewport = () => { activeRect = null; };
    const onWinUp = (e: PointerEvent) => handlePointerEnd(e, 'up');
    const onWinCancel = (e: PointerEvent) => handlePointerEnd(e, 'cancel');
    const onWinBlur = () => handleWindowBlur();
    window.addEventListener('resize', updateViewport);
    window.addEventListener('orientationchange', updateViewport);
    window.addEventListener('pointerup', onWinUp);
    window.addEventListener('pointercancel', onWinCancel);
    window.addEventListener('blur', onWinBlur);
    window.visualViewport?.addEventListener('resize', updateViewport);
    return () => {
      cancelPendingFrame();
      window.removeEventListener('resize', updateViewport);
      window.removeEventListener('orientationchange', updateViewport);
      window.removeEventListener('pointerup', onWinUp);
      window.removeEventListener('pointercancel', onWinCancel);
      window.removeEventListener('blur', onWinBlur);
      window.visualViewport?.removeEventListener('resize', updateViewport);
    };
  });

  function pushSample(
    st: PhraseStrokeInput,
    ev: PointerEvent,
    rect: DOMRect,
    minDist = 1.2,
    fallbackFromPrev = false
  ): boolean {
    if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return false;
    const rawX = (ev.clientX - rect.left) * (rect.width > 0 ? canvasW / rect.width : 1);
    const rawY = (ev.clientY - rect.top) * (rect.height > 0 ? canvasH / rect.height : 1);
    const x = Math.round(Math.max(0, Math.min(canvasW, rawX)) * 10) / 10;
    const y = Math.round(Math.max(0, Math.min(canvasH, rawY)) * 10) / 10;
    const pts = st.pts;
    if (pts.length > 0 && Math.hypot(x - pts[pts.length - 1][0], y - pts[pts.length - 1][1]) < minDist) return false;
    const now = getEventTimestamp(ev);
    const dt = pts.length === 0 ? 0 : Math.max(1, Math.min(2000, Math.round(now - lastPtMs)));
    lastPtMs = pts.length === 0 ? now : Math.max(lastPtMs, now);
    pts.push([x, y] as Point); st.dt?.push(dt);
    const prevP = st.p && st.p.length > 0 ? st.p[st.p.length - 1] : 500;
    const hasLiveP = typeof ev.pressure === 'number' && Number.isFinite(ev.pressure) && ev.pressure > 0;
    st.p?.push(hasLiveP ? Math.round(Math.max(0, Math.min(1, ev.pressure)) * 1000) : (fallbackFromPrev ? prevP : 500));
    const prevTx = st.tx && st.tx.length > 0 ? st.tx[st.tx.length - 1] : 0;
    const prevTy = st.ty && st.ty.length > 0 ? st.ty[st.ty.length - 1] : 0;
    const txVal = typeof ev.tiltX === 'number' && Number.isFinite(ev.tiltX) && (ev.tiltX !== 0 || !fallbackFromPrev)
      ? Math.round(ev.tiltX) : prevTx;
    const tyVal = typeof ev.tiltY === 'number' && Number.isFinite(ev.tiltY) && (ev.tiltY !== 0 || !fallbackFromPrev)
      ? Math.round(ev.tiltY) : prevTy;
    st.tx?.push(txVal); st.ty?.push(tyVal);
    return true;
  }

  function commitActiveStroke(e?: PointerEvent | null, appendFinalPoint = false): void {
    cancelPendingFrame();
    const finished = activeStroke;
    if (finished && appendFinalPoint && e && canvasEl) {
      const rect = activeRect ?? canvasEl.getBoundingClientRect();
      pushSample(finished, e, rect, finished.pts.length === 1 ? 0.5 : 1.2, true);
    }
    activeStroke = null;
    activeRect = null;
    if (!finished) return;
    lastStrokeEndMs = e ? getEventTimestamp(e) : lastPtMs || performance.now();
    if (finished.pts.length > 0) {
      const next = [...strokes, finished];
      strokes = next;
      onStrokesChange?.(next);
    }
    redrawCanvas();
  }

  function discardActiveStroke(): void {
    cancelPendingFrame();
    isPenInput = prevIsPenInput;
    if (strokes.length === 0) {
      firstStrokeStartMs = prevFirstStrokeStartMs;
      lastPointerType = prevLastPointerType;
    }
    activeStroke = null;
    activeRect = null;
    redrawCanvas();
  }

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
    if (decision.prior === 'commit') commitActiveStroke(null, false);
    else if (decision.prior === 'discard') discardActiveStroke();
    prevIsPenInput = isPenInput;
    isPenInput = e.pointerType === 'pen';
    trySetPointerCapture(canvasEl, decision.pointerId);

    const rect = canvasEl.getBoundingClientRect();
    activeRect = rect;
    if (rect.width > 40 && rect.height > 40 && (Math.abs(rect.width - canvasW) > 1 || Math.abs(rect.height - canvasH) > 1)) {
      canvasW = Math.round(rect.width);
      canvasH = Math.round(rect.height);
    }
    const now = getEventTimestamp(e);
    prevFirstStrokeStartMs = firstStrokeStartMs;
    prevLastPointerType = lastPointerType;
    if (firstStrokeStartMs === 0) firstStrokeStartMs = now;
    const gapMs = strokes.length > 0 && lastStrokeEndMs > 0 ? Math.max(0, Math.round(now - lastStrokeEndMs)) : 0;
    const ptr = normalizeStylusPointerType(e.pointerType);
    if (ptr === 'pen' || lastPointerType !== 'pen') lastPointerType = ptr;
    lastPtMs = now;
    const st: PhraseStrokeInput = { pts: [], dt: [], p: [], tx: [], ty: [], gapMs, pointerType: ptr };
    pushSample(st, e, rect);
    activeStroke = st;
    redrawCanvas();
  }

  function handlePointerMove(e: PointerEvent): void {
    if (!guard.onPointerMove(e) || !activeStroke || !canvasEl) return;
    e.preventDefault();
    const rect = activeRect ?? (activeRect = canvasEl.getBoundingClientRect());
    const events = extractCoalescedPointerEvents(e);
    let added = false;
    for (let i = 0; i < events.length; i++) {
      if (pushSample(activeStroke, events[i], rect)) added = true;
    }
    if (added) scheduleRedraw();
  }

  function handlePointerEnd(e: PointerEvent, kind: 'up' | 'cancel' | 'lostcapture'): void {
    const decision = guard.onPointerEnd(e, kind);
    if (decision.action === 'ignore') return;
    if (kind === 'up' || kind === 'cancel') e.preventDefault();
    if (decision.action === 'discard') { discardActiveStroke(); return; }
    commitActiveStroke(e, decision.appendFinalPoint);
  }

  function handleWindowBlur(): void {
    const decision = guard.onPointerEnd(null, 'blur');
    if (decision.action === 'ignore') return;
    if (decision.action === 'discard') { discardActiveStroke(); return; }
    commitActiveStroke(null, false);
  }

  function handleUndo(): void {
    if (strokes.length === 0) return;
    undoCount += 1;
    const next = strokes.slice(0, -1);
    strokes = next;
    if (next.length === 0) { lastStrokeEndMs = 0; firstStrokeStartMs = 0; }
    onStrokesChange?.(next);
  }

  function handleSubmit(): void {
    if (strokes.length === 0 || saving) return;
    const durationMs = firstStrokeStartMs > 0 ? Math.max(50, Math.round(performance.now() - firstStrokeStartMs)) : 0;
    void onSubmit({ phrase, dir, strokes, canvasW, canvasH, undoCount, clearCount, durationMs, pointerType: lastPointerType });
  }
</script>

<div class="phrase-pad-shell">
  {#if !hidePromptTitle || displayTranslation || dir === 'v'}
    <div class="phrase-pad-head">
      <div class="phrase-pad-prompt-wrap">
        {#if !hidePromptTitle}
          {#if flags}<span class="phrase-flags" aria-hidden="true">{flags}</span>{/if}
          <span class="phrase-pad-prompt">{#each phraseChars as ch, chIdx (`${chIdx}-${ch}`)}{#if isInspectableChar(ch)}<button type="button" class="phrase-prompt-char-btn" title={inspectLabel} onclick={() => appState.openCharModal(ch)}>{ch}</button>{:else}{ch}{/if}{/each}</span>
        {/if}
        {#if displayTranslation}
          <span class="phrase-pad-gloss">{displayTranslation}</span>
        {/if}
        {#if dir === 'v'}
          <span class="phrase-dir-pill">
            <svg class="phrase-dir-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 5v14" /><path d="m19 12-7 7-7-7" />
            </svg>
            <span>{t(dict, 'phraseWriteVertically')}</span>
          </span>
        {/if}
      </div>
      <span class="phrase-pad-counter">{strokeCount} {strokeCount === 1 ? t(dict, 'strokeWordSingular') : t(dict, 'strokeWordPlural')}</span>
    </div>
  {:else}
    <div class="phrase-pad-head is-counter-only">
      <span class="phrase-pad-counter">{strokeCount} {strokeCount === 1 ? t(dict, 'strokeWordSingular') : t(dict, 'strokeWordPlural')}</span>
    </div>
  {/if}

  <div class="phrase-paper-frame is-{dir} {compact ? 'is-compact' : ''}" bind:this={frameEl}>
    <canvas
      bind:this={canvasEl} class="phrase-paper-canvas" aria-label={phrase}
      onpointerenter={(e) => guard.recordPenActivity(e.pointerType, getEventTimestamp(e))}
      onpointerdown={handlePointerDown} onpointermove={handlePointerMove}
      onpointerup={(e) => handlePointerEnd(e, 'up')} onpointercancel={(e) => handlePointerEnd(e, 'cancel')}
      onlostpointercapture={(e) => handlePointerEnd(e, 'lostcapture')}
      oncontextmenu={(e) => e.preventDefault()}
    ></canvas>
  </div>

  <div class="phrase-pad-toolbar">
    <div class="phrase-pad-tools">
      <button type="button" class="btn-ghost" disabled={strokes.length === 0 || saving} onclick={handleUndo}>
        <Icon name="undo-2" size={14} /><span>{t(dict, 'undo')}</span>
      </button>
      <button type="button" class="btn-ghost" disabled={strokes.length === 0 || saving} onclick={() => resetPadState(true)}>
        <Icon name="trash-2" size={14} /><span>{t(dict, 'clear')}</span>
      </button>
    </div>

    <div class="phrase-pad-actions">
      {#if showBack && onBack}
        <button type="button" class="btn-ghost" disabled={saving} onclick={onBack}>
          <Icon name="arrow-left" size={14} /><span>{t(dict, 'back')}</span>
        </button>
      {/if}
      <button type="button" class="btn-seal" disabled={strokes.length === 0 || saving} onclick={handleSubmit}>
        <span>{saving ? t(dict, 'phraseSaving') : (submitLabel || t(dict, 'next'))}</span>
        <Icon name="arrow-right" size={14} />
      </button>
    </div>
  </div>
  {#if errorText}<p class="phrase-error-note">{errorText}</p>{/if}
</div>

<style>
  .phrase-prompt-char-btn {
    font: inherit;
    color: inherit;
    letter-spacing: inherit;
    line-height: inherit;
    background: none;
    border: 0;
    padding: 0;
    margin: 0;
    border-radius: 4px;
    cursor: pointer;
    transition: color 0.14s ease, background 0.14s ease;
  }
  .phrase-prompt-char-btn:hover {
    color: var(--seal);
    background: var(--paper-deep);
  }
  .phrase-prompt-char-btn:focus-visible {
    outline: 2px solid var(--seal);
    outline-offset: 2px;
  }
</style>
