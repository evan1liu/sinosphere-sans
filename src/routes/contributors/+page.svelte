<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { PageData } from './$types';
  import { getAppState } from '$lib/state/appState.svelte';
  import { ORIGIN_BY_ID, REGION_FLAG_MAP } from '$lib/constants';
  import { t } from '$lib/i18n';
  import { adoptAnonId, buildSyncUrl, getAnonIdSync, ownerIdFromAnon } from '$lib/utils/identity';
  import { mergeContributors } from '$lib/utils/feedHelpers';
  import { formatRelativeTime } from '$lib/components/RunCard.svelte';
  import type { ContributorEntry, RankPayload } from '$lib/types';
  import Icon from '$lib/components/Icon.svelte';
  import '$lib/styles/history.css';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();

  const init = untrack(() => data);
  let contributors = $state<ContributorEntry[]>(init.contributors);
  let totalContributors = $state<number>(init.totalContributors);
  let cursor = $state<string | null>(init.nextCursor);
  let hasMore = $state<boolean>(init.hasMore);
  let loadingMore = $state(false);
  let loadMoreError = $state(false);
  let nowMs = $state(init.serverNowMs);
  let currentOwnerId = $state('');
  let myRank = $state<RankPayload | null>(null);
  let syncCopied = $state(false);
  let sentinelEl = $state<HTMLDivElement | null>(null);

  const totalRankedDisplay = $derived(totalContributors || appState.stats.totalContributors || 0);

  function contributorLabel(c: ContributorEntry): string {
    const rKey = ORIGIN_BY_ID[c.region] ? c.region : 'other';
    return c.displayName || t(appState.dict, `region_${rKey}`);
  }

  async function loadMore(): Promise<void> {
    if (!cursor || loadingMore) return;
    loadingMore = true;
    loadMoreError = false;
    try {
      const res = (await fetch(`/api/contributors?cursor=${encodeURIComponent(cursor)}`).then((r) => r.json())) as {
        ok?: boolean; contributors?: ContributorEntry[]; totalContributors?: number; nextCursor?: string | null; hasMore?: boolean;
      };
      if (!res?.ok || !Array.isArray(res.contributors)) throw new Error('Invalid contributors payload');
      contributors = mergeContributors(contributors, res.contributors);
      if (typeof res.totalContributors === 'number') totalContributors = res.totalContributors;
      cursor = res.nextCursor || null;
      hasMore = Boolean(res.hasMore && res.nextCursor);
      nowMs = Date.now();
    } catch {
      loadMoreError = true;
    } finally {
      loadingMore = false;
    }
  }

  onMount(() => {
    nowMs = Date.now();
    const oid = ownerIdFromAnon(getAnonIdSync());
    currentOwnerId = oid;
    fetch(`/api/rank?ownerId=${encodeURIComponent(oid)}`, { credentials: 'same-origin' })
      .then((r) => r.json())
      .then((res: RankPayload) => {
        if (res?.ok) {
          myRank = res;
          if (res.resolvedAnonId) {
            adoptAnonId(res.resolvedAnonId);
            currentOwnerId = ownerIdFromAnon(res.resolvedAnonId);
          }
        }
      })
      .catch(() => {});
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
    <h1>{t(appState.dict, 'navContributors')}</h1>
    <p>
      {t(appState.dict, 'historySummary', {
        drawings: (appState.stats.totalDrawings || 0).toLocaleString(),
        contributors: (appState.stats.totalContributors || 0).toLocaleString(),
      })}
    </p>
  </div>

  {#if myRank}
    {#if myRank.ranked && myRank.contributor}
      <div style="display:flex;flex-direction:column;gap:6px;">
        <a href={`/contributors/${encodeURIComponent(myRank.contributor.id)}`} id="my-ranking-card" class="my-rank-card is-ranked">
          <div class="my-rank-left">
            <span class="my-rank-eyebrow">{t(appState.dict, 'yourRanking')}</span>
            <div class="my-rank-headline">
              <span class="my-rank-pos">
                {t(appState.dict, 'rankOf', {
                  rank: (myRank.rank || 0).toLocaleString(),
                  total: (myRank.totalRanked || totalRankedDisplay || myRank.rank || 0).toLocaleString(),
                })}
              </span>
              <span class="you-badge">{t(appState.dict, 'youBadge')}</span>
            </div>
          </div>
          <div class="my-rank-right">
            <div class="my-rank-count">
              <strong>{(myRank.drawingCount || 0).toLocaleString()}</strong>
              <span>{myRank.drawingCount === 1 ? t(appState.dict, 'drawingSingular') : t(appState.dict, 'drawings')}</span>
            </div>
            <div class="my-rank-delta">
              {#if myRank.rank === 1}
                {t(appState.dict, 'topRankBadge')}
              {:else if myRank.drawingsToNextRank}
                {t(appState.dict, 'toNextRank', { n: myRank.drawingsToNextRank.toLocaleString(), next: ((myRank.rank || 2) - 1).toLocaleString() })}
              {/if}
            </div>
          </div>
          <Icon name="chevron-right" size={16} />
        </a>
        <div style="display:flex;justify-content:flex-end;margin-bottom:10px;">
          <button
            type="button" id="copy-sync-link-btn" class="btn-ghost" style="font-size:12px;padding:5px 10px;border-radius:999px;"
            onclick={() => {
              const rawId = String(myRank?.resolvedAnonId || currentOwnerId || '').replace(/^anon_/, '');
              navigator.clipboard?.writeText?.(buildSyncUrl(rawId)).catch(() => {});
              syncCopied = true;
              setTimeout(() => (syncCopied = false), 2200);
            }}
          >
            <Icon name={syncCopied ? 'check' : 'link-2'} size={13} />
            <span>{syncCopied ? t(appState.dict, 'syncCopied') : t(appState.dict, 'syncBrowser')}</span>
          </button>
        </div>
      </div>
    {:else}
      <div id="my-ranking-card" class="my-rank-card">
        <div class="my-rank-left">
          <span class="my-rank-eyebrow">{t(appState.dict, 'yourRanking')}</span>
          <div class="my-rank-unranked">
            {t(appState.dict, 'unrankedPrompt', { total: (myRank.totalRanked || totalRankedDisplay).toLocaleString() })}
          </div>
        </div>
        <button type="button" class="btn-primary" style="flex-shrink:0;border-radius:999px;padding:7px 14px;" onclick={() => appState.openSession()}>
          <Icon name="pen-tool" size={13} /><span>{t(appState.dict, 'startDrawing')}</span>
        </button>
      </div>
    {/if}
  {/if}

  <section class="contributor-rank-list" aria-label={t(appState.dict, 'navContributors')}>
    {#each contributors as c (c.id)}
      {const isMe = $derived(Boolean(currentOwnerId && c.id === currentOwnerId))}
      <a href={`/contributors/${encodeURIComponent(c.id)}`} class="contributor-rank-row {isMe ? 'is-me' : ''}">
        <div class="contributor-rank-left">
          <span class="contributor-rank-num">#{(c.rank || 0).toLocaleString()}</span>
          <span class="contributor-rank-flag">{REGION_FLAG_MAP[c.region] || '🌐'}</span>
          <span class="contributor-rank-name">{contributorLabel(c)}</span>
          {#if isMe}<span class="you-badge">{t(appState.dict, 'youBadge')}</span>{/if}
        </div>
        <div class="contributor-rank-right">
          <span style="font-family:var(--font-mono);font-size:12.5px;color:var(--ink);">
            <strong>{(c.drawingCount || 0).toLocaleString()}</strong> {t(appState.dict, 'drawings')}
          </span>
          {#if c.updatedAt}
            <span style="font-family:var(--font-mono);font-size:11.5px;color:var(--ink-muted);">
              {formatRelativeTime(c.updatedAt, appState.dict, nowMs)}
            </span>
          {/if}
          <Icon name="chevron-right" size={15} />
        </div>
      </a>
    {/each}
  </section>

  {#if hasMore || loadingMore || loadMoreError}
    <div bind:this={sentinelEl} class="feed-load-more">
      {#if loadingMore}
        <span class="feed-load-more-status" role="status" aria-live="polite">{t(appState.dict, 'loading')}</span>
      {:else if loadMoreError}
        <button type="button" class="btn-ghost" onclick={() => loadMore()}>{t(appState.dict, 'retry')}</button>
      {:else}
        <button type="button" class="btn-ghost" onclick={() => loadMore()}>
          {totalRankedDisplay > contributors.length
            ? `${t(appState.dict, 'loadMore')} (${contributors.length.toLocaleString()} / ${totalRankedDisplay.toLocaleString()})`
            : t(appState.dict, 'loadMore')}
        </button>
      {/if}
    </div>
  {/if}
</main>
