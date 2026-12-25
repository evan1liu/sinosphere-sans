<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import type { PageData } from './$types';
  import { getAppState } from '$lib/state/appState.svelte';
  import { ORIGIN_BY_ID, REGION_FLAG_MAP } from '$lib/constants';
  import { t } from '$lib/i18n';
  import { adoptAnonId, buildSyncUrl, getAnonIdSync, ownerIdFromAnon } from '$lib/utils/identity';
  import { buildReplayFromRun, mergeContributors, mergeRuns } from '$lib/utils/feedHelpers';
  import RunCard, { formatRelativeTime } from '$lib/components/RunCard.svelte';
  import type { ContributorEntry, DrawingRun, GlyphMeta, RankPayload } from '$lib/types';
  import Icon from '$lib/components/Icon.svelte';
  import '$lib/styles/history.css';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();

  const init = untrack(() => data);

  // Recent runs state
  let runs = $state<DrawingRun[]>(init.runs);
  let runsCursor = $state<string | null>(init.runsNextCursor);
  let runsHasMore = $state<boolean>(init.runsHasMore);
  let metaById = $state<Record<string, GlyphMeta>>({ ...init.metaById });
  let runsLoadingMore = $state(false);
  let runsLoadError = $state(false);
  let recentSentinelEl = $state<HTMLDivElement | null>(null);

  // Top contributors state
  let contributors = $state<ContributorEntry[]>(init.contributors);
  let totalContributors = $state<number>(init.totalContributors);
  let contribCursor = $state<string | null>(init.contributorsNextCursor);
  let contribHasMore = $state<boolean>(init.contributorsHasMore);
  let contribLoadingMore = $state(false);
  let contribLoadError = $state(false);
  let topSentinelEl = $state<HTMLDivElement | null>(null);

  let nowMs = $state(init.serverNowMs);
  let currentOwnerId = $state('');
  let myRank = $state<RankPayload | null>(null);
  let syncCopied = $state(false);

  const activeTab = $derived<'recent' | 'top'>(
    page.url.searchParams.get('tab') === 'top' ? 'top' : 'recent'
  );
  const totalRankedDisplay = $derived(totalContributors || appState.stats.totalContributors || 0);

  function contributorLabel(c: ContributorEntry): string {
    const rKey = ORIGIN_BY_ID[c.region] ? c.region : 'other';
    return c.displayName || t(appState.dict, `region_${rKey}`);
  }

  function handleTabClick(e: MouseEvent, next: 'recent' | 'top'): void {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    if (next === activeTab) return;
    void goto(`/contributors?tab=${next}`, { noScroll: true, keepFocus: true });
  }

  async function loadMoreRuns(): Promise<void> {
    if (!runsCursor || runsLoadingMore) return;
    runsLoadingMore = true;
    runsLoadError = false;
    try {
      const res = (await fetch(`/api/history?cursor=${encodeURIComponent(runsCursor)}`).then((r) => r.json())) as {
        ok?: boolean; runs?: DrawingRun[]; nextCursor?: string | null; hasMore?: boolean;
      };
      if (!res?.ok || !Array.isArray(res.runs)) throw new Error('Invalid history payload');
      runs = mergeRuns(runs, res.runs);
      runsCursor = res.nextCursor || null;
      runsHasMore = Boolean(res.hasMore && res.nextCursor);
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
      runsLoadError = true;
    } finally {
      runsLoadingMore = false;
    }
  }

  async function loadMoreContributors(): Promise<void> {
    if (!contribCursor || contribLoadingMore) return;
    contribLoadingMore = true;
    contribLoadError = false;
    try {
      const res = (await fetch(`/api/contributors?cursor=${encodeURIComponent(contribCursor)}`).then((r) => r.json())) as {
        ok?: boolean; contributors?: ContributorEntry[]; totalContributors?: number; nextCursor?: string | null; hasMore?: boolean;
      };
      if (!res?.ok || !Array.isArray(res.contributors)) throw new Error('Invalid contributors payload');
      contributors = mergeContributors(contributors, res.contributors);
      if (typeof res.totalContributors === 'number') totalContributors = res.totalContributors;
      contribCursor = res.nextCursor || null;
      contribHasMore = Boolean(res.hasMore && res.nextCursor);
      nowMs = Date.now();
    } catch {
      contribLoadError = true;
    } finally {
      contribLoadingMore = false;
    }
  }

  function handleReplay(run: DrawingRun): void {
    const payload = buildReplayFromRun(run, metaById);
    if (payload) appState.openReplay(payload);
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
    const isRecent = activeTab === 'recent';
    const el = isRecent ? recentSentinelEl : topSentinelEl;
    const canLoad = isRecent ? (runsHasMore && !runsLoadingMore && !runsLoadError) : (contribHasMore && !contribLoadingMore && !contribLoadError);
    if (!canLoad || !el || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(
      (entries) => { if (entries.some((e) => e.isIntersecting)) void (isRecent ? loadMoreRuns() : loadMoreContributors()); },
      { rootMargin: '600px' }
    );
    obs.observe(el);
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

  <div class="lab-hero" style="margin-bottom:16px;">
    <h1>{t(appState.dict, 'navContributors')}</h1>
    <p>
      {t(appState.dict, 'historySummary', {
        drawings: (appState.stats.totalDrawings || 0).toLocaleString(),
        contributors: (appState.stats.totalContributors || 0).toLocaleString(),
      })}
    </p>
  </div>

  <div class="contributors-tabs" role="tablist" aria-label={t(appState.dict, 'navContributors')}>
    {#each (['recent', 'top'] as const) as tabId (tabId)}
      <a
        id={`contributors-tab-${tabId}`}
        href={`/contributors?tab=${tabId}`}
        role="tab"
        aria-selected={activeTab === tabId}
        data-sveltekit-noscroll
        data-sveltekit-keepfocus
        class="contributors-tab {activeTab === tabId ? 'active' : ''}"
        onclick={(e) => handleTabClick(e, tabId)}
      >
        {t(appState.dict, tabId === 'recent' ? 'contributorsTabRecent' : 'contributorsTabTop')}
      </a>
    {/each}
  </div>

  {#if activeTab === 'recent'}
    <div role="tabpanel" aria-labelledby="contributors-tab-recent">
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
                <div class="region-stat-metrics">
                  <span class="region-stat-people">{t(appState.dict, 'peopleUnit', { n: people.toLocaleString() })}</span>
                  <span class="region-stat-draws"><strong>{draws.toLocaleString()}</strong> {t(appState.dict, 'drawings')}</span>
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

        {#if runsHasMore || runsLoadingMore || runsLoadError}
          <div bind:this={recentSentinelEl} class="feed-load-more">
            {#if runsLoadingMore}
              <span class="feed-load-more-status" role="status" aria-live="polite">{t(appState.dict, 'loading')}</span>
            {:else if runsLoadError}
              <button type="button" class="btn-ghost" onclick={() => loadMoreRuns()}>{t(appState.dict, 'retry')}</button>
            {:else}
              <button type="button" class="btn-ghost" onclick={() => loadMoreRuns()}>{t(appState.dict, 'loadMore')}</button>
            {/if}
          </div>
        {/if}
      {:else}
        <div class="lab-panel" style="padding:32px 20px;text-align:center;color:var(--ink-muted);">
          {t(appState.dict, 'noDrawingsHistory')}
        </div>
      {/if}
    </div>
  {:else}
    <div role="tabpanel" aria-labelledby="contributors-tab-top">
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

      <section class="contributor-rank-list" aria-label={t(appState.dict, 'contributorsTabTop')}>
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

      {#if contribHasMore || contribLoadingMore || contribLoadError}
        <div bind:this={topSentinelEl} class="feed-load-more">
          {#if contribLoadingMore}
            <span class="feed-load-more-status" role="status" aria-live="polite">{t(appState.dict, 'loading')}</span>
          {:else if contribLoadError}
            <button type="button" class="btn-ghost" onclick={() => loadMoreContributors()}>{t(appState.dict, 'retry')}</button>
          {:else}
            <button type="button" class="btn-ghost" onclick={() => loadMoreContributors()}>
              {totalRankedDisplay > contributors.length
                ? `${t(appState.dict, 'loadMore')} (${contributors.length.toLocaleString()} / ${totalRankedDisplay.toLocaleString()})`
                : t(appState.dict, 'loadMore')}
            </button>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</main>

<style>
  .contributors-tabs {
    display: flex;
    align-items: stretch;
    gap: 22px;
    border-bottom: 1px solid var(--hairline);
    margin-bottom: 18px;
    max-width: 100%;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .contributors-tabs::-webkit-scrollbar {
    display: none;
  }

  .contributors-tab {
    position: relative;
    display: inline-flex;
    align-items: center;
    padding: 9px 2px 11px;
    font-size: 14.5px;
    font-weight: 500;
    color: var(--ink-muted);
    white-space: nowrap;
    cursor: pointer;
    transition: color 0.14s ease;
  }

  .contributors-tab:hover {
    color: var(--ink);
  }

  .contributors-tab.active {
    color: var(--ink);
    font-weight: 600;
  }

  .contributors-tab.active::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    bottom: -1px;
    height: 2px;
    background: var(--ink);
  }

  @media (max-width: 560px) {
    .contributors-tabs {
      gap: 18px;
    }

    .contributors-tab {
      font-size: 14px;
    }
  }
</style>
