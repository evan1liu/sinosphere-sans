<script lang="ts">
  import { page } from '$app/state';
  import { LANGUAGES, ORIGIN_CHOICES, REGION_FLAG_MAP } from '$lib/constants';
  import { getStripeDonationUrl } from '$lib/domain/donations';
  import { trackEvent } from '$lib/utils/telemetry';
  import type { ThemeMode } from '$lib/utils/theme';
  import { t, type Dict } from '$lib/i18n';
  import { formatCount } from '$lib/utils/formatNumber';
  import type { AtlasEntry, LangCode, SiteStats } from '$lib/types';
  import LiveLogoWordmark from './LiveLogoWordmark.svelte';
  import Icon, { type IconName } from './Icon.svelte';

  interface Props {
    lang: LangCode;
    dict: Dict;
    atlas: Record<string, AtlasEntry>;
    stats: SiteStats;
    themeMode: ThemeMode;
    isDark: boolean;
    hasActiveModal?: boolean;
    onChangeLang: (lang: LangCode) => void;
    onChangeTheme: (mode: ThemeMode) => void;
  }

  let {
    lang,
    dict,
    atlas,
    stats,
    themeMode,
    isDark,
    hasActiveModal = false,
    onChangeLang,
    onChangeTheme,
  }: Props = $props();

  const THEME_OPTIONS: ReadonlyArray<{ mode: ThemeMode; labelKey: string; icon: IconName }> = [{ mode: 'system', labelKey: 'themeSystem', icon: 'monitor' }, { mode: 'light', labelKey: 'themeLight', icon: 'sun' }, { mode: 'dark', labelKey: 'themeDark', icon: 'moon' }];
  const REGION_ORDER = ['cn', 'jp', 'kr', 'tw', 'hk', 'other'] as const;

  let menuOpen = $state(false);
  let statsOpen = $state(false);
  let statsTriggerEl = $state<HTMLButtonElement | null>(null);
  let popoverRight = $state(16);
  let popoverTop = $state(60);

  const stripeUrl = getStripeDonationUrl();
  const pathname = $derived(page.url.pathname);
  const isHome = $derived(pathname === '/');
  const totalDrawings = $derived(stats.totalDrawings || 0);
  const totalContributors = $derived(stats.totalContributors || 0);
  const uniqueDrawn = $derived(stats.uniqueDrawn || 0);
  const activeRegions = $derived(
    REGION_ORDER.map((rid) => ({ id: rid, count: stats.regionContributors?.[rid] || 0 })).filter((r) => r.count > 0)
  );

  const NAV_ITEMS = [
    { href: '/', labelKey: 'navMatrix', fallback: 'Characters', match: (p: string) => p === '/' || p.startsWith('/char/') },
    { href: '/contributors', labelKey: 'navContributors', fallback: 'Contributors', match: (p: string) => p.startsWith('/contributors') || p === '/history' },
    { href: '/about', labelKey: 'navNotes', fallback: 'About', match: (p: string) => p === '/about' },
    ...(stripeUrl ? [{ href: '/donations', labelKey: 'navDonations', fallback: 'Support', match: (p: string) => p === '/donations' }] : []),
  ];

  function updateStatsPopoverAnchor(): void {
    if (typeof window === 'undefined' || !statsTriggerEl) return;
    const rect = statsTriggerEl.getBoundingClientRect();
    popoverTop = Math.max(58, Math.round(rect.bottom + 10));
    popoverRight = Math.max(12, Math.round(window.innerWidth - rect.right));
  }

  function toggleStatsPopover(): void {
    if (!statsOpen) updateStatsPopoverAnchor();
    statsOpen = !statsOpen;
  }

  $effect(() => {
    if (!isHome || hasActiveModal) statsOpen = false;
  });

  $effect(() => {
    if (!menuOpen && !statsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (menuOpen) menuOpen = false;
        if (statsOpen) statsOpen = false;
      }
    };
    const onResize = () => {
      if (statsOpen) updateStatsPopoverAnchor();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  });
</script>

