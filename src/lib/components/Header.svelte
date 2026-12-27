<script lang="ts">
  import { page } from '$app/state';
  import { LANGUAGES, ORIGIN_CHOICES, TOTAL_CATALOG_COUNT } from '$lib/constants';
  import { getStripeDonationUrl } from '$lib/domain/donations';
  import { trackEvent } from '$lib/utils/telemetry';
  import type { ThemeMode } from '$lib/utils/theme';
  import { t, type Dict } from '$lib/i18n';
  import { formatCount } from '$lib/utils/formatNumber';
  import type { AtlasEntry, LangCode } from '$lib/types';
  import LiveLogoWordmark from './LiveLogoWordmark.svelte';
  import Icon, { type IconName } from './Icon.svelte';

  interface Props {
    lang: LangCode;
    dict: Dict;
    atlas: Record<string, AtlasEntry>;
    totalDrawings: number;
    uniqueDrawn: number;
    themeMode: ThemeMode;
    isDark: boolean;
    onChangeLang: (lang: LangCode) => void;
    onChangeTheme: (mode: ThemeMode) => void;
  }

  let {
    lang,
    dict,
    atlas,
    totalDrawings,
    uniqueDrawn,
    themeMode,
    isDark,
    onChangeLang,
    onChangeTheme,
  }: Props = $props();

  const THEME_OPTIONS: ReadonlyArray<{ mode: ThemeMode; labelKey: string; icon: IconName }> = [{ mode: 'system', labelKey: 'themeSystem', icon: 'monitor' }, { mode: 'light', labelKey: 'themeLight', icon: 'sun' }, { mode: 'dark', labelKey: 'themeDark', icon: 'moon' }];

  let menuOpen = $state(false);
  const stripeUrl = getStripeDonationUrl();
  const pathname = $derived(page.url.pathname);
  const isHome = $derived(pathname === '/');

  const NAV_ITEMS = [
    { href: '/', labelKey: 'navMatrix', fallback: 'Characters', match: (p: string) => p === '/' || p.startsWith('/char/') },
    { href: '/play', labelKey: 'navPlay', fallback: 'Draw', match: (p: string) => p.startsWith('/play') },
    { href: '/my-font', labelKey: 'navMyFont', fallback: 'My Font', match: (p: string) => p.startsWith('/my-font') },
    { href: '/letter', labelKey: 'navLetter', fallback: 'Write a Letter', match: (p: string) => p.startsWith('/letter') || p.startsWith('/l/') },
    { href: '/contributors', labelKey: 'navContributors', fallback: 'Contributors', match: (p: string) => p.startsWith('/contributors') || p === '/history' },
    { href: '/about', labelKey: 'navNotes', fallback: 'About', match: (p: string) => p === '/about' },
    ...(stripeUrl ? [{ href: '/donations', labelKey: 'navDonations', fallback: 'Support', match: (p: string) => p === '/donations' }] : []),
  ];

  $effect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') menuOpen = false;
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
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
        <div class="counter-pill" id="homepage-char-progress" aria-live="polite">
          <span class="counter-num">{formatCount(uniqueDrawn)}</span>
          <span> / {formatCount(TOTAL_CATALOG_COUNT)}</span>
        </div>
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
          onclick={() => trackEvent('donate_click', { dim: 'top_bar', lang })}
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
        onclick={() => (menuOpen = true)}
      >
        <Icon name="menu" size={20} />
      </button>
    </div>
  </div>
</header>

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
