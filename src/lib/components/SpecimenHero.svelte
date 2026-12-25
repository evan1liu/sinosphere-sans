<script lang="ts">
  import { GROUPS, REGION_FLAG_MAP, SHORT_TAB_EN } from '$lib/constants';
  import { HISTORICAL_SCRIPT_IDS, type HistoricalScriptId } from '$lib/domain/catalogRanges';
  import { t, type Dict } from '$lib/i18n';
  import type { GroupId, LangCode, RecentFeedItem, SiteStats } from '$lib/types';
  import Icon from './Icon.svelte';

  interface Props {
    lang: LangCode;
    dict: Dict;
    stats: SiteStats;
    recentFeed: RecentFeedItem[];
    activeGroup: GroupId;
    activeScript?: HistoricalScriptId;
    searchQuery: string;
    onSelectGroup: (group: GroupId) => void;
    onSelectScript?: (script: HistoricalScriptId) => void;
    onSearchChange: (q: string, immediate?: boolean) => void;
    onStartDrawing: () => void;
    onStartHistoricalDrawing?: () => void;
    onOpenChar?: (char: string, glyphId: string) => void;
  }

  let {
    lang,
    dict,
    stats,
    recentFeed,
    activeGroup,
    activeScript = 'all',
    searchQuery,
    onSelectGroup,
    onSelectScript,
    onSearchChange,
    onStartDrawing,
    onStartHistoricalDrawing,
    onOpenChar,
  }: Props = $props();

  let regionsOpen = $state(false);
  let searchOpen = $state(false);
  let searchInputEl = $state<HTMLInputElement | null>(null);

  $effect(() => {
    if (searchQuery) searchOpen = true;
  });

  function openSearch(): void {
    searchOpen = true;
    queueMicrotask(() => searchInputEl?.focus());
  }

  function handleFeedClick(e: MouseEvent, item: RecentFeedItem): void {
    if (!onOpenChar || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onOpenChar(item.char, item.glyphId);
  }
</script>

<section class="atelier-wrap" aria-label={t(dict, 'startDrawing')}>
  <div class="ex-container">
    <div class="studio-card">
      <div class="studio-actions">
        <button
          type="button"
          class="cta-pill p2-cta-draw"
          id="start-drawing-cta"
          onclick={onStartDrawing}
        >
          <Icon name="pen-tool" size={16} />
          <span>{t(dict, 'startDrawing')}</span>
        </button>
        <a href="/letter" class="ex-link-secondary p2-cta-letter" id="hero-letter-cta">
          <span>{t(dict, 'navLetter')}</span>
          <span aria-hidden="true">→</span>
        </a>
      </div>

      {#if recentFeed.length > 0}
        <div class="live-feed-strip" id="live-atelier-strip" aria-label={t(dict, 'writingNow')}>
          <span class="live-feed-label">
            <span class="online-dot" aria-hidden="true"></span>
            <span>{t(dict, 'writingNow')}</span>
          </span>
          <div class="live-feed-rail">
            {#each recentFeed as item, idx (item.id || `${item.glyphId}-${idx}`)}
              {const flag = $derived(REGION_FLAG_MAP[item.region] || '🌐')}
              <a
                href={`/char/${encodeURIComponent(item.char)}`}
                class="live-hand-pill {idx === 0 ? 'is-fresh' : ''}"
                onclick={(e) => handleFeedClick(e, item)}
              >
                <span>{flag}</span>
                <span>{t(dict, 'justDrew', { char: item.char || '' })}</span>
              </a>
            {/each}
          </div>
        </div>
      {/if}

      <div>
        <div
          class="hairline-stats"
          id="homepage-engagement-strip"
          role="button"
          tabindex="0"
          aria-expanded={regionsOpen}
          onclick={() => (regionsOpen = !regionsOpen)}
          onkeydown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              regionsOpen = !regionsOpen;
            }
          }}
        >
          <div class="hs-group">
            <span class="hs-item">
              <strong>{(stats.totalDrawings || 0).toLocaleString()}</strong>
              <span>{t(dict, 'drawings')}</span>
            </span>
            <span class="hs-item">
              <strong>{(stats.totalContributors || 0).toLocaleString()}</strong>
              <span>{t(dict, 'peopleUnit', { n: '' }).trim()}</span>
            </span>
            {#if (stats.onlineNow || 0) > 0}
              <span
                class="hs-item hs-live"
                id="homepage-online-now"
                title={t(dict, 'onlineNow', { n: stats.onlineNow || 0 })}
              >
                <span class="online-dot" aria-hidden="true"></span>
                <strong>{(stats.onlineNow || 0).toLocaleString()}</strong>
              </span>
            {/if}
          </div>
          <span class="hs-regions-toggle {regionsOpen ? 'open' : ''}">
            <span>{t(dict, 'regionsToggle')}</span>
            <Icon name="chevron-down" size={13} />
          </span>
        </div>

        {#if regionsOpen && stats.regionContributors}
          <div class="region-legend-strip">
            {#each ['cn', 'jp', 'kr', 'tw', 'hk', 'other'] as rid (rid)}
              {const cnt = $derived(stats.regionContributors[rid] || 0)}
              {#if cnt > 0}
                <a href="/contributors?tab=recent" class="region-legend-item">
                  <span>{REGION_FLAG_MAP[rid] || '🌐'}</span>
                  <span>{t(dict, `region_${rid}`)}</span>
                  <strong>{cnt.toLocaleString()}</strong>
                </a>
              {/if}
            {/each}
          </div>
        {/if}
      </div>
    </div>
  </div>
</section>

<div class="ex-tabs-bar">
  <div class="ex-container ex-tabs-inner">
    <div class="ex-tab-list" role="tablist" aria-label="Filter by region">
      {#each GROUPS as g (g.id)}
        <button
          type="button"
          role="tab"
          aria-selected={activeGroup === g.id}
          class="ex-tab {activeGroup === g.id ? 'active' : ''}"
          onclick={() => onSelectGroup(g.id)}
        >
          {#if g.id === 'all'}
            <span>{t(dict, 'allGroups')}</span>
          {:else if g.id === 'historical'}
            <span>{t(dict, 'historicalTab')}</span>
          {:else}
            <span class="ex-tab-flag">{g.flags}</span>
            <span>{lang === 'en' ? SHORT_TAB_EN[g.id] || g.id : t(dict, `region_${g.id}`)}</span>
          {/if}
        </button>
      {/each}
    </div>

    <div class="ex-search-slot">
      {#if searchOpen}
        <div class="ex-search-inline">
          <Icon name="search" size={14} class="ex-search-ic" />
          <input
            bind:this={searchInputEl}
            type="search"
            enterkeyhint="search"
            autocapitalize="off"
            autocorrect="off"
            spellcheck={false}
            value={searchQuery}
            oninput={(e) => onSearchChange(e.currentTarget.value)}
            oncompositionend={(e) => onSearchChange(e.currentTarget.value, true)}
            onkeydown={(e) => {
              if (e.key === 'Enter' && !e.isComposing) {
                e.preventDefault();
                onSearchChange(e.currentTarget.value, true);
              } else if (e.key === 'Escape') {
                onSearchChange('', true);
                searchOpen = false;
              }
            }}
            placeholder={`${t(dict, 'allGroups')}…`}
            aria-label="Search characters"
          />
          <button
            type="button"
            class="ex-search-clear"
            aria-label={t(dict, 'close')}
            onclick={() => {
              onSearchChange('', true);
              searchOpen = false;
            }}
          >
            <Icon name="x" size={14} />
          </button>
        </div>
      {:else}
        <button
          type="button"
          class="icon-btn"
          id="ex-search-trigger"
          aria-label="Search characters"
          onclick={openSearch}
        >
          <Icon name="search" size={16} />
        </button>
      {/if}
    </div>
  </div>
</div>

{#if activeGroup === 'historical'}
  <div class="historical-subbar" id="historical-script-bar">
    <div class="ex-container historical-subbar-inner">
      <div class="historical-pill-rail" role="tablist" aria-label={t(dict, 'historicalTab')}>
        {#each HISTORICAL_SCRIPT_IDS as sid (sid)}
          <button
            type="button"
            role="tab"
            id={`hist-script-pill-${sid}`}
            aria-selected={activeScript === sid}
            class="hist-pill {activeScript === sid ? 'active' : ''}"
            onclick={() => onSelectScript?.(sid)}
          >
            {t(dict, `histScript_${sid}`)}
          </button>
        {/each}
      </div>
      {#if onStartHistoricalDrawing}
        <button
          type="button"
          class="hist-draw-btn"
          id="draw-historical-cta"
          onclick={onStartHistoricalDrawing}
        >
          <Icon name="pen-tool" size={13} />
          <span>{t(dict, 'drawHistoricalTen')}</span>
        </button>
      {/if}
    </div>
  </div>
{/if}
