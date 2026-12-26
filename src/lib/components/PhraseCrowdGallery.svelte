<script lang="ts">
  import type { EmpiricalKerningEntry } from '$lib/domain/phraseAnalysis';
  import type { PhraseRecentItem } from '$lib/utils/phraseApi';
  import { buildThumbnailSvg } from '$lib/utils/phraseLabSvg';
  import { REGION_FLAG_MAP } from '$lib/constants';
  import { t, type Dict } from '$lib/i18n';
  import Icon from './Icon.svelte';

  interface Props {
    dict: Dict;
    phrase: string;
    dir: 'h' | 'v';
    activeId?: string;
    recentItems: PhraseRecentItem[];
    kerningPairs: EmpiricalKerningEntry[];
    onSelectRecent: (item: PhraseRecentItem) => void;
  }

  let { dict, phrase, dir, activeId = '', recentItems, kerningPairs, onSelectRecent }: Props = $props();

  let galleryEl = $state<HTMLElement | null>(null);
  let galleryVisible = $state(false);

  $effect(() => {
    const el = galleryEl;
    if (!el || typeof IntersectionObserver === 'undefined') { galleryVisible = true; return; }
    const io = new IntersectionObserver(
      (entries) => { if (entries.some((e) => e.isIntersecting)) { galleryVisible = true; io.disconnect(); } },
      { rootMargin: '80px' }
    );
    io.observe(el);
    return () => io.disconnect();
  });

  const topKerning = $derived(kerningPairs.slice(0, 14));
  const letterHref = $derived(`/letter?text=${encodeURIComponent(phrase)}&dir=${dir}`);
  const sampleTtfHref = $derived(`/api/phrases/sample.ttf?phrase=${encodeURIComponent(phrase)}`);
</script>

{#if topKerning.length > 0}
  <section class="phrase-lab-card">
    <h2 class="phrase-card-title">{t(dict, 'phraseCrowdKerningTitle')}</h2>
    <div class="phrase-kern-strip">
      {#each topKerning as entry (entry.pairKey)}
        <span class="phrase-kern-pill">
          <span class="phrase-kern-pair">{entry.leftChar}→{entry.rightChar}</span>
          <span class="phrase-kern-val">{entry.kernEm > 0 ? '+' : ''}{Math.round(entry.kernEm * 100)}%</span>
          <span class="phrase-kern-n">{t(dict, 'phraseSamplesUnit', { n: entry.sampleCount })}</span>
        </span>
      {/each}
    </div>
  </section>
{/if}

<section class="phrase-lab-card" bind:this={galleryEl}>
  <h2 class="phrase-card-title">{t(dict, 'phraseRecentTitle')}</h2>
  {#if recentItems.length === 0}
    <p class="phrase-card-caption">{t(dict, 'phraseRecentEmpty')}</p>
  {:else}
    <div class="phrase-recent-grid">
      {#each recentItems as item (item.id)}
        {const thumb = $derived(buildThumbnailSvg(item.strokes, 210, 64))}
        <button type="button" class="phrase-recent-card {activeId === item.id ? 'active' : ''}" onclick={() => onSelectRecent(item)}>
          <svg class="phrase-recent-svg" viewBox={thumb.viewBox} role="img" aria-label={item.phrase}>
            {#each thumb.paths as d, sIdx (sIdx)}
              <path {d} fill="none" stroke="var(--ink)" stroke-width={thumb.strokeWidth} stroke-linecap="round" stroke-linejoin="round"
                class={galleryVisible ? 'animated-stroke-path' : ''}
                pathLength={galleryVisible ? 1 : undefined}
                style={galleryVisible ? `animation-delay:${Math.min(1.4, sIdx * 0.045)}s;animation-duration:0.24s;` : undefined} />
            {/each}
          </svg>
          <div class="phrase-recent-meta">
            <span class="phrase-recent-label">{REGION_FLAG_MAP[item.region] || ''} {item.phrase}</span>
            <span style="font-family:var(--font-mono);">{item.analysis.kerningPct > 0 ? '+' : ''}{item.analysis.kerningPct}%</span>
          </div>
        </button>
      {/each}
    </div>
  {/if}
</section>

<div class="phrase-lab-actions">
  <a class="btn-primary" href={letterHref}>
    <Icon name="mail" size={14} /><span>{t(dict, 'phraseTryLetter')}</span><Icon name="arrow-right" size={13} />
  </a>
  <a class="btn-ghost" href={sampleTtfHref} download="sinosphere-phrase-kern.ttf">
    <Icon name="download" size={14} /><span>{t(dict, 'phraseDownloadTtf')}</span>
  </a>
</div>
