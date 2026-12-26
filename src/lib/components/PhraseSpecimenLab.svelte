<script lang="ts">
  import type { EmpiricalKerningEntry, PhraseAnalysis, PhraseOcrSubsequence } from '$lib/domain/phraseAnalysis';
  import type { PhraseRecentItem } from '$lib/utils/phraseApi';
  import { buildRowALayout, buildRowBLayout } from '$lib/utils/phraseLabSvg';
  import { REGION_FLAG_MAP } from '$lib/constants';
  import { t, type Dict } from '$lib/i18n';
  import type { AtlasEntry, GlyphMeta, Stroke } from '$lib/types';
  import PhraseCrowdGallery from './PhraseCrowdGallery.svelte';
  import Icon from './Icon.svelte';

  export interface ActivePhraseSpecimen {
    id: string;
    phrase: string;
    dir: 'h' | 'v';
    strokes: Stroke[];
    gapsMs: number[];
    analysis: PhraseAnalysis;
    isLiveUser: boolean;
    displayName?: string;
    region?: string;
  }

  interface Props {
    dict: Dict;
    phrase: string;
    dir: 'h' | 'v';
    activeSpecimen: ActivePhraseSpecimen | null;
    recentItems: PhraseRecentItem[];
    kerningPairs: EmpiricalKerningEntry[];
    singleCharAtlas: Record<string, AtlasEntry>;
    singleCharMeta: Record<string, GlyphMeta>;
    onSelectRecent: (item: PhraseRecentItem) => void;
    onWriteNow: () => void;
  }

  let {
    dict, phrase, dir, activeSpecimen, recentItems, kerningPairs, singleCharAtlas, singleCharMeta,
    onSelectRecent, onWriteNow,
  }: Props = $props();

  let overlayMode = $state<'calipers' | 'boxes'>('calipers');
  let activeSpan = $state<{ start: number; end: number } | null>(null);

  const specimenPhrase = $derived(activeSpecimen?.phrase || phrase);
  const specimenDir = $derived(activeSpecimen?.dir || dir);
  const specimenFlag = $derived(REGION_FLAG_MAP[activeSpecimen?.region || ''] || '');
  const analysis = $derived(activeSpecimen?.analysis ?? null);
  const strokes = $derived(activeSpecimen?.strokes ?? []);
  const gapsMs = $derived(activeSpecimen?.gapsMs ?? []);

  const rowA = $derived(buildRowALayout(specimenPhrase, specimenDir, analysis, strokes, singleCharAtlas, singleCharMeta));
  const rowB = $derived(buildRowBLayout(strokes, analysis));
  const breakSet = $derived(new Set(analysis?.breakIndices ?? []));
  const strokeToCluster = $derived.by(() => {
    const map = new Map<number, number>();
    for (const c of analysis?.clusters ?? []) {
      for (let i = c.strokeStart; i < c.strokeEnd; i++) map.set(i, c.index);
    }
    return map;
  });
  const gapBars = $derived.by(() => {
    const raw = gapsMs.slice(1);
    const maxGap = Math.max(240, ...raw, analysis?.thresholdMs ?? 210);
    return raw.map((ms, i) => ({
      strokeIdx: i + 1, ms, pctH: Math.max(8, Math.min(100, Math.round((ms / maxGap) * 100))),
      isInter: breakSet.has(i + 1), clusterIdx: strokeToCluster.get(i + 1) ?? 0,
    }));
  });

  const isClusterHighlighted = (idx: number): boolean =>
    activeSpan !== null && idx >= activeSpan.start && idx < activeSpan.end;

  const isSameSpan = (start: number, end: number): boolean =>
    activeSpan !== null && activeSpan.start === start && activeSpan.end === end;

  function toggleSpan(start: number, end: number): void {
    activeSpan = isSameSpan(start, end) ? null : { start, end };
  }

  const selectedCluster = $derived(
    activeSpan && activeSpan.end - activeSpan.start === 1 && analysis?.clusters[activeSpan.start]
      ? analysis.clusters[activeSpan.start]
      : null
  );

  const selectedSubsequence = $derived<PhraseOcrSubsequence | null>(
    activeSpan && activeSpan.end - activeSpan.start > 1
      ? (analysis?.ocrSubsequences || []).find(
          (s) => s.charStart === activeSpan!.start && s.charEnd === activeSpan!.end
        ) ?? null
      : null
  );

  const activeSpanBox = $derived.by(() => {
    if (!activeSpan || activeSpan.end - activeSpan.start <= 1) return null;
    const cols = rowB.clusters.filter((c) => c.idx >= activeSpan!.start && c.idx < activeSpan!.end);
    if (cols.length < 2) return null;
    const x0 = Math.min(...cols.map((c) => c.x));
    const y0 = Math.min(...cols.map((c) => c.y));
    const x1 = Math.max(...cols.map((c) => c.x + c.w));
    const y1 = Math.max(...cols.map((c) => c.y + c.h));
    return { x: x0 - 5, y: y0 - 5, w: x1 - x0 + 10, h: y1 - y0 + 10 };
  });
