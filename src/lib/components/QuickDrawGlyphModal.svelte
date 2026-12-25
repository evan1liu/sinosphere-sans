<script lang="ts">
  import { untrack } from 'svelte';
  import { BOX_SIZE, validateStrokes } from '$lib/domain/strokeGeometry';
  import { ensureExtFontLoaded, extFontSliceSlug } from '$lib/domain/tofuGuard';
  import { ORIGIN_CHOICES, ORIGIN_BY_ID } from '$lib/constants';
  import { t, type Dict } from '$lib/i18n';
  import { paintDrawingPad } from '$lib/utils/padPainter';
  import { invalidateGhostOpticalCache } from '$lib/utils/ghostOpticalFit';
  import { trackEvent } from '$lib/utils/telemetry';
  import Icon from './Icon.svelte';
  import type { GlyphMeta, LangCode, Point, RegionId, Stroke, SubmitDrawingParams, SubmitDrawingResult } from '$lib/types';
  import '$lib/styles/quickDraw.css';

  interface Props {
    lang: LangCode;
    dict: Dict;
    glyphMeta: GlyphMeta;
    expectedStrokeCount?: number | null;
    initialRegion?: RegionId | null;
    submitLabelKey?: string;
    onSelectRegion?: (rid: RegionId) => void;
    onSubmitDrawing: (params: SubmitDrawingParams) => Promise<SubmitDrawingResult>;
    onClose: (result?: SubmitDrawingResult) => void;
  }

  let {
    lang, dict, glyphMeta, expectedStrokeCount = null, initialRegion = null, submitLabelKey = 'addToLetterAndTypeface',
    onSelectRegion, onSubmitDrawing, onClose,
  }: Props = $props();

  const REGION_KEY = 'sinosphere_region';
  const LANG_REGION: Record<string, RegionId> = { 'zh-CN': 'cn', ja: 'jp', ko: 'kr', 'zh-TW': 'tw' };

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
  let strokes = $state<Stroke[]>([]);
  let error = $state('');
  let submitting = $state(false);
  let padEl = $state<HTMLDivElement | null>(null);
  let canvasEl = $state<HTMLCanvasElement | null>(null);

  let cssSize = 340, activeStroke: Stroke | null = null, activePtrId: number | null = null, insideSheet = false, reportedPtr = false;
  const redraw = () =>
    paintDrawingPad(canvasEl, cssSize, glyphMeta.char, strokes, activeStroke, expectedStrokeCount ?? 0);

  $effect(() => { void strokes; void glyphMeta.char; void expectedStrokeCount; redraw(); });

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
    const sync = () => { if (padEl && padEl.clientWidth > 0) { cssSize = padEl.clientWidth; redraw(); } };
    sync();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null;
    ro?.observe(padEl);
    return () => ro?.disconnect();
  });

  $effect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) { e.preventDefault(); onClose(); }
      else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && strokes.length && !submitting) {
        e.preventDefault(); handleUndo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const toBox = (cx: number, cy: number): Point => {
    const r = canvasEl!.getBoundingClientRect();
    return [
      Math.round(Math.max(0, Math.min(BOX_SIZE, ((cx - r.left) / Math.max(1, r.width)) * BOX_SIZE)) * 10) / 10,
      Math.round(Math.max(0, Math.min(BOX_SIZE, ((cy - r.top) / Math.max(1, r.height)) * BOX_SIZE)) * 10) / 10,
    ];
  };

  function pushPt(pt: Point): boolean {
    if (!activeStroke?.length) { activeStroke = [pt]; return true; }
    const last = activeStroke[activeStroke.length - 1];
    if (activeStroke.length >= 580 || Math.hypot(pt[0] - last[0], pt[1] - last[1]) < 6) return false;
    activeStroke.push(pt);
    return true;
  }

  function onPointerDown(e: PointerEvent): void {
    if (submitting || activePtrId !== null || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    window.getSelection?.()?.removeAllRanges?.();
    try { (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
    if (!reportedPtr) {
      reportedPtr = true;
      trackEvent('drawing_input', { dim: 'quick_draw', ptr: e.pointerType || 'unknown', lang });
    }
    activePtrId = e.pointerId;
    activeStroke = [toBox(e.clientX, e.clientY)];
    if (error) error = '';
    redraw();
  }

  function onPointerMove(e: PointerEvent): void {
    if (activePtrId !== e.pointerId) return;
    e.preventDefault();
    const evs = e.getCoalescedEvents?.();
    let changed = false;
    if (evs?.length) { for (const ev of evs) if (pushPt(toBox(ev.clientX, ev.clientY))) changed = true; }
    else changed = pushPt(toBox(e.clientX, e.clientY));
    if (changed) redraw();
  }

  function finishStroke(e?: PointerEvent): void {
    if (activePtrId === null || (e && e.pointerId !== activePtrId)) return;
    e?.preventDefault?.();
    activePtrId = null;
    const finished = activeStroke;
    activeStroke = null;
    if (finished?.length) strokes = [...strokes, [...finished]];
    else redraw();
  }

  const handleUndo = () => { if (!submitting && strokes.length) { error = ''; strokes = strokes.slice(0, -1); } };
  const handleClear = () => { if (!submitting) { activePtrId = null; activeStroke = null; strokes = []; error = ''; } };

  async function handleSubmit(): Promise<void> {
    if (submitting || strokes.length === 0) return;
    const check = validateStrokes(strokes);
    if (!check.ok) { error = check.reason || 'Drawing could not be saved.'; return; }
    error = ''; submitting = true; saveRegion(region);
    try {
      const result = await onSubmitDrawing({ glyphId: glyphMeta.id, strokes, region });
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
        <span class="quick-draw-char">{glyphMeta.char}</span>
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

      <div bind:this={padEl} class="canvas-frame quick-draw-pad">
        <canvas
          bind:this={canvasEl} class="quick-draw-canvas" aria-label={glyphMeta.char}
          onpointerdown={onPointerDown} onpointermove={onPointerMove} onpointerup={finishStroke}
          onpointercancel={finishStroke} onlostpointercapture={finishStroke} oncontextmenu={(e) => e.preventDefault()}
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
      </div>

      <button type="button" class="cta-pill quick-draw-submit" disabled={strokes.length === 0 || submitting} onclick={handleSubmit}>
        <Icon name={submitting ? 'loader-2' : 'check'} size={15} class={submitting ? 'quick-draw-spin' : ''} />
        <span>{submitting ? t(dict, 'saving') : t(dict, submitLabelKey)}</span>
      </button>
    </div>
  </div>
</div>
