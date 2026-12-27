<script lang="ts">
  import type { PersonalFontPreviewGlyph } from '$lib/domain/personalFontTypes';
  import { adaptiveStrokeWidth, pointsToSmoothPath, STROKE_WIDTH } from '$lib/domain/strokePath';
  import { t } from '$lib/i18n';
  import { getAppState } from '$lib/state/appState.svelte';
  import type { Stroke } from '$lib/types';

  interface Props {
    glyphs: PersonalFontPreviewGlyph[];
    loading?: boolean;
    showCompare?: boolean;
    onToggleCompare?: (next: boolean) => void;
    onSelectChar?: (char: string) => void;
    emptyMessage?: string;
  }

  let {
    glyphs,
    loading = false,
    showCompare = false,
    onToggleCompare,
    onSelectChar,
    emptyMessage = '',
  }: Props = $props();

  const appState = getAppState();
  let internalCompare = $state(false);
  const compareActive = $derived(onToggleCompare ? showCompare : internalCompare);

  function toggleCompare(): void {
    const next = !compareActive;
    if (onToggleCompare) onToggleCompare(next);
    else internalCompare = next;
  }

  function strokeWidthFor(strokes: Stroke[], strokeIdx: number, weights?: number[]): number {
    const base = adaptiveStrokeWidth(STROKE_WIDTH.STANDARD, strokes.length);
    const rawW = weights?.[strokeIdx];
    const mult = typeof rawW === 'number' && Number.isFinite(rawW) ? Math.max(0.68, Math.min(1.38, rawW)) : 1;
    return Math.round(base * mult * 10) / 10;
  }

  function canonicalWidthFor(strokes: Stroke[]): number {
    return Math.round(adaptiveStrokeWidth(STROKE_WIDTH.STANDARD * 0.92, strokes.length) * 10) / 10;
  }

  function handleGlyphClick(g: PersonalFontPreviewGlyph): void {
    const glyphId = g.codepoint > 0 ? `U+${g.codepoint.toString(16).toUpperCase().padStart(4, '0')}` : null;
    appState.openCharModal(g.char, glyphId);
  }
</script>

