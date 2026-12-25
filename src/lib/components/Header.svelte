<script lang="ts">
  import { page } from '$app/state';
  import { LANGUAGES, TOTAL_CATALOG_COUNT } from '$lib/constants';
  import { getStripeDonationUrl } from '$lib/domain/donations';
  import { trackEvent } from '$lib/utils/telemetry';
  import { t, type Dict } from '$lib/i18n';
  import type { AtlasEntry, LangCode } from '$lib/types';
  import LiveLogoWordmark from './LiveLogoWordmark.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    lang: LangCode;
    dict: Dict;
    atlas: Record<string, AtlasEntry>;
    totalDrawings: number;
    uniqueDrawn: number;
    downloadingFont?: boolean;
    onChangeLang: (lang: LangCode) => void;
    onDownloadFont: () => void;
  }

  let {
    lang,
    dict,
    atlas,
    totalDrawings,
    uniqueDrawn,
    downloadingFont = false,
    onChangeLang,
    onDownloadFont,
  }: Props = $props();

  let menuOpen = $state(false);
  const stripeUrl = getStripeDonationUrl();
  const pathname = $derived(page.url.pathname);
  const isHome = $derived(pathname === '/');

  const NAV_ITEMS = [
    { href: '/', labelKey: 'navMatrix', match: (p: string) => p === '/' || p.startsWith('/char/') },
    { href: '/letter', labelKey: 'navLetter', match: (p: string) => p === '/letter' || p.startsWith('/l/') },
    { href: '/history', labelKey: 'navHistory', match: (p: string) => p === '/history' },
    { href: '/contributors', labelKey: 'navContributors', match: (p: string) => p.startsWith('/contributors') },
    { href: '/about', labelKey: 'navNotes', match: (p: string) => p === '/about' },
    ...(stripeUrl ? [{ href: '/donations', labelKey: 'navDonations', match: (p: string) => p === '/donations' }] : []),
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
        <LiveLogoWordmark {atlas} />
      </a>
    </div>

    <div class="header-right">
      {#if isHome}
        <div class="counter-pill" id="homepage-char-progress" aria-live="polite">
          <span class="counter-num">{uniqueDrawn.toLocaleString()}</span>
          <span> / {TOTAL_CATALOG_COUNT.toLocaleString()}</span>
        </div>
      {:else}
        <div class="counter-pill" aria-live="polite">
          <span class="counter-num">{totalDrawings.toLocaleString()}</span>{' '}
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
              <span>{t(dict, item.labelKey)}</span>
            </a>
          {/each}

          <button
            type="button"
            id="drawer-download-font-btn"
            class="drawer-nav-item"
            disabled={downloadingFont}
            onclick={() => {
              menuOpen = false;
              onDownloadFont();
            }}
          >
            <span style="display:inline-flex;align-items:center;gap:8px;">
              <Icon name="download" size={15} />
              <span>{downloadingFont ? t(dict, 'buildingFont') : t(dict, 'downloadFont')}</span>
            </span>
          </button>
        </nav>

        <div style="margin-top:24px;padding-top:16px;border-top:1px solid var(--hairline);">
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
        <div style="font-size:11px;color:var(--ink-muted);line-height:1.5;">
          {t(dict, 'footerRegions')}
        </div>
      </div>
    </div>
  </div>
{/if}
