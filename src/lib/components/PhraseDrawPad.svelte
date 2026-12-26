<script lang="ts">
  import { untrack } from 'svelte';
  import type { PhraseStrokeInput } from '$lib/domain/phraseCodec';
  import { drawCalligraphyStroke, renderWashiBackdrop } from '$lib/utils/phraseInk';
  import type { PhraseCapturePayload } from '$lib/utils/phraseApi';
  import { t, type Dict } from '$lib/i18n';
  import type { Point } from '$lib/types';
  import Icon from './Icon.svelte';

  interface Props {
    dict: Dict; phrase: string; reading?: string; gloss?: string; dir?: 'h' | 'v';
    compact?: boolean; saving?: boolean; submitLabel?: string; errorText?: string;
    onDirChange?: (next: 'h' | 'v') => void;
    onSubmit: (payload: PhraseCapturePayload) => void | Promise<void>;
  }

  let {
    dict, phrase, reading = '', gloss = '', dir = 'h', compact = false, saving = false,
    submitLabel, errorText = '', onDirChange, onSubmit,
  }: Props = $props();

  let frameEl = $state<HTMLDivElement | null>(null);
  let canvasEl = $state<HTMLCanvasElement | null>(null);
  let guide = $state<'blank' | 'baseline'>('baseline');
  let strokes = $state<PhraseStrokeInput[]>([]);
  let activeStroke = $state<PhraseStrokeInput | null>(null);
  let replaying = $state(false);
  let canvasW = $state(760);
  let canvasH = $state(330);

  let activePtrId: number | null = null, lastPtMs = 0, lastStrokeEndMs = 0, firstStrokeStartMs = 0;
  let undoCount = 0, clearCount = 0, replayRaf = 0;
  let lastPointerType: 'mouse' | 'touch' | 'pen' | 'unknown' = 'unknown';
  let prevResetKey = untrack(() => `${phrase}|${dir}`);

  const strokeCount = $derived(strokes.length + (activeStroke ? 1 : 0));
  const inkWidth = $derived(Math.max(4.4, Math.min(7.2, Math.min(canvasW, canvasH) * 0.017)));

  function stopReplay(): void {
    if (replayRaf) { cancelAnimationFrame(replayRaf); replayRaf = 0; }
    replaying = false;
  }

  function redrawCanvas(limitStroke = Infinity, limitPt = Infinity, highlightIdx = -1): void {
    const canvas = canvasEl;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const needW = Math.max(1, Math.round(canvasW * dpr)), needH = Math.max(1, Math.round(canvasH * dpr));
    if (canvas.width !== needW || canvas.height !== needH) { canvas.width = needW; canvas.height = needH; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderWashiBackdrop(ctx, canvasW, canvasH, dir, guide, phrase, strokes.length === 0 && !activeStroke);
    for (let i = 0; i < strokes.length && i <= limitStroke; i++) {
      drawCalligraphyStroke(ctx, strokes[i], i === highlightIdx ? '#b8372c' : '#161614', inkWidth, i === limitStroke ? limitPt : Infinity);
    }
    if (activeStroke && limitStroke === Infinity) drawCalligraphyStroke(ctx, activeStroke, '#161614', inkWidth);
  }

  function resetPadState(countClear = false): void {
    stopReplay();
    if (countClear && strokes.length > 0) clearCount += 1;
    strokes = []; activeStroke = null; activePtrId = null; lastStrokeEndMs = 0; firstStrokeStartMs = 0;
    if (!countClear) { undoCount = 0; clearCount = 0; }
  }

  $effect(() => {
    const key = `${phrase}|${dir}`;
    if (key !== prevResetKey) { prevResetKey = key; resetPadState(false); }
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
    void strokes; void activeStroke; void guide; void phrase; void dir; void canvasW; void canvasH;
    if (!replaying) redrawCanvas();
  });
  $effect(() => () => stopReplay());

  const normPtrType = (raw: string): 'mouse' | 'touch' | 'pen' | 'unknown' =>
    raw === 'mouse' || raw === 'touch' || raw === 'pen' ? raw : 'unknown';

  function pushSample(st: PhraseStrokeInput, ev: PointerEvent, rect: DOMRect): void {
    const x = Math.round((ev.clientX - rect.left) * 10) / 10;
    const y = Math.round((ev.clientY - rect.top) * 10) / 10;
    const pts = st.pts;
    if (pts.length > 0 && Math.hypot(x - pts[pts.length - 1][0], y - pts[pts.length - 1][1]) < 1.2) return;
    const now = ev.timeStamp || performance.now();
    const dt = pts.length === 0 ? 0 : Math.max(1, Math.min(2000, Math.round(now - lastPtMs)));
    lastPtMs = now;
    pts.push([x, y] as Point);
    st.dt?.push(dt);
    st.p?.push(Math.round(Math.max(0, Math.min(1, ev.pressure || 0.5)) * 1000));
    st.tx?.push(Math.round(ev.tiltX || 0));
    st.ty?.push(Math.round(ev.tiltY || 0));
  }

  function handlePointerDown(e: PointerEvent): void {
    if ((e.button !== 0 && e.pointerType === 'mouse') || activePtrId !== null || !canvasEl) return;
    stopReplay();
    e.preventDefault();
    canvasEl.setPointerCapture(e.pointerId);
    activePtrId = e.pointerId;
    const now = e.timeStamp || performance.now();
    if (firstStrokeStartMs === 0) firstStrokeStartMs = now;
    const gapMs = strokes.length > 0 && lastStrokeEndMs > 0 ? Math.max(0, Math.round(now - lastStrokeEndMs)) : 0;
    lastPointerType = normPtrType(e.pointerType);
    lastPtMs = now;
    const st: PhraseStrokeInput = { pts: [], dt: [], p: [], tx: [], ty: [], gapMs, pointerType: lastPointerType };
    pushSample(st, e, canvasEl.getBoundingClientRect());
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
    activeStroke = null; activePtrId = null; lastStrokeEndMs = e.timeStamp || performance.now();
    if (finished.pts.length > 0) strokes = [...strokes, finished];
  }

  function handleUndo(): void {
    stopReplay();
    if (strokes.length === 0) return;
    undoCount += 1;
    strokes = strokes.slice(0, -1);
    if (strokes.length === 0) { lastStrokeEndMs = 0; firstStrokeStartMs = 0; }
  }

  function handleReplay(): void {
    if (strokes.length === 0) return;
    if (replaying) { stopReplay(); redrawCanvas(); return; }
    replaying = true;
    const timeline: Array<{ sIdx: number; pIdx: number; tMs: number }> = [];
    let tCursor = 0;
    strokes.forEach((st, sIdx) => {
      if (sIdx > 0) tCursor += Math.min(480, Math.max(70, st.gapMs || 140));
      for (let pIdx = 0; pIdx < st.pts.length; pIdx++) {
        if (pIdx > 0) tCursor += Math.min(45, Math.max(6, (st.dt && st.dt[pIdx]) || 12));
        timeline.push({ sIdx, pIdx: pIdx + 1, tMs: tCursor });
      }
    });
    const totalMs = Math.max(200, tCursor + 180), startAt = performance.now();
    const tick = (now: number) => {
      const elapsed = now - startAt;
      if (elapsed >= totalMs) { stopReplay(); redrawCanvas(); return; }
      let cur = timeline[0];
      for (let i = 0; i < timeline.length; i++) {
        if (timeline[i].tMs <= elapsed) cur = timeline[i]; else break;
      }
      redrawCanvas(cur.sIdx, cur.pIdx, cur.sIdx);
      replayRaf = requestAnimationFrame(tick);
    };
    replayRaf = requestAnimationFrame(tick);
  }

  function handleSubmit(): void {
    if (strokes.length === 0 || saving) return;
    stopReplay();
    const durationMs = firstStrokeStartMs > 0 ? Math.max(50, Math.round(performance.now() - firstStrokeStartMs)) : 0;
    void onSubmit({ phrase, dir, strokes, canvasW, canvasH, undoCount, clearCount, durationMs, pointerType: lastPointerType });
  }
</script>

<div class="phrase-pad-shell">
  <div class="phrase-pad-head">
    <div class="phrase-pad-prompt-wrap">
      <span class="phrase-pad-prompt">{phrase}</span>
      {#if reading || gloss}
        <span class="phrase-pad-gloss">{reading}{reading && gloss ? ' — ' : ''}{gloss}</span>
      {/if}
    </div>
    <span class="phrase-pad-counter">{strokeCount} {strokeCount === 1 ? t(dict, 'strokeWordSingular') : t(dict, 'strokeWordPlural')}</span>
  </div>

  <div class="phrase-paper-frame is-{dir} {compact ? 'is-compact' : ''}" bind:this={frameEl}>
    <canvas
      bind:this={canvasEl} class="phrase-paper-canvas" aria-label={phrase}
      onpointerdown={handlePointerDown} onpointermove={handlePointerMove}
      onpointerup={finishStroke} onpointercancel={finishStroke}
    ></canvas>
    <div class="phrase-paper-hint {strokeCount > 0 ? 'is-hidden' : ''}">{t(dict, 'phraseDrawHint')}</div>
  </div>

  <div class="phrase-pad-toolbar">
    <div class="phrase-pad-tools">
      {#if onDirChange}
        <div class="phrase-seg" role="group" aria-label={t(dict, 'phraseDirH')}>
          <button type="button" class="phrase-seg-btn {dir === 'h' ? 'active' : ''}" onclick={() => onDirChange?.('h')}>
            {t(dict, 'phraseDirH')} ({t(dict, 'phraseDirHShort')})
          </button>
          <button type="button" class="phrase-seg-btn {dir === 'v' ? 'active' : ''}" onclick={() => onDirChange?.('v')}>
            {t(dict, 'phraseDirV')} ({t(dict, 'phraseDirVShort')})
          </button>
        </div>
      {/if}
      <div class="phrase-seg" role="group" aria-label={t(dict, 'phraseGuideBlank')}>
        <button type="button" class="phrase-seg-btn {guide === 'blank' ? 'active' : ''}" onclick={() => (guide = 'blank')}>
          {t(dict, 'phraseGuideBlank')}
        </button>
        <button type="button" class="phrase-seg-btn {guide === 'baseline' ? 'active' : ''}" onclick={() => (guide = 'baseline')}>
          {t(dict, 'phraseGuideBaseline')}
        </button>
      </div>
      <button type="button" class="btn-ghost" disabled={strokes.length === 0 || saving} onclick={handleUndo}>
        <Icon name="undo-2" size={14} /><span>{t(dict, 'undo')}</span>
      </button>
      <button type="button" class="btn-ghost" disabled={strokes.length === 0 || saving} onclick={() => resetPadState(true)}>
        <Icon name="trash-2" size={14} /><span>{t(dict, 'clear')}</span>
      </button>
      <button type="button" class="btn-ghost" disabled={strokes.length === 0 || saving} onclick={handleReplay}>
        <Icon name={replaying ? 'pause' : 'play'} size={14} /><span>{t(dict, 'phraseReplay')}</span>
      </button>
    </div>

    <div class="phrase-pad-actions">
      <button type="button" class="btn-seal" disabled={strokes.length === 0 || saving} onclick={handleSubmit}>
        <span>{saving ? t(dict, 'phraseSaving') : (submitLabel || t(dict, 'phraseSaveInspect'))}</span>
        <Icon name="arrow-right" size={14} />
      </button>
    </div>
  </div>
  {#if errorText}<p class="phrase-error-note">{errorText}</p>{/if}
</div>
