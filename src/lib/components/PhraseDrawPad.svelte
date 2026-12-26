<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { PhraseStrokeInput } from '$lib/domain/phraseCodec';
  import { drawCalligraphyStroke, renderWashiBackdrop } from '$lib/utils/phraseInk';
  import type { PhraseCapturePayload } from '$lib/utils/phraseApi';
  import { t, type Dict } from '$lib/i18n';
  import type { Point } from '$lib/types';
  import Icon from './Icon.svelte';

  interface Props {
    dict: Dict;
    phrase: string;
    flags?: string;
    translation?: string;
    sourcePhrase?: string;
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
    sourcePhrase = '',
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
  let strokes = $state<PhraseStrokeInput[]>(untrack(() => (initialStrokes ? [...initialStrokes] : [])));
  let activeStroke = $state<PhraseStrokeInput | null>(null);
  let canvasW = $state(760);
  let canvasH = $state(330);
  let isPortraitPhone = $state(false);

  let activePtrId: number | null = null, lastPtMs = 0, lastStrokeEndMs = 0, firstStrokeStartMs = 0;
  let undoCount = 0, clearCount = 0;
  let lastPointerType: 'mouse' | 'touch' | 'pen' | 'unknown' = 'unknown';
  let prevResetKey = untrack(() => `${phrase}|${dir}`);

  const strokeCount = $derived(strokes.length + (activeStroke ? 1 : 0));
  const inkWidth = $derived(Math.max(4.6, Math.min(8.0, Math.min(canvasW, canvasH) * 0.022)));
  const displayTranslation = $derived.by(() => {
    if (sourcePhrase) {
      return translation
        ? t(dict, 'phraseSliceFrom', { phrase: sourcePhrase, meaning: translation })
        : t(dict, 'phraseSliceFromShort', { phrase: sourcePhrase });
    }
    return translation;
  });

  function redrawCanvas(): void {
    const canvas = canvasEl;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const needW = Math.max(1, Math.round(canvasW * dpr)), needH = Math.max(1, Math.round(canvasH * dpr));
    if (canvas.width !== needW || canvas.height !== needH) { canvas.width = needW; canvas.height = needH; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Clean subtle baseline guide only — no ghost-character overlay on multi-character phrases [R491]
    renderWashiBackdrop(ctx, canvasW, canvasH, dir);
    for (let i = 0; i < strokes.length; i++) {
      drawCalligraphyStroke(ctx, strokes[i], '#161614', inkWidth);
    }
    if (activeStroke) drawCalligraphyStroke(ctx, activeStroke, '#161614', inkWidth);
  }

  function resetPadState(countClear = false, nextInitial: PhraseStrokeInput[] = []): void {
    if (countClear && strokes.length > 0) clearCount += 1;
    strokes = nextInitial.length > 0 ? [...nextInitial] : [];
    activeStroke = null;
    activePtrId = null;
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
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 40 && rect.height > 40) { canvasW = Math.round(rect.width); canvasH = Math.round(rect.height); }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  });

  $effect(() => {
    void strokes; void activeStroke; void phrase; void dir; void canvasW; void canvasH;
    redrawCanvas();
  });

  onMount(() => {
    const updateViewport = () => {
      isPortraitPhone = window.innerWidth <= 640 && window.innerHeight > window.innerWidth;
    };
    updateViewport();
    window.addEventListener('resize', updateViewport);
    window.addEventListener('orientationchange', updateViewport);
    window.visualViewport?.addEventListener('resize', updateViewport);
    return () => {
      window.removeEventListener('resize', updateViewport);
      window.removeEventListener('orientationchange', updateViewport);
      window.visualViewport?.removeEventListener('resize', updateViewport);
    };
  });

  const normPtrType = (raw: string): 'mouse' | 'touch' | 'pen' | 'unknown' =>
    raw === 'mouse' || raw === 'touch' || raw === 'pen' ? raw : 'unknown';

  function pushSample(st: PhraseStrokeInput, ev: PointerEvent, rect: DOMRect): void {
    const x = Math.round((ev.clientX - rect.left) * (rect.width > 0 ? canvasW / rect.width : 1) * 10) / 10;
    const y = Math.round((ev.clientY - rect.top) * (rect.height > 0 ? canvasH / rect.height : 1) * 10) / 10;
    const pts = st.pts;
    if (pts.length > 0 && Math.hypot(x - pts[pts.length - 1][0], y - pts[pts.length - 1][1]) < 1.2) return;
    const now = ev.timeStamp || performance.now();
    const dt = pts.length === 0 ? 0 : Math.max(1, Math.min(2000, Math.round(now - lastPtMs)));
    lastPtMs = now;
    pts.push([x, y] as Point); st.dt?.push(dt);
    st.p?.push(Math.round(Math.max(0, Math.min(1, ev.pressure || 0.5)) * 1000));
    st.tx?.push(Math.round(ev.tiltX || 0)); st.ty?.push(Math.round(ev.tiltY || 0));
  }

  function handlePointerDown(e: PointerEvent): void {
    if ((e.button !== 0 && e.pointerType === 'mouse') || activePtrId !== null || !canvasEl) return;
    e.preventDefault(); canvasEl.setPointerCapture(e.pointerId); activePtrId = e.pointerId;
    const rect = canvasEl.getBoundingClientRect();
    if (rect.width > 40 && rect.height > 40 && (Math.abs(rect.width - canvasW) > 1 || Math.abs(rect.height - canvasH) > 1)) { canvasW = Math.round(rect.width); canvasH = Math.round(rect.height); }
    const now = e.timeStamp || performance.now();
    if (firstStrokeStartMs === 0) firstStrokeStartMs = now;
    const gapMs = strokes.length > 0 && lastStrokeEndMs > 0 ? Math.max(0, Math.round(now - lastStrokeEndMs)) : 0;
    lastPointerType = normPtrType(e.pointerType); lastPtMs = now;
    const st: PhraseStrokeInput = { pts: [], dt: [], p: [], tx: [], ty: [], gapMs, pointerType: lastPointerType };
    pushSample(st, e, rect);
    activeStroke = st;
    redrawCanvas();
  }

  function handlePointerMove(e: PointerEvent): void {
    if (activePtrId !== e.pointerId || !activeStroke || !canvasEl) return;
    e.preventDefault();
    const rect = canvasEl.getBoundingClientRect();
    const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
    for (const ev of events.length > 0 ? events : [e]) pushSample(activeStroke, ev, rect);
    redrawCanvas();
  }

  function finishStroke(e: PointerEvent): void {
    if (activePtrId !== e.pointerId || !activeStroke) return;
    const finished = activeStroke;
    activeStroke = null;
    activePtrId = null;
    lastStrokeEndMs = e.timeStamp || performance.now();
    if (finished.pts.length > 0) {
      const next = [...strokes, finished];
      strokes = next;
      onStrokesChange?.(next);
    }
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
  {#if !hidePromptTitle || displayTranslation}
    <div class="phrase-pad-head">
      <div class="phrase-pad-prompt-wrap">
        {#if !hidePromptTitle}
          {#if flags}<span class="phrase-flags" aria-hidden="true">{flags}</span>{/if}
          <span class="phrase-pad-prompt">{phrase}</span>
        {/if}
        {#if displayTranslation}
          <span class="phrase-pad-gloss">{displayTranslation}</span>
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
      onpointerdown={handlePointerDown} onpointermove={handlePointerMove}
      onpointerup={finishStroke} onpointercancel={finishStroke}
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
        <span>{saving ? t(dict, 'phraseSaving') : (submitLabel || t(dict, 'phraseSaveInspect'))}</span>
        <Icon name="arrow-right" size={14} />
      </button>
    </div>
  </div>
  {#if dir === 'h' && isPortraitPhone}
    <div class="phrase-rotate-tip" role="note">
      <span class="phrase-rotate-icon" aria-hidden="true"><Icon name="smartphone" size={13} /></span>
      <span>{t(dict, 'phraseRotatePhoneTip')}</span>
    </div>
  {/if}
  {#if errorText}<p class="phrase-error-note">{errorText}</p>{/if}
</div>
