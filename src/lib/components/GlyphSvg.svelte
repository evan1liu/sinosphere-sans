<script module lang="ts">
  export { orderStepColor } from '$lib/domain/strokePath';
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { strokeLength } from '$lib/domain/strokeGeometry';
  import {
    emBoxOpticalStrokeScale, projectStrokesToEmBox, resolveGlyphEmBox, type EmBox,
  } from '$lib/domain/glyphBox';
  import { adaptiveStrokeWidth, orderStepColor, pointsToSmoothPath, STROKE_WIDTH } from '$lib/domain/strokePath';
  import { isIntricateHistoricalGlyph } from '$lib/domain/catalogRanges';
  import { ensureExtFontLoaded, extFontSliceSlug } from '$lib/domain/tofuGuard';
  import {
    computeGhostOpticalFit, computeStrokeCardViewBox, invalidateGhostOpticalCache,
    measureGhostOpticalFit, resolveGhostFontFamily,
  } from '$lib/utils/ghostOpticalFit';
  import type { Stroke } from '$lib/types';

  interface Props {
    strokes?: Stroke[];
    order?: number[] | null;
    size?: string | number;
    viewBox?: string;
    strokeWidth?: number;
    expectedStrokeCount?: number | null;
    color?: string;
    activeColor?: string;
    colorByOrder?: boolean;
    darkMode?: boolean;
    showUpcomingGhost?: boolean;
    showNumbers?: boolean;
    visibleCount?: number | null;
    activeStep?: number;
    activeDurationSec?: number;
    animateWave?: boolean;
    waveOffsetSec?: number;
    showGrid?: 'none' | 'tian' | 'mi';
    showInnerFrame?: boolean;
    ghostChar?: string;
    showGhost?: boolean;
    highContrastGhost?: boolean;
    autoFit?: boolean;
    glyphId?: string | null;
    crowdRawBbox?: EmBox | null;
    k1Count?: number;
    class?: string;
  }

  let {
    strokes = [],
    order = null,
    size = '100%',
    viewBox = '0 0 1000 1000',
    strokeWidth = STROKE_WIDTH.STANDARD,
    expectedStrokeCount = null,
    color = 'var(--glyph-ink, #161614)',
    activeColor = 'var(--seal, #b8372c)',
    colorByOrder = false,
    darkMode = false,
    showUpcomingGhost = true,
    showNumbers = false,
    visibleCount = null,
    activeStep = -1,
    activeDurationSec = 0.45,
    animateWave = false,
    waveOffsetSec = 0,
    showGrid = 'none',
    showInnerFrame = false,
    ghostChar = '',
    showGhost = true,
    highContrastGhost = undefined,
    autoFit = false,
    glyphId = null,
    crowdRawBbox = null,
    k1Count = 0,
    class: className = '',
  }: Props = $props();

  const resolvedEmBox = $derived(
    glyphId ? resolveGlyphEmBox(glyphId, crowdRawBbox, k1Count) : null
  );
  const displayStrokes = $derived(
    resolvedEmBox && strokes && strokes.length > 0 ? projectStrokesToEmBox(strokes, resolvedEmBox) : strokes
  );

  const orderedStrokes = $derived.by(() => {
    if (!displayStrokes || displayStrokes.length === 0) return [];
    const seq = Array.isArray(order) && order.length === displayStrokes.length ? order : displayStrokes.map((_, i) => i);
    let cumMs = 0;
    const out: Array<{
      canonicalIdx: number;
      stepIdx: number;
      pts: Stroke;
      d: string;
      len: number;
      durSec: number;
      delaySec: number;
    }> = [];
    seq.forEach((canonicalIdx, stepIdx) => {
      const pts = displayStrokes[canonicalIdx];
      if (!pts || pts.length === 0) return;
      const rawLen = strokeLength(pts);
      const durMs = Math.round(Math.max(155, Math.min(460, 140 + (rawLen / 1000) * 340)));
      const delayMs = cumMs;
      cumMs += durMs + 95;
      out.push({
        canonicalIdx,
        stepIdx,
        pts,
        d: pointsToSmoothPath(pts),
        len: Math.max(20, Math.round(rawLen + 20)),
        durSec: durMs / 1000,
        delaySec: delayMs / 1000,
      });
    });
    return out;
  });

  let mounted = $state(false);
  let extGhostRev = $state(0);
  onMount(() => { mounted = true; });

  const ghostFontFamily = $derived(ghostChar ? resolveGhostFontFamily(ghostChar) : '');
  const useHighContrastGhost = $derived(
    highContrastGhost ?? (ghostChar ? isIntricateHistoricalGlyph({ char: ghostChar }) : false)
  );
  const ghostFit = $derived.by(() => {
    void extGhostRev;
    if (!ghostChar) return null;
    return mounted ? measureGhostOpticalFit(ghostChar, ghostFontFamily) : computeGhostOpticalFit(null);
  });

  const densityStrokeCount = $derived(
    Math.max(
      orderedStrokes.length,
      typeof expectedStrokeCount === 'number' && Number.isFinite(expectedStrokeCount) && expectedStrokeCount > 0
        ? expectedStrokeCount
        : 0,
      ghostFit?.estimatedStrokeCount ?? 0
    )
  );
  const effectiveStrokeWidth = $derived(
    adaptiveStrokeWidth(strokeWidth, densityStrokeCount) * emBoxOpticalStrokeScale(resolvedEmBox)
  );
  const badgeScale = $derived(strokeWidth > 0 ? Math.min(1, Math.max(0.55, effectiveStrokeWidth / strokeWidth)) : 1);
  const maxVisible = $derived(visibleCount === null ? orderedStrokes.length : visibleCount);
  const resolvedViewBox = $derived(
    resolvedEmBox
      ? (autoFit && showGrid === 'none' && viewBox === '0 0 1000 1000' ? '80 80 840 840' : viewBox)
      : autoFit && showGrid === 'none' && orderedStrokes.length > 0
        ? computeStrokeCardViewBox(displayStrokes, effectiveStrokeWidth)
        : viewBox
  );

  $effect(() => {
    const ch = ghostChar;
    if (!ch || !extFontSliceSlug(ch.codePointAt(0) ?? 0)) return;
    let cancelled = false;
    void ensureExtFontLoaded(ch).then((ok) => {
      if (ok && !cancelled) {
        invalidateGhostOpticalCache(ch);
        extGhostRev += 1;
      }
    });
    return () => {
      cancelled = true;
    };
  });
