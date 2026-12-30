<script lang="ts">
  import { GROUPS, REGION_FLAG_MAP, SHORT_TAB_EN } from '$lib/constants';
  import { HISTORICAL_SCRIPT_IDS, type HistoricalScriptId } from '$lib/domain/catalogRanges';
  import { t, type Dict } from '$lib/i18n';
  import { formatCount } from '$lib/utils/formatNumber';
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
    dockHidden?: boolean;
    myFontEnabled?: boolean;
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
    dockHidden = false,
    myFontEnabled = false,
    onSelectGroup,
    onSelectScript,
    onSearchChange,
    onStartDrawing,
    onStartHistoricalDrawing,
    onOpenChar,
  }: Props = $props();

  let searchOpen = $state(false);
  let liveOpen = $state(false);
  let searchInputEl = $state<HTMLInputElement | null>(null);

  const onlineNow = $derived(stats.onlineNow || 0);
  const showLiveTrigger = $derived(onlineNow > 0 || recentFeed.length > 0);
  const playHref = $derived(activeGroup === 'historical' && activeScript !== 'all' ? `/play?script=${encodeURIComponent(activeScript)}` : '/play');
  const historicalPlayHref = $derived(activeScript !== 'all' ? `/play?script=${encodeURIComponent(activeScript)}` : '/play?script=all');

  $effect(() => {
    if (searchQuery) searchOpen = true;
  });

  $effect(() => {
    if (dockHidden || !showLiveTrigger) liveOpen = false;
  });

  $effect(() => {
    if (!liveOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') liveOpen = false;
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  function openSearch(): void {
    searchOpen = true;
    queueMicrotask(() => searchInputEl?.focus());
  }

  // Plain left-click → in-app navigation via callback; modifier clicks keep native link behaviour.
  function handlePlayClick(e: MouseEvent, run?: () => void): void {
    if (!run || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    liveOpen = false;
    run();
  }

  function handleFeedClick(e: MouseEvent, item: RecentFeedItem): void {
    if (!onOpenChar || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    liveOpen = false;
    onOpenChar(item.char, item.glyphId);
  }
</script>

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

    <div class="ex-search-slot {searchOpen ? 'is-search-open' : ''}">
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

      <span class="ex-slot-divider" aria-hidden="true"></span>
      <a
        href="/browse"
        class="ex-browse-link"
        id="ex-browse-trigger"
        title={t(dict, 'browseTitle')}
        aria-label={t(dict, 'browseTitle')}
      >
        <Icon name="book-open" size={15} class="ex-browse-ic" />
        <span class="ex-browse-label">{t(dict, 'navBrowse')}</span>
      </a>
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
        <a
          href={historicalPlayHref}
          class="hist-draw-btn"
          id="draw-historical-cta"
          style="text-decoration:none;"
          onclick={(e) => handlePlayClick(e, onStartHistoricalDrawing)}
        >
          <Icon name="pen-tool" size={13} />
          <span>{t(dict, 'drawHistoricalTen')}</span>
        </a>
      {/if}
    </div>
  </div>
{/if}

{#if !dockHidden}
  {#if liveOpen && showLiveTrigger}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div
      class="dock-popover-scrim"
      id="dock-live-scrim"
      onclick={(e) => {
        e.stopPropagation();
        liveOpen = false;
      }}
    ></div>
  {/if}

  <div class="floating-dock-shell {liveOpen ? 'is-popover-open' : ''}">
    {#if liveOpen && showLiveTrigger}
      <div
        class="dock-live-popover"
        id="live-atelier-strip"
        role="dialog"
        aria-label={t(dict, 'writingNow')}
      >
        <div class="dock-live-popover-head">
          <span class="dock-live-popover-title">
            <span class="online-dot" aria-hidden="true"></span>
            <span>{t(dict, 'writingNow')}</span>
          </span>
          {#if onlineNow > 0}
            <span class="dock-live-popover-active">{t(dict, 'onlineNow', { n: formatCount(onlineNow) })}</span>
          {/if}
        </div>
        {#if recentFeed.length > 0}
          <div class="dock-live-popover-rail">
            {#each recentFeed.slice(0, 12) as item, idx (item.id || `${item.glyphId}-${idx}`)}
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
        {/if}
      </div>
    {/if}

    <nav class="floating-dock" id="homepage-floating-dock" aria-label={t(dict, 'startDrawing')}>
      <a
        href={playHref}
        class="cta-pill dock-cta-draw"
        id="start-drawing-cta"
        onclick={(e) => handlePlayClick(e, onStartDrawing)}
      >
        <Icon name="pen-tool" size={15} />
        <span>{t(dict, 'startDrawing')}</span>
      </a>

      {#if myFontEnabled}
        <a
          href="/my-font"
          class="dock-link-secondary"
          id="hero-my-font-cta"
          onclick={() => (liveOpen = false)}
        >
          <span>{t(dict, 'navMyFont') !== 'navMyFont' ? t(dict, 'navMyFont') : 'My Font'}</span>
          <span class="dock-link-arrow" aria-hidden="true">→</span>
        </a>
      {/if}

      {#if showLiveTrigger}
        <span class="dock-divider" aria-hidden="true"></span>
        <button
          type="button"
          class="dock-live-btn {liveOpen ? 'is-open' : ''}"
          id="homepage-online-now"
          aria-expanded={liveOpen}
          aria-haspopup="dialog"
          aria-controls="live-atelier-strip"
          title={onlineNow > 0 ? t(dict, 'onlineNow', { n: formatCount(onlineNow) }) : t(dict, 'writingNow')}
          onclick={() => (liveOpen = !liveOpen)}
        >
          <span class="online-dot" aria-hidden="true"></span>
          {#if onlineNow > 0}
            <strong class="dock-live-count">{formatCount(onlineNow)}</strong>
            <span class="dock-live-word">{t(dict, 'dockLiveCompact')}</span>
          {:else}
            <span class="dock-live-fallback">{t(dict, 'dockLiveFallback')}</span>
          {/if}
          <Icon name="chevron-down" size={12} class="dock-live-chevron" />
        </button>
      {/if}
    </nav>
  </div>
{/if}
