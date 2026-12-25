<script lang="ts">
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { trackEvent } from '$lib/utils/telemetry';
  import { t, type Dict } from '$lib/i18n';
  import type { GlyphMeta, LangCode, Point, Stroke } from '$lib/types';
  import GlyphSvg from './GlyphSvg.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    lang: LangCode;
    dict: Dict;
    glyph: GlyphMeta;
    stepIdx: number;
    totalSteps: number;
    strokes: Stroke[];
    onStrokesChange: (next: Stroke[]) => void;
    onBack: () => void;
    onNext: () => void;
    onClose: () => void;
  }

  let { lang, dict, glyph, stepIdx, totalSteps, strokes, onStrokesChange, onBack, onNext, onClose }: Props = $props();

  let canvasEl = $state<HTMLDivElement | null>(null);
  let activeStroke = $state<Stroke | null>(null);
  let drawing = false;
  let reportedPointer = false;
  const previewStrokes = $derived(activeStroke ? [...strokes, activeStroke] : strokes);

  const toBoxPoint = (e: PointerEvent): Point => {
    const rect = canvasEl!.getBoundingClientRect();
    return [
      Math.round(Math.max(0, Math.min(1000, ((e.clientX - rect.left) / rect.width) * 1000)) * 10) / 10,
      Math.round(Math.max(0, Math.min(1000, ((e.clientY - rect.top) / rect.height) * 1000)) * 10) / 10,
    ];
  };

  function handlePointerDown(e: PointerEvent): void {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    window.getSelection?.()?.removeAllRanges?.();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (!reportedPointer) {
      reportedPointer = true;
      trackEvent('drawing_input', { dim: 'session', ptr: e.pointerType || 'unknown', lang });
    }
    drawing = true;
    activeStroke = [toBoxPoint(e)];
  }

  function handlePointerMove(e: PointerEvent): void {
    if (!drawing) return;
    e.preventDefault();
    const pt = toBoxPoint(e);
    if (!activeStroke?.length) { activeStroke = [pt]; return; }
    const last = activeStroke[activeStroke.length - 1];
    if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) < 6) return;
    activeStroke = [...activeStroke, pt];
  }

  function handlePointerUp(e: PointerEvent): void {
    if (!drawing) return;
    e.preventDefault();
    drawing = false;
    const finished = activeStroke;
    activeStroke = null;
    if (finished?.length) onStrokesChange([...strokes, finished]);
  }
</script>

<div class="session-progress-bar" aria-hidden="true">
  <div class="session-progress-fill" style="width:{((stepIdx + 1) / totalSteps) * 100}%;"></div>
</div>

<div class="modal-header" style="padding:12px 16px;">
  <span class="session-step-badge">{stepIdx + 1} / {totalSteps}</span>
  <div style="display:flex;align-items:center;gap:8px;">
    <span style="font-size:13px;letter-spacing:0.5px;">{glyph.flags}</span>
    <span style="font-family:var(--font-cjk);font-size:26px;font-weight:600;line-height:1;">{glyph.char}</span>
  </div>
  <button type="button" class="menu-trigger" onclick={onClose} aria-label={t(dict, 'close')}>
    <Icon name="x" size={20} />
  </button>
</div>

<div class="modal-body" style="display:flex;flex-direction:column;align-items:center;gap:16px;padding:18px 16px 22px;">
  <div
    bind:this={canvasEl}
    class="canvas-frame"
    id="session-draw-canvas"
    role="application"
    aria-label={glyph.char}
    style="max-width:360px;"
    onpointerdown={handlePointerDown}
    onpointermove={handlePointerMove}
    onpointerup={handlePointerUp}
    onpointercancel={handlePointerUp}
    oncontextmenu={(e) => e.preventDefault()}
  >
    <GlyphSvg
      strokes={previewStrokes}
      expectedStrokeCount={glyph.expectedStrokeCount ?? null}
      strokeWidth={STROKE_WIDTH.STANDARD}
      colorByOrder
      showGrid="tian"
      ghostChar={glyph.char}
      class="canvas-ink-svg"
    />
  </div>

  <div style="display:flex;gap:8px;width:min(360px, 100%);">
    <button type="button" class="btn-ghost" id="session-undo-btn" style="flex:1;padding:8px 12px;" disabled={strokes.length === 0} onclick={() => onStrokesChange(strokes.slice(0, -1))}>
      <Icon name="undo-2" size={14} /><span>{t(dict, 'undo')}</span>
    </button>
    <button type="button" class="btn-ghost" id="session-clear-btn" style="flex:1;padding:8px 12px;" disabled={strokes.length === 0} onclick={() => { activeStroke = null; onStrokesChange([]); }}>
      <Icon name="trash-2" size={14} /><span>{t(dict, 'clear')}</span>
    </button>
  </div>

  <div style="display:flex;gap:8px;width:min(360px, 100%);">
    {#if stepIdx > 0}
      <button type="button" class="btn-ghost" id="session-back-btn" style="padding:12px 16px;border-radius:999px;font-size:15px;" onclick={onBack}>
        <Icon name="arrow-left" size={16} /><span>{t(dict, 'back')}</span>
      </button>
    {/if}
    <button type="button" class="btn-start-drawing" id="session-next-btn" style="flex:1;width:auto;padding:13px 22px;font-size:16px;" disabled={strokes.length === 0} onclick={onNext}>
      <span>{stepIdx + 1 >= totalSteps ? t(dict, 'seeMyResults') : t(dict, 'next')}</span>
      <Icon name="arrow-right" size={17} />
    </button>
  </div>
</div>
