<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { PageData } from './$types';
  import { getAppState } from '$lib/state/appState.svelte';
  import { REGION_FLAG_MAP } from '$lib/constants';
  import { t } from '$lib/i18n';
  import { buildReplayFromRun, mergeRuns } from '$lib/utils/feedHelpers';
  import type { DrawingRun, GlyphMeta } from '$lib/types';
  import RunCard from '$lib/components/RunCard.svelte';
  import Icon from '$lib/components/Icon.svelte';
  import '$lib/styles/history.css';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();

  const init = untrack(() => data);
  let runs = $state<DrawingRun[]>(init.runs);
  let cursor = $state<string | null>(init.nextCursor);
  let hasMore = $state<boolean>(init.hasMore);
  let metaById = $state<Record<string, GlyphMeta>>({ ...init.metaById });
  let loadingMore = $state(false);
  let loadMoreError = $state(false);
  let nowMs = $state(init.serverNowMs);
  let sentinelEl = $state<HTMLDivElement | null>(null);

  async function loadMore(): Promise<void> {
    if (!cursor || loadingMore) return;
    loadingMore = true;
    loadMoreError = false;
    try {
      const res = (await fetch(`/api/history?cursor=${encodeURIComponent(cursor)}`).then((r) => r.json())) as {
        ok?: boolean; runs?: DrawingRun[]; nextCursor?: string | null; hasMore?: boolean;
      };
      if (!res?.ok || !Array.isArray(res.runs)) throw new Error('Invalid history payload');
      runs = mergeRuns(runs, res.runs);
      cursor = res.nextCursor || null;
      hasMore = Boolean(res.hasMore && res.nextCursor);
      nowMs = Date.now();
      const missingIds = Array.from(
        new Set(res.runs.flatMap((r) => r.items.map((it) => it.glyphId)).filter((id) => !metaById[id]))
      );
      if (missingIds.length > 0) {
        fetch(`/api/glyph-meta?ids=${encodeURIComponent(missingIds.join(','))}`)
          .then((r) => r.json())
          .then((m: { byId?: Record<string, GlyphMeta> }) => {
            if (m?.byId) metaById = { ...metaById, ...m.byId };
          })
          .catch(() => {});
      }
    } catch {
      loadMoreError = true;
    } finally {
      loadingMore = false;
    }
  }

  onMount(() => {
    nowMs = Date.now();
    const tick = setInterval(() => (nowMs = Date.now()), 60000);
    return () => clearInterval(tick);
  });

  $effect(() => {
    if (!hasMore || loadingMore || loadMoreError || !sentinelEl || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(
      (entries) => { if (entries.some((e) => e.isIntersecting)) void loadMore(); },
      { rootMargin: '600px' }
    );
    obs.observe(sentinelEl);
    return () => obs.disconnect();
  });

  function handleReplay(run: DrawingRun): void {
    const payload = buildReplayFromRun(run, metaById);
    if (payload) appState.openReplay(payload);
  }
</script>

<svelte:head>
  <title>{data.seo.title}</title>
  <meta name="description" content={data.seo.description} />
  <link rel="canonical" href={data.seo.canonical} />
  <meta property="og:title" content={data.seo.title} />
  <meta property="og:description" content={data.seo.description} />
  <meta property="og:url" content={data.seo.canonical} />
  <meta property="og:type" content={data.seo.ogType} />
  <meta property="og:site_name" content="Sinosphere Sans · 漢字圈共書" />
  <meta name="twitter:card" content="summary" />
  <meta name="twitter:title" content={data.seo.title} />
  <meta name="twitter:description" content={data.seo.description} />
  {@html data.seo.jsonLdScript}
</svelte:head>

<main class="page-container" style="padding-bottom:64px;">
  <a href="/" class="page-back-btn">
    <Icon name="arrow-left" size={15} />
    <span>{t(appState.dict, 'back')}</span>
  </a>

  <div class="lab-hero" style="margin-bottom:20px;">
    <h1>{t(appState.dict, 'navHistory')}</h1>
    <p>
      {t(appState.dict, 'historySummary', {
        drawings: (appState.stats.totalDrawings || 0).toLocaleString(),
        contributors: (appState.stats.totalContributors || 0).toLocaleString(),
      })}
    </p>
  </div>

  {#if appState.stats.regionContributors}
    <section class="region-stats-grid" aria-label="Participation by region">
      {#each ['cn', 'jp', 'kr', 'tw', 'hk', 'other'] as rid (rid)}
        {const people = $derived(appState.stats.regionContributors[rid] || 0)}
        {const draws = $derived(appState.stats.regionDrawings?.[rid] || 0)}
        {#if rid !== 'other' || people > 0}
          <div class="region-stat-card">
            <div style="display:flex;align-items:center;gap:6px;">
              <span style="font-size:16px;line-height:1;">{REGION_FLAG_MAP[rid] || '🌐'}</span>
              <span style="font-size:13px;font-weight:600;">{t(appState.dict, `region_${rid}`)}</span>
            </div>
            <div style="font-family:var(--font-mono);font-size:12px;color:var(--ink-soft);">
              <strong style="color:var(--ink);">{people.toLocaleString()}</strong> · {draws.toLocaleString()} {t(appState.dict, 'drawings')}
            </div>
          </div>
        {/if}
      {/each}
    </section>
  {/if}

  {#if runs.length > 0}
    <section class="runs-feed" aria-label={t(appState.dict, 'recentDrawings')}>
      {#each runs as run (run.id)}
        <RunCard {run} dict={appState.dict} {nowMs} {metaById} onReplayRun={handleReplay} />
      {/each}
    </section>

    {#if hasMore || loadingMore || loadMoreError}
      <div bind:this={sentinelEl} class="feed-load-more">
        {#if loadingMore}
          <span class="feed-load-more-status" role="status" aria-live="polite">{t(appState.dict, 'loading')}</span>
        {:else if loadMoreError}
          <button type="button" class="btn-ghost" onclick={() => loadMore()}>{t(appState.dict, 'retry')}</button>
        {:else}
          <button type="button" class="btn-ghost" onclick={() => loadMore()}>{t(appState.dict, 'loadMore')}</button>
        {/if}
      </div>
    {/if}
  {:else}
    <div class="lab-panel" style="padding:32px 20px;text-align:center;color:var(--ink-muted);">
      {t(appState.dict, 'noDrawingsHistory')}
    </div>
  {/if}
</main>
