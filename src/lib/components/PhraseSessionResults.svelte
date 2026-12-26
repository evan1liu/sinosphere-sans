<script lang="ts">
  import { goto } from '$app/navigation';
  import type { PhraseAnalysis } from '$lib/domain/phraseAnalysis';
  import { buildThumbnailSvg } from '$lib/utils/phraseLabSvg';
  import { ORIGIN_BY_ID } from '$lib/constants';
  import { t, type Dict } from '$lib/i18n';
  import type { RegionId, Stroke } from '$lib/types';
  import Icon from './Icon.svelte';

  export interface PhraseSessionItem {
    id: string;
    phrase: string;
    dir: 'h' | 'v';
    strokes: Stroke[];
    analysis: PhraseAnalysis;
  }

  interface Props {
    dict: Dict;
    originId: RegionId;
    items: PhraseSessionItem[];
    onWriteAnother: () => void;
    onClose: () => void;
  }

  let { dict, originId, items, onWriteAnother, onClose }: Props = $props();

  const currentOrigin = $derived(ORIGIN_BY_ID[originId] || ORIGIN_BY_ID.other);
  const labRegion = $derived(originId === 'other' ? 'jp' : originId);
  const firstPhrase = $derived(items[0]?.phrase || '');
  const labHref = $derived(
    `/phrases?region=${encodeURIComponent(labRegion)}${firstPhrase ? `&phrase=${encodeURIComponent(firstPhrase)}` : ''}&tab=lab`
  );
</script>

<div class="modal-header">
  <div style="display:flex;align-items:center;gap:8px;min-width:0;">
    <strong style="font-size:15px;">{t(dict, 'phraseDoneTitle')}</strong>
    <span style="font-size:12.5px;color:var(--ink-soft);white-space:nowrap;">
      {currentOrigin.flag} {t(dict, `region_${currentOrigin.id}`)}
    </span>
  </div>
  <button type="button" class="menu-trigger" onclick={onClose} aria-label={t(dict, 'close')}>
    <Icon name="x" size={20} />
  </button>
</div>

<div class="modal-body" style="display:flex;flex-direction:column;gap:14px;padding:18px 20px 22px;">
  <span style="font-size:12.5px;color:#1f4f2b;font-weight:500;">
    {t(dict, 'phraseSavedCount', { saved: items.length, total: items.length })}
  </span>

  <div class="phrase-modal-results-grid">
    {#each items as item, idx (`${item.id}-${idx}`)}
      {const thumb = $derived(buildThumbnailSvg(item.strokes, 210, 74))}
      <div class="phrase-result-card">
        <svg class="phrase-result-svg" viewBox={thumb.viewBox} role="img" aria-label={item.phrase}>
          {#each thumb.paths as d, sIdx (sIdx)}
            <path {d} fill="none" stroke="var(--ink)" stroke-width={thumb.strokeWidth} stroke-linecap="round" stroke-linejoin="round" />
          {/each}
        </svg>
        <div class="phrase-result-foot">
          <span class="phrase-recent-label">{item.phrase}</span>
          <span style="font-family:var(--font-mono);color:var(--seal);">
            {item.analysis.kerningPct > 0 ? '+' : ''}{item.analysis.kerningPct}%
          </span>
        </div>
      </div>
    {/each}
  </div>

  <div class="post-round-actions">
    <a
      href={labHref}
      class="btn-primary post-round-action-btn"
      onclick={(e) => {
        if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
          e.preventDefault();
          onClose();
          void goto(labHref);
        }
      }}
    >
      <span>{t(dict, 'phraseOpenLab')}</span>
      <Icon name="arrow-right" size={14} />
    </a>
    <button type="button" class="btn-ghost post-round-action-btn" onclick={onWriteAnother}>
      <Icon name="rotate-ccw" size={14} />
      <span>{t(dict, 'phraseWriteAnother')}</span>
    </button>
  </div>
</div>