</script>

<svg
  viewBox={resolvedViewBox}
  width={size}
  height={size}
  class={className}
  aria-hidden="true"
  style="display: block; overflow: visible;"
>
  {#if showGrid !== 'none'}
    <g stroke="var(--grid-line, #d7d1c4)" stroke-width="4" fill="none">
      <rect x="20" y="20" width="960" height="960" stroke="var(--grid-frame, #c8c0b1)" stroke-width="6" />
      <line x1="500" y1="20" x2="500" y2="980" stroke-dasharray="16 14" />
      <line x1="20" y1="500" x2="980" y2="500" stroke-dasharray="16 14" />
      {#if showGrid === 'mi'}
        <line x1="20" y1="20" x2="980" y2="980" stroke-dasharray="12 16" stroke="var(--grid-diag, #e2dcd0)" />
        <line x1="980" y1="20" x2="20" y2="980" stroke-dasharray="12 16" stroke="var(--grid-diag, #e2dcd0)" />
      {/if}
    </g>
  {/if}

  {#if showInnerFrame}
    <rect
      x="115"
      y="115"
      width="770"
      height="770"
      class="pad-inner-frame"
      fill="none"
      stroke="var(--grid-inner, rgba(140, 125, 105, 0.22))"
      stroke-width="2"
    />
  {/if}

  {#if ghostChar && ghostFit && showGhost}
    {#key `${ghostChar}-${extGhostRev}`}
      <text
        x={Math.round(ghostFit.drawXRatio * 10000) / 10}
        y={Math.round(ghostFit.drawYRatio * 10000) / 10}
        class={useHighContrastGhost ? 'canvas-ghost-char is-high-contrast' : 'canvas-ghost-char'}
        style={`font-family:${ghostFontFamily};font-size:${Math.round(ghostFit.fontSizeRatio * 1000)}px;dominant-baseline:${ghostFit.measured ? 'alphabetic' : 'central'};`}
      >{ghostChar}</text>
    {/key}
  {/if}

  {#each orderedStrokes as s (s.canonicalIdx)}
    {#if s.stepIdx >= maxVisible}
      {#if showUpcomingGhost}
        <path
          d={s.d}
          fill="none"
          stroke="var(--glyph-ghost, #ddd7cb)"
          stroke-width={effectiveStrokeWidth * 0.72}
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      {/if}
    {:else}
      {const isActive = $derived(activeStep === s.stepIdx)}
      {const strokeColor = $derived(isActive
        ? activeColor
        : colorByOrder
          ? orderStepColor(s.stepIdx, orderedStrokes.length, darkMode)
          : color)}
      {const animStyle = $derived(animateWave
        ? `--dash-len:${s.len};--dash-dur:${s.durSec.toFixed(2)}s;--dash-delay:${(waveOffsetSec + s.delaySec).toFixed(2)}s;`
        : isActive
          ? `--dash-len:${s.len};--dash-dur:${activeDurationSec}s;--dash-delay:0s;`
          : undefined)}
      <g>
        <path
          d={s.d}
          fill="none"
          stroke={strokeColor}
          stroke-width={isActive ? effectiveStrokeWidth * 1.18 : effectiveStrokeWidth}
          stroke-linecap="round"
          stroke-linejoin="round"
          class={animateWave || isActive ? 'animated-stroke-path' : undefined}
          style={animStyle}
        />
        {#if showNumbers && s.pts[0]}
          <g transform={`translate(${s.pts[0][0]}, ${s.pts[0][1]})`}>
            <circle
              r={(isActive ? 34 : 26) * badgeScale}
              fill={isActive ? 'var(--seal, #b8372c)' : 'var(--badge-bg, #ffffff)'}
              stroke={isActive ? 'var(--seal, #b8372c)' : strokeColor}
              stroke-width={6 * badgeScale}
            />
            <text
              x="0"
              y="2"
              text-anchor="middle"
              dominant-baseline="central"
              fill={isActive ? '#ffffff' : strokeColor}
              font-size={Math.round((isActive ? 34 : 28) * badgeScale)}
              font-weight="700"
              font-family="JetBrains Mono, monospace"
            >
              {s.stepIdx + 1}
            </text>
          </g>
        {/if}
      </g>
    {/if}
  {/each}
</svg>