<header class="site-header">
  <div class="site-header-inner">
    <div class="header-left">
      <a href="/" class="brand-btn" aria-label="漢字圈共書 · Sinosphere Sans">
        <LiveLogoWordmark {atlas} darkMode={isDark} />
      </a>
    </div>

    <div class="header-right">
      {#if isHome}
        <button
          type="button"
          class="counter-pill counter-pill-trigger {statsOpen ? 'is-open' : ''}"
          id="homepage-stats-trigger"
          bind:this={statsTriggerEl}
          aria-expanded={statsOpen}
          aria-haspopup="dialog"
          aria-controls="homepage-stats-popover"
          aria-live="polite"
          onclick={toggleStatsPopover}
        >
          <span class="counter-num">{formatCount(totalDrawings)}</span>
          <span class="counter-unit">{t(dict, 'drawings')}</span>
          <Icon name="chevron-down" size={12} class="counter-chevron" />
        </button>
      {:else}
        <div class="counter-pill" aria-live="polite">
          <span class="counter-num">{formatCount(totalDrawings)}</span>{' '}
          <span>{t(dict, 'drawings')}</span>
        </div>
      {/if}

      {#if stripeUrl}
        <a
          href="/donations"
          id="header-support-btn"
          class="header-support-pill {pathname === '/donations' ? 'active' : ''}"
          aria-label={t(dict, 'headerSupportLabel')}
          title={t(dict, 'navDonations')}
          onclick={() => {
            statsOpen = false;
            trackEvent('donate_click', { dim: 'top_bar', lang });
          }}
        >
          <Icon name="coffee" size={15} />
          <span class="header-support-label">{t(dict, 'headerSupportLabel')}</span>
        </a>
      {/if}

      <button
        type="button"
        class="menu-trigger"
        id="header-menu-btn"
        aria-label={t(dict, 'menu')}
        aria-expanded={menuOpen}
        onclick={() => {
          statsOpen = false;
          menuOpen = true;
        }}
      >
        <Icon name="menu" size={20} />
      </button>
    </div>
  </div>
</header>

{#if isHome && statsOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div
    class="popover-scrim"
    id="homepage-stats-scrim"
    onclick={(e) => {
      e.stopPropagation();
      statsOpen = false;
    }}
  ></div>
  <div
    class="header-stats-popover"
    id="homepage-stats-popover"
    role="dialog"
    aria-label={t(dict, 'statsOverviewLabel')}
    style={`--popover-top:${popoverTop}px;--popover-right:${popoverRight}px;`}
  >
    <div class="stats-popover-metrics">
      <div class="stats-metric-cell">
        <strong class="stats-metric-val">{formatCount(totalDrawings)}</strong>
        <span class="stats-metric-label">{t(dict, 'statsDrawingsLabel')}</span>
      </div>
      <div class="stats-metric-cell">
        <strong class="stats-metric-val">{formatCount(totalContributors)}</strong>
        <span class="stats-metric-label">{t(dict, 'statsPeopleLabel')}</span>
      </div>
      <div class="stats-metric-cell">
        <strong class="stats-metric-val">{formatCount(uniqueDrawn)}</strong>
        <span class="stats-metric-label">{t(dict, 'statsCharsLabel')}</span>
      </div>
    </div>

    {#if activeRegions.length > 0}
      <div class="stats-popover-regions">
        <div class="stats-popover-section-label">{t(dict, 'regionsToggle')}</div>
        <div class="stats-popover-region-grid">
          {#each activeRegions as region (region.id)}
            <a
              href="/contributors?tab=recent"
              class="region-legend-item stats-region-chip"
              onclick={() => (statsOpen = false)}
            >
              <span class="stats-region-name">
                <span>{REGION_FLAG_MAP[region.id] || '🌐'}</span>
                <span>{t(dict, `region_${region.id}`)}</span>
              </span>
              <strong>{formatCount(region.count)}</strong>
            </a>
          {/each}
        </div>
      </div>
    {/if}
  </div>
{/if}

{#if menuOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div
    class="drawer-backdrop"
    onclick={() => (menuOpen = false)}
    role="dialog"
    aria-modal="true"
    aria-label="Navigation menu"
    tabindex="-1"
  >
    <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
    <div class="drawer-panel" onclick={(e) => e.stopPropagation()}>
      <div>
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <strong class="drawer-wordmark">{t(dict, 'brandNative')}</strong>
          <button
            type="button"
            class="menu-trigger"
            onclick={() => (menuOpen = false)}
            aria-label={t(dict, 'close')}
          >
            <Icon name="x" size={18} />
          </button>
        </div>

        <nav class="drawer-nav">
          {#each NAV_ITEMS as item (item.href)}
            <a
              href={item.href}
              class="drawer-nav-item {item.match(pathname) ? 'active' : ''}"
              onclick={() => (menuOpen = false)}
            >
              <span>{t(dict, item.labelKey) !== item.labelKey ? t(dict, item.labelKey) : item.fallback}</span>
            </a>
          {/each}
        </nav>

        <div style="margin-top:20px;padding-top:16px;border-top:1px solid var(--hairline);">
          <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:var(--ink-muted);">{t(dict, 'themeLabel')}</div>
          <div class="theme-seg" id="drawer-theme-switcher" role="group" aria-label={t(dict, 'themeLabel')}>
            {#each THEME_OPTIONS as opt (opt.mode)}
              <button type="button" class="theme-seg-btn {themeMode === opt.mode ? 'active' : ''}" aria-pressed={themeMode === opt.mode} onclick={() => onChangeTheme(opt.mode)}>
                <Icon name={opt.icon} size={13} /><span>{t(dict, opt.labelKey)}</span>
              </button>
            {/each}
          </div>
        </div>

        <div style="margin-top:18px;padding-top:16px;border-top:1px solid var(--hairline);">
          <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:var(--ink-muted);">
            {t(dict, 'languageLabel')}
          </div>
          <div class="lang-row">
            {#each LANGUAGES as l (l.code)}
              <button
                type="button"
                class="lang-chip {lang === l.code ? 'active' : ''}"
                onclick={() => onChangeLang(l.code)}
              >
                {l.label}
              </button>
            {/each}
          </div>
        </div>
      </div>

      <div style="margin-top:24px;padding-top:16px;border-top:1px solid var(--hairline);">
        <div class="drawer-regions">
          {#each ORIGIN_CHOICES.filter((o) => o.id !== 'other') as r (r.id)}
            <span class="drawer-region-item">
              <span>{r.flag}</span>
              <span>{t(dict, `region_${r.id}`)}</span>
            </span>
          {/each}
        </div>
      </div>
    </div>
  </div>
{/if}
