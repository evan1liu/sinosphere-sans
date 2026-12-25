<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { PageData } from './$types';
  import { getAppState } from '$lib/state/appState.svelte';
  import { ORIGIN_BY_ID, REGION_FLAG_MAP } from '$lib/constants';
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
  let lastOwnerId = init.ownerId;

  $effect(() => {
    if (data.ownerId === lastOwnerId) return;
    lastOwnerId = data.ownerId;
    runs = data.runs;
    cursor = data.nextCursor;
    hasMore = data.hasMore;
    metaById = { ...data.metaById };
    nowMs = data.serverNowMs;
  });

  const regionKey = $derived(ORIGIN_BY_ID[data.contributor.region] ? data.contributor.region : 'other');
  const displayName = $derived(data.contributor.displayName || t(appState.dict, `region_${regionKey}`));

  async function loadMore(): Promise<void> {
    if (!cursor || loadingMore) return;
    loadingMore = true;
    loadMoreError = false;
    try {
      const res = (await fetch(
        `/api/contributors/${encodeURIComponent(data.ownerId)}/runs?cursor=${encodeURIComponent(cursor)}`
      ).then((r) => r.json())) as {
        ok?: boolean; runs?: DrawingRun[]; nextCursor?: string | null; hasMore?: boolean;
      };
      if (!res?.ok || !Array.isArray(res.runs)) throw new Error('Invalid contributor runs');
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
  <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:16px;">
    <a href="/contributors" class="btn-ghost" id="back-to-contributors-btn">
      <Icon name="arrow-left" size={14} />
      <span>{t(appState.dict, 'backToContributors')}</span>
    </a>
    <div style="display:flex;align-items:center;gap:8px;min-width:0;max-width:100%;">
      {#if data.contributor.rank}
        <span class="contributor-rank-num" style="min-width:auto;">#{data.contributor.rank.toLocaleString()}</span>
      {/if}
      <span class="contributor-rank-flag">{REGION_FLAG_MAP[data.contributor.region] || '🌐'}</span>
      <h1 style="margin:0;font-size:17px;font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
        {displayName}
      </h1>
      <span style="font-family:var(--font-mono);font-size:12.5px;color:var(--ink-soft);flex-shrink:0;">
        {(data.contributor.drawingCount || 0).toLocaleString()} {t(appState.dict, 'drawings')}
      </span>
    </div>
  </div>

  {#if runs.length > 0}
    <section class="runs-feed">
      {#each runs as run (run.id)}
        <RunCard {run} dict={appState.dict} {nowMs} {metaById} showOwnerLink={false} onReplayRun={handleReplay} />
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
    <div class="lab-panel" style="padding:28px 20px;text-align:center;color:var(--ink-muted);font-size:13px;">
      {t(appState.dict, 'noSavedRunsForHand')}
    </div>
  {/if}
</main>