</script>

<div class="phrase-lab">
  <section class="phrase-specimen-plate" aria-label={t(dict, 'phrasesTabLab')}>
    <div class="phrase-plate-head">
      <div class="phrase-plate-title-group">
        {#if specimenFlag}<span class="phrase-flags" aria-hidden="true">{specimenFlag}</span>{/if}
        <span class="phrase-plate-phrase">{specimenPhrase}</span>
        <span class="phrase-plate-source">
          {specimenDir === 'v' ? '↓' : '→'} {specimenDir === 'v' ? t(dict, 'phraseDirV') : t(dict, 'phraseDirH')}
        </span>
        {#if activeSpecimen}
          <span class="phrase-plate-source">
            {activeSpecimen.isLiveUser ? t(dict, 'phraseLiveCapture') : (activeSpecimen.displayName || t(dict, 'phraseCrowdCapture'))}
          </span>
        {/if}
      </div>
      {#if activeSpecimen}
        <div class="phrase-plate-toggles" role="group">
          <button type="button" class="phrase-plate-toggle {overlayMode === 'calipers' ? 'active' : ''}" onclick={() => (overlayMode = 'calipers')}>
            {t(dict, 'phraseOverlayCalipers')}
          </button>
          <button type="button" class="phrase-plate-toggle {overlayMode === 'boxes' ? 'active' : ''}" onclick={() => (overlayMode = 'boxes')}>
            {t(dict, 'phraseOverlayBoxes')}
          </button>
        </div>
      {/if}
    </div>

    <div class="phrase-compare-row">
      <div class="phrase-row-head">
        <span class="phrase-row-label">{t(dict, 'phraseRowA')}</span>
        <span class="phrase-row-note">{t(dict, 'phraseRowANote')}</span>
      </div>
      <div class="phrase-svg-stage">
        <svg viewBox={rowA.viewBox} role="img" aria-label={t(dict, 'phraseRowA')}>
          {#each rowA.cells as cell (cell.idx)}
            {const isHl = $derived(isClusterHighlighted(cell.idx))}
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
            <g class="phrase-cluster-hit" opacity={activeSpan === null || isHl ? 1 : 0.35}
              onmouseenter={() => (activeSpan = { start: cell.idx, end: cell.idx + 1 })} onmouseleave={() => (activeSpan = null)}
              onclick={() => toggleSpan(cell.idx, cell.idx + 1)}>
              <rect x={cell.x} y={cell.y} width={cell.size} height={cell.size} rx="4" fill="rgba(255,255,255,0.025)"
                stroke={isHl ? '#ef6a5d' : 'rgba(241,231,211,0.2)'} stroke-width={isHl ? 1.5 : 0.9} stroke-dasharray="3 3" />
              {#each cell.paths as d, pIdx (pIdx)}
                <path {d} fill="none" stroke={isHl ? '#ef6a5d' : '#f1e7d3'} stroke-width={rowA.strokeWidth} stroke-linecap="round" stroke-linejoin="round" />
              {/each}
              {#if cell.paths.length === 0}
                <text x={cell.x + cell.size * 0.5} y={cell.y + cell.size * 0.56} text-anchor="middle" fill="rgba(241,231,211,0.35)" font-size={cell.size * 0.52}>{cell.char}</text>
              {/if}
            </g>
          {/each}
        </svg>
      </div>
    </div>

    <div class="phrase-compare-row">
      <div class="phrase-row-head">
        <span class="phrase-row-label">{t(dict, 'phraseRowB')}</span>
        <span class="phrase-row-note">{t(dict, 'phraseRowBNote')}</span>
      </div>
      {#if activeSpecimen && rowB.strokes.length > 0}
        <div class="phrase-svg-stage">
          <svg viewBox={rowB.viewBox} role="img" aria-label={t(dict, 'phraseRowB')}>
            {#each rowB.strokes as st (st.idx)}
              {const isHl = $derived(isClusterHighlighted(st.clusterIdx))}
              <path d={st.d} fill="none" stroke={isHl ? '#ef6a5d' : '#f7f0e0'} stroke-width={rowB.strokeWidth}
                opacity={activeSpan === null || isHl ? 1 : 0.25} stroke-linecap="round" stroke-linejoin="round" />
            {/each}
            {#if activeSpanBox}
              <rect x={activeSpanBox.x} y={activeSpanBox.y} width={activeSpanBox.w} height={activeSpanBox.h} rx="6"
                fill="rgba(239,106,93,0.08)" stroke="#ef6a5d" stroke-width="1.5" />
            {/if}
            {#if overlayMode === 'calipers'}
              {#each rowB.calipers as cal (cal.fromIdx)}
                {#if cal.label}
                  <line x1={cal.x1} y1={cal.y1} x2={cal.x2} y2={cal.y2} stroke="#ef6a5d" stroke-width="1.2" />
                  <circle cx={cal.x1} cy={cal.y1} r="2.2" fill="#ef6a5d" />
                  <circle cx={cal.x2} cy={cal.y2} r="2.2" fill="#ef6a5d" />
                  <text x={cal.mx} y={cal.my} text-anchor="middle" fill="#ef6a5d" font-size="10.5" font-family="var(--font-mono)">{cal.label}</text>
                {/if}
              {/each}
            {/if}
            {#each rowB.clusters as cl (cl.idx)}
              {const isHl = $derived(isClusterHighlighted(cl.idx))}
              <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
              <g class="phrase-cluster-hit" onmouseenter={() => (activeSpan = { start: cl.idx, end: cl.idx + 1 })} onmouseleave={() => (activeSpan = null)}
                onclick={() => toggleSpan(cl.idx, cl.idx + 1)}>
                <rect x={cl.x - 3} y={cl.y - 3} width={cl.w + 6} height={cl.h + 6} rx="4" fill="transparent"
                  stroke={overlayMode === 'boxes' || (isHl && !activeSpanBox) ? (isHl ? '#ef6a5d' : 'rgba(241,231,211,0.34)') : 'transparent'}
                  stroke-width={isHl ? 1.5 : 1} stroke-dasharray={isHl ? undefined : '3 3'} />
                {#if overlayMode === 'boxes' || isHl}
                  <text x={cl.x + cl.w * 0.5} y={cl.y + cl.h + 15} text-anchor="middle" fill={isHl ? '#ef6a5d' : '#c9beac'} font-size="10.5" font-family="var(--font-mono)">
                    {cl.char} {Math.round(cl.relScale * 100)}%
                  </text>
                {/if}
              </g>
            {/each}
          </svg>
        </div>
      {:else}
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:18px;border-radius:var(--radius-md);background:rgba(255,255,255,0.03);border:1px dashed rgba(241,231,211,0.18);">
          <span style="font-size:13px;color:#c9beac;">{t(dict, 'phraseRecentEmpty')}</span>
          <button type="button" class="btn-seal" onclick={onWriteNow}>
            <Icon name="pen-tool" size={14} /><span>{t(dict, 'phraseWriteOnPad')}</span>
          </button>
        </div>
      {/if}
    </div>

    {#if analysis}
      <div class="phrase-metrics-grid">
        <div class="phrase-metric-card">
          <div class="phrase-metric-val is-accent">{analysis.kerningPct > 0 ? '+' : ''}{analysis.kerningPct}%</div>
          <div class="phrase-metric-label">{t(dict, 'phraseMetricKerning')}</div>
        </div>
        <div class="phrase-metric-card">
          <div class="phrase-metric-val">{analysis.baselineDeg.toFixed(1)}°</div>
          <div class="phrase-metric-label">{t(dict, 'phraseMetricBaseline')}</div>
        </div>
        <div class="phrase-metric-card">
          <div class="phrase-metric-val">{analysis.meanInterMs} ms</div>
          <div class="phrase-metric-label">{t(dict, 'phraseMetricPause')}</div>
        </div>
        <div class="phrase-metric-card">
          <div class="phrase-metric-val">{analysis.effectiveHz > 0 ? `${analysis.effectiveHz} Hz` : '—'}</div>
          <div class="phrase-metric-label">{t(dict, 'phraseMetricHz')}</div>
        </div>
      </div>
    {/if}
  </section>

  {#if analysis && (analysis.clusters.length > 0 || (analysis.ocrSubsequences?.length ?? 0) > 0)}
    <section class="phrase-lab-card">
      <div>
        <h2 class="phrase-card-title">{t(dict, 'phraseOcrSpansTitle')}</h2>
        <p class="phrase-card-caption">{t(dict, 'phraseOcrSpansCaption')}</p>
      </div>
      <div class="phrase-ocr-strip">
        {#each analysis.clusters as c (c.index)}
          <button
            type="button"
            class="phrase-ocr-chip {isSameSpan(c.index, c.index + 1) ? 'active' : ''}"
            onmouseenter={() => (activeSpan = { start: c.index, end: c.index + 1 })}
            onmouseleave={() => (activeSpan = null)}
            onclick={() => toggleSpan(c.index, c.index + 1)}
          >
            <span class="phrase-ocr-text">{c.char}</span>
            <span class="phrase-ocr-meta">{c.strokeEnd - c.strokeStart} {t(dict, 'strokeWordPlural')}</span>
          </button>
        {/each}
        {#each analysis.ocrSubsequences || [] as sub (`${sub.charStart}-${sub.charEnd}`)}
          <button
            type="button"
            class="phrase-ocr-chip is-span {isSameSpan(sub.charStart, sub.charEnd) ? 'active' : ''}"
            onmouseenter={() => (activeSpan = { start: sub.charStart, end: sub.charEnd })}
            onmouseleave={() => (activeSpan = null)}
            onclick={() => toggleSpan(sub.charStart, sub.charEnd)}
          >
            <span class="phrase-ocr-text">{sub.text}</span>
            <span class="phrase-ocr-meta">{sub.kerningPct > 0 ? '+' : ''}{sub.kerningPct}%</span>
          </button>
        {/each}
      </div>
    </section>
  {/if}

  {#if analysis && gapBars.length > 0}
    <section class="phrase-lab-card">
      <div class="phrase-card-head">
        <div>
          <h2 class="phrase-card-title">{t(dict, 'phraseTimelineTitle')}</h2>
          <p class="phrase-card-caption">{t(dict, 'phraseTimelineCaption')}</p>
        </div>
        <div class="phrase-legend">
          <span><span class="phrase-legend-dot" style="background:#c5bfb3;"></span>{t(dict, 'phraseLegendIntra')}</span>
          <span><span class="phrase-legend-dot" style="background:var(--seal);"></span>{t(dict, 'phraseLegendInter')}</span>
        </div>
      </div>
      <div class="phrase-chart-bars">
        {#each gapBars as bar (bar.strokeIdx)}
          <button type="button" class="phrase-chart-col {isClusterHighlighted(bar.clusterIdx) ? 'is-active' : ''}"
            title={`#${bar.strokeIdx + 1}: ${bar.ms} ms`}
            onmouseenter={() => (activeSpan = { start: bar.clusterIdx, end: bar.clusterIdx + 1 })} onmouseleave={() => (activeSpan = null)}
            onclick={() => toggleSpan(bar.clusterIdx, bar.clusterIdx + 1)}>
            <span class="phrase-chart-bar {bar.isInter ? 'is-inter' : 'is-intra'}" style="height:{bar.pctH}%;"></span>
          </button>
        {/each}
      </div>
      <div class="phrase-chart-footer">
        {#if selectedCluster}
          <span><strong>{selectedCluster.char}</strong> {Math.round(selectedCluster.relScale * 100)}% em ({selectedCluster.strokeEnd - selectedCluster.strokeStart} {t(dict, 'strokeWordPlural')}, +{selectedCluster.entryGapMs} ms)</span>
        {:else if selectedSubsequence}
          <span><strong>{selectedSubsequence.text}</strong> ({selectedSubsequence.strokeCount} {t(dict, 'strokeWordPlural')}, {selectedSubsequence.kerningPct > 0 ? '+' : ''}{selectedSubsequence.kerningPct}%)</span>
        {:else}
          <span>{t(dict, 'phraseClusterHint')}</span>
        {/if}
        <span style="font-family:var(--font-mono);font-size:11.5px;color:var(--ink-muted);">{analysis.thresholdMs} ms</span>
      </div>
    </section>
  {/if}

  <PhraseCrowdGallery {dict} phrase={specimenPhrase} dir={specimenDir} activeId={activeSpecimen?.id || ''} {recentItems} {kerningPairs} {onSelectRecent} />
</div>