<section class="pf-preview" aria-label={t(appState.dict, 'myFontYourStyle')}>
  <div class="pf-preview-bar">
    <span class="pf-preview-heading">{t(appState.dict, 'myFontYourStyle')}</span>
    <div class="pf-preview-controls">
      {#if loading}
        <span class="pf-preview-syncing" aria-live="polite">
          <span class="pf-pulse-dot" aria-hidden="true"></span>
        </span>
      {/if}
      <button
        type="button"
        class="pf-compare-btn {compareActive ? 'is-active' : ''}"
        aria-pressed={compareActive}
        onclick={toggleCompare}
      >
        <span>{t(appState.dict, 'myFontCompareCanonical')}</span>
      </button>
    </div>
  </div>

  <div class="pf-paper {compareActive ? 'is-comparing' : ''} {loading && glyphs.length > 0 ? 'is-updating' : ''}">
    {#if glyphs.length === 0}
      <div class="pf-empty">
        {#if emptyMessage}
          <p>{emptyMessage}</p>
        {/if}
      </div>
    {:else}
      <div class="pf-flow">
        {#each glyphs as g, idx (`${idx}-${g.codepoint}`)}
          {#if g.char === '\n'}
            <div class="pf-line-break" aria-hidden="true"></div>
          {:else if g.strokes.length > 0}
            <button
              type="button"
              class="pf-glyph-cell {compareActive ? 'is-pair' : ''}"
              aria-label={g.char}
              title={g.char}
              onclick={() => handleGlyphClick(g)}
            >
              <span class="pf-glyph-frame">
                <svg viewBox="0 0 1000 1000" class="pf-glyph-svg" aria-hidden="true">
                  {#each g.strokes as pts, sIdx (sIdx)}
                    {const d = $derived(pointsToSmoothPath(pts))}
                    {#if d}
                      <path
                        {d}
                        fill="none"
                        stroke="var(--glyph-ink, #161614)"
                        stroke-width={strokeWidthFor(g.strokes, sIdx, g.strokeWeights)}
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      />
                    {/if}
                  {/each}
                </svg>
                {#if g.isUserReference}
                  <span class="pf-user-dot" aria-hidden="true"></span>
                {/if}
              </span>

              {#if compareActive}
                <span class="pf-glyph-divider" aria-hidden="true"></span>
                <span class="pf-glyph-frame pf-glyph-canonical">
                  {#if g.canonicalStrokes && g.canonicalStrokes.length > 0}
                    <svg viewBox="0 0 1000 1000" class="pf-glyph-svg" aria-hidden="true">
                      {#each g.canonicalStrokes as pts, cIdx (cIdx)}
                        {const d = $derived(pointsToSmoothPath(pts))}
                        {#if d}
                          <path
                            {d}
                            fill="none"
                            stroke="var(--ink-muted, #847e73)"
                            stroke-width={canonicalWidthFor(g.canonicalStrokes)}
                            stroke-linecap="round"
                            stroke-linejoin="round"
                          />
                        {/if}
                      {/each}
                    </svg>
                  {:else}
                    <span class="pf-canonical-fallback">{g.char}</span>
                  {/if}
                </span>
              {/if}
            </button>
          {:else if /^\s+$/.test(g.char)}
            <span class="pf-space" aria-hidden="true"></span>
          {:else}
            <span class="pf-literal {compareActive ? 'is-pair' : ''}" aria-label={g.char}>
              <span class="pf-literal-char">{g.char}</span>
              {#if compareActive}
                <span class="pf-glyph-divider" aria-hidden="true"></span>
                <span class="pf-literal-char pf-literal-muted">{g.char}</span>
              {/if}
            </span>
          {/if}
        {/each}
      </div>
    {/if}
  </div>
</section>

<style>
  .pf-preview {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .pf-preview-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 30px;
  }

  .pf-preview-heading {
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--ink-muted);
  }

  .pf-preview-controls {
    display: inline-flex;
    align-items: center;
    gap: 10px;
  }

  .pf-preview-syncing {
    display: inline-flex;
    align-items: center;
  }

  .pf-pulse-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--seal);
    animation: pf-pulse 1.1s ease-in-out infinite;
  }

  @keyframes pf-pulse {
    0%, 100% { opacity: 0.3; transform: scale(0.9); }
    50% { opacity: 1; transform: scale(1.1); }
  }

  .pf-compare-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 11px;
    border-radius: 999px;
    border: 1px solid var(--hairline-strong);
    background: var(--surface);
    color: var(--ink-soft);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
  }

  .pf-compare-btn:hover {
    background: var(--surface-hover);
    color: var(--ink);
  }

  .pf-compare-btn.is-active {
    background: var(--pill-active-bg);
    border-color: var(--pill-active-border);
    color: var(--pill-active-ink);
  }

  .pf-paper {
    min-height: 176px;
    padding: 22px 20px;
    background: var(--canvas-bg);
    border: 1px solid var(--hairline);
    border-radius: var(--radius-md);
    transition: opacity 0.18s ease;
  }

  .pf-paper.is-updating {
    opacity: 0.72;
  }

  .pf-empty {
    min-height: 130px;
    display: flex;
    align-items: center;
    justify-content: center;
    text-align: center;
    padding: 16px;
  }

  .pf-empty p {
    margin: 0;
    max-width: 36ch;
    font-size: 13.5px;
    color: var(--ink-muted);
    line-height: 1.55;
    text-wrap: balance;
  }

  .pf-flow {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 10px 4px;
  }

  .pf-paper.is-comparing .pf-flow {
    gap: 14px 8px;
  }

  .pf-line-break {
    flex-basis: 100%;
    height: 4px;
  }

  .pf-space {
    display: inline-block;
    width: 18px;
    height: 52px;
    flex-shrink: 0;
  }

  .pf-glyph-cell {
    position: relative;
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 3px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    background: transparent;
    cursor: pointer;
    transition: background 0.14s ease, border-color 0.14s ease, transform 0.12s ease;
  }

  .pf-glyph-cell:hover {
    background: var(--surface-hover);
    border-color: var(--hairline);
  }

  .pf-glyph-cell:active {
    transform: scale(0.97);
  }

  .pf-glyph-cell.is-pair {
    padding: 5px;
    background: var(--surface);
    border-color: var(--hairline);
  }

  .pf-glyph-cell.is-pair:hover {
    border-color: var(--hairline-strong);
    background: var(--surface-alt);
  }

  .pf-glyph-frame {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 52px;
    height: 52px;
  }

  .pf-glyph-svg {
    display: block;
    width: 100%;
    height: 100%;
    overflow: visible;
  }

  .pf-user-dot {
    position: absolute;
    top: 2px;
    right: 2px;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--seal);
    opacity: 0.78;
  }

  .pf-glyph-divider {
    width: 100%;
    height: 1px;
    margin: 4px 0;
    background: var(--hairline);
  }

  .pf-glyph-canonical {
    opacity: 0.78;
  }

  .pf-canonical-fallback {
    font-family: var(--font-cjk);
    font-size: 32px;
    line-height: 1;
    color: var(--ink-muted);
  }

  .pf-literal {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 3px 2px;
  }

  .pf-literal.is-pair {
    padding: 5px 4px;
  }

  .pf-literal-char {
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 24px;
    height: 52px;
    font-family: var(--font-cjk);
    font-size: 30px;
    line-height: 1;
    color: var(--ink-soft);
  }

  .pf-literal-muted {
    color: var(--ink-muted);
    opacity: 0.72;
  }

  @media (max-width: 560px) {
    .pf-paper {
      padding: 16px 14px;
    }

    .pf-glyph-frame {
      width: 44px;
      height: 44px;
    }

    .pf-literal-char {
      height: 44px;
      font-size: 26px;
    }
  }
</style>
