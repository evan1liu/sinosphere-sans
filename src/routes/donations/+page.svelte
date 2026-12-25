<script lang="ts">
  import { onMount } from 'svelte';
  import type { PageData } from './$types';
  import { getAppState } from '$lib/state/appState.svelte';
  import { getStripeDonationUrl, isInAppBrowser } from '$lib/domain/donations';
  import { trackEvent } from '$lib/utils/telemetry';
  import { t } from '$lib/i18n';
  import Icon from '$lib/components/Icon.svelte';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();

  const stripeUrl = getStripeDonationUrl();
  let inAppWebView = $state(false);
  onMount(() => {
    inAppWebView = isInAppBrowser();
  });
  const totalDrawings = $derived(Number(appState.stats.totalDrawings || 0));
  const totalContributors = $derived(Number(appState.stats.totalContributors || 0));
  const peopleParts = $derived(t(appState.dict, 'peopleUnit', { n: '__N__' }).split('__N__'));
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

<main class="page-container">
  <a href="/" class="page-back-btn">
    <Icon name="arrow-left" size={15} />
    <span>{t(appState.dict, 'back')}</span>
  </a>

  <div class="donations-shell">
    <header class="donations-header">
      <h1 class="donations-title">{t(appState.dict, 'navDonations')}</h1>
      <p class="donations-lead">{t(appState.dict, 'donationsLead')}</p>
      <div class="donations-creator">
        <img
          src="/evan-starship.webp"
          alt="Evan Liu"
          width="60"
          height="60"
          loading="eager"
          decoding="async"
          class="donations-creator-avatar"
        />
        <p class="donations-creator-row">
          {t(appState.dict, 'donationsCreatorPrefix')}
          <a href="https://x.com/evan123liu" target="_blank" rel="noopener noreferrer" class="donations-creator-link">@evan123liu</a>
        </p>
      </div>
    </header>

    {#if totalDrawings > 0}
      <div class="donations-metrics">
        <span class="donations-metric">
          <strong>{totalDrawings.toLocaleString()}</strong> {t(appState.dict, 'drawings')}
        </span>
        {#if totalContributors > 0}
          <span class="donations-metric">
            {#each peopleParts as part, i (i)}
              {#if i === 1}<strong>{totalContributors.toLocaleString()}</strong>{/if}{part}
            {/each}
          </span>
        {/if}
      </div>
    {/if}

    <section class="lab-panel donations-card">
      <p class="donations-infra-note">{t(appState.dict, 'donationsFactInfra')}</p>
      <div class="donations-actions">
        {#if stripeUrl}
          <a
            id="donations-stripe-cta"
            class="btn-primary donations-primary-btn"
            href={stripeUrl}
            target="_blank"
            rel="noopener noreferrer"
            onclick={() => trackEvent('donate_click', { dim: 'donations_page', lang: appState.lang })}
          >
            <Icon name="coffee" size={15} />
            <span>{t(appState.dict, 'donateViaStripe')}</span>
            <Icon name="arrow-up-right" size={15} />
          </a>
        {:else}
          <button id="donations-stripe-cta" type="button" class="btn-primary donations-primary-btn" disabled title={t(appState.dict, 'donationsPendingStripe')}>
            <Icon name="coffee" size={15} />
            <span>{t(appState.dict, 'donateViaStripe')}</span>
          </button>
        {/if}
        <a class="btn-ghost" href="https://github.com/evan1liu/sinosphere-sans" target="_blank" rel="noopener noreferrer">
          <Icon name="github" size={14} />
          <span>{t(appState.dict, 'viewOnGitHub')}</span>
          <Icon name="arrow-up-right" size={14} />
        </a>
      </div>
      {#if stripeUrl && inAppWebView}
        <p class="webview-checkout-hint" id="donations-webview-hint">{t(appState.dict, 'webviewCheckoutHint')}</p>
      {/if}
      {#if !stripeUrl}
        <p class="donations-pending-note">{t(appState.dict, 'donationsPendingStripe')}</p>
      {/if}
    </section>

    <div class="donations-actions">
      <button type="button" class="btn-ghost" onclick={() => appState.openSession('donations')}>
        <Icon name="pen-tool" size={14} />
        <span>{t(appState.dict, 'startDrawing')}</span>
      </button>
      <a
        id="donations-download-font-btn"
        href="/api/font.ttf"
        download="SinosphereSans-Regular.ttf"
        class="btn-ghost"
        onclick={() => appState.notifyFontDownload('donations')}
      >
        <Icon name="download" size={14} />
        <span>{t(appState.dict, 'downloadFont')}</span>
      </a>
    </div>
  </div>
</main>

<style>
  .donations-creator {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 8px;
  }
  .donations-creator-avatar {
    width: 60px;
    height: 60px;
    flex-shrink: 0;
    display: block;
    border-radius: 50%;
    object-fit: cover;
    object-position: center;
    border: 1px solid var(--hairline);
    background: var(--paper-deep);
  }
  .donations-creator .donations-creator-row {
    margin: 0;
    line-height: 1.45;
    min-width: 0;
  }
  .donations-infra-note {
    margin: 0;
    font-size: 13.5px;
    color: var(--ink-soft);
    line-height: 1.55;
    text-wrap: balance;
  }
</style>
