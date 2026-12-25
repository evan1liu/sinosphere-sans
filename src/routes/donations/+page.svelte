<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { page } from '$app/state';
  import type { PageData } from './$types';
  import { getAppState } from '$lib/state/appState.svelte';
  import {
    DONATION_CURRENCIES,
    DONATION_CURRENCY_MAP,
    currencyForLangSwitch,
    detectDonationCurrency,
    formatDonationAmount,
    getDonationUiCopy,
    getStripeDonationUrl,
    isInAppBrowser,
    isValidDonationUrl,
    validateDonationAmount,
    type DonationCurrency,
    type DonationValidationError,
  } from '$lib/domain/donations';
  import { trackEvent } from '$lib/utils/telemetry';
  import { t } from '$lib/i18n';
  import Icon from '$lib/components/Icon.svelte';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();

  const stripeUrl = getStripeDonationUrl();
  const initialLang = untrack(() => appState.lang);
  const initialOrigin = untrack(() => appState.selectedOriginId);
  const initialCurrency = untrack(() =>
    detectDonationCurrency(data.detectedCountry, appState.lang, appState.selectedOriginId) ?? data.detectedCurrency
  );

  let currency = $state<DonationCurrency>(initialCurrency);
  let amountInput = $state<string>(String(DONATION_CURRENCY_MAP[initialCurrency].defaultAmount));
  let lastLang = $state(initialLang);
  let lastOrigin = $state(initialOrigin);
  let userSelectedCurrency = $state(false);
  let userEditedAmount = $state(false);
  let submitting = $state(false);
  let errorMsg = $state('');
  let fallbackHref = $state('');
  let inAppWebView = $state(false);
  let amountInputEl = $state<HTMLInputElement | null>(null);

  const activeSpec = $derived(DONATION_CURRENCY_MAP[currency]);
  const uiCopy = $derived(getDonationUiCopy(appState.lang));
  const customCheckoutEnabled = $derived(Boolean(data.customCheckoutEnabled));
  const showThanks = $derived(Boolean(data.thanks) || page.url.searchParams.get('thanks') === '1');

  function applyAutoCurrency(next: DonationCurrency): void {
    if (next === currency) return;
    currency = next;
    if (!userEditedAmount) amountInput = String(DONATION_CURRENCY_MAP[next].defaultAmount);
    errorMsg = '';
    fallbackHref = '';
  }

  $effect(() => {
    const nextOrigin = appState.selectedOriginId;
    if (nextOrigin !== lastOrigin) {
      lastOrigin = nextOrigin;
      if (!userSelectedCurrency) {
        applyAutoCurrency(detectDonationCurrency(data.detectedCountry, appState.lang, nextOrigin));
      }
    }
  });

  $effect(() => {
    const nextLang = appState.lang;
    if (nextLang !== lastLang) {
      lastLang = nextLang;
      if (!userSelectedCurrency) {
        applyAutoCurrency(currencyForLangSwitch(nextLang, data.detectedCountry));
      }
    }
  });

  function formatValidationError(code: DonationValidationError, cur: DonationCurrency): string {
    const spec = DONATION_CURRENCY_MAP[cur];
    if (code === 'amount_too_low') return uiCopy.errTooLow.replace('{min}', formatDonationAmount(spec.min, cur));
    if (code === 'amount_too_high') return uiCopy.errTooHigh.replace('{max}', formatDonationAmount(spec.max, cur));
    return uiCopy.errInvalidAmount;
  }

  function selectCurrency(next: DonationCurrency): void {
    if (next === currency || submitting) return;
    const prevDefault = String(DONATION_CURRENCY_MAP[currency].defaultAmount);
    currency = next;
    userSelectedCurrency = true;
    const trimmed = amountInput.trim();
    if (!userEditedAmount || !trimmed || trimmed === prevDefault || !validateDonationAmount(trimmed, next).ok) {
      amountInput = String(DONATION_CURRENCY_MAP[next].defaultAmount);
      userEditedAmount = false;
    }
    errorMsg = '';
    fallbackHref = '';
  }

  function handleAmountInput(event: Event): void {
    amountInput = (event.currentTarget as HTMLInputElement).value;
    userEditedAmount = true;
    errorMsg = '';
    fallbackHref = '';
  }

  async function handleCheckout(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (submitting) return;
    const validation = validateDonationAmount(amountInput, currency);
    if (!validation.ok) {
      errorMsg = formatValidationError(validation.error, currency);
      fallbackHref = '';
      amountInputEl?.focus();
      return;
    }
    errorMsg = '';
    fallbackHref = '';
    submitting = true;
    trackEvent('donate_click', { dim: 'donations_page', lang: appState.lang });

    try {
      const res = await fetch('/api/donate/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: validation.amount, currency: validation.currency, lang: appState.lang }),
      });
      const payload = (await res.json().catch(() => null)) as {
        url?: string;
        error?: string;
        fallbackUrl?: string;
      } | null;

      if (res.ok && payload?.url && isValidDonationUrl(payload.url)) {
        window.location.assign(payload.url);
        return;
      }
      if (res.status === 400 && (payload?.error === 'amount_too_low' || payload?.error === 'amount_too_high' || payload?.error === 'invalid_amount' || payload?.error === 'invalid_currency')) {
        errorMsg = formatValidationError(payload.error, currency);
        submitting = false;
        amountInputEl?.focus();
        return;
      }
      errorMsg = uiCopy.errGeneric;
      fallbackHref = payload?.fallbackUrl && isValidDonationUrl(payload.fallbackUrl) ? payload.fallbackUrl : stripeUrl;
      submitting = false;
    } catch {
      errorMsg = uiCopy.errGeneric;
      fallbackHref = stripeUrl;
      submitting = false;
    }
  }

  onMount(() => {
    inAppWebView = isInAppBrowser();
    const onPageShow = () => { submitting = false; };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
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

    {#if showThanks}
      <div class="inline-alert success donations-thanks" id="donations-thanks-banner" role="status">
        <span class="donations-thanks-icon" aria-hidden="true"><Icon name="check" size={16} /></span>
        <div class="donations-thanks-copy">
          <p class="donations-thanks-title">{uiCopy.thanksTitle}</p>
          <p class="donations-thanks-body">{uiCopy.thanksBody}</p>
        </div>
      </div>
    {/if}

    <section class="lab-panel donations-card">
      <p class="donations-infra-note">{t(appState.dict, 'donationsFactInfra')}</p>

      {#if customCheckoutEnabled}
        <form class="donations-form" onsubmit={handleCheckout} novalidate>
          <div class="donations-currency-bar" role="radiogroup" aria-label={uiCopy.currencyLabel}>
            {#each DONATION_CURRENCIES as item (item.code)}
              <button
                type="button"
                role="radio"
                aria-checked={currency === item.code}
                class={currency === item.code ? 'donations-currency-pill active' : 'donations-currency-pill'}
                disabled={submitting}
                onclick={() => selectCurrency(item.code)}
              >
                <span>{item.label}</span>
                <span class="donations-currency-sym">{item.symbol}</span>
              </button>
            {/each}
          </div>

          <div class="donations-submit-row">
            <label class={errorMsg ? 'donations-amount-field invalid' : 'donations-amount-field'}>
              <span class="donations-sr-only">{uiCopy.amountLabel}</span>
              <span class="donations-amount-prefix" aria-hidden="true">{activeSpec.symbol}</span>
              <input
                bind:this={amountInputEl}
                id="donations-amount-input"
                class="donations-amount-input"
                type="text"
                inputmode={activeSpec.zeroDecimal ? 'numeric' : 'decimal'}
                autocomplete="off"
                spellcheck="false"
                placeholder={uiCopy.amountPlaceholder}
                value={amountInput}
                disabled={submitting}
                aria-label={uiCopy.amountLabel}
                aria-invalid={Boolean(errorMsg)}
                oninput={handleAmountInput}
              />
            </label>

            <div class="donations-actions">
              <button id="donations-stripe-cta" type="submit" class="btn-primary donations-primary-btn" disabled={submitting}>
                {#if submitting}
                  <Icon name="loader-2" size={15} class="donations-spinner" />
                  <span>{uiCopy.processing}</span>
                {:else}
                  <Icon name="coffee" size={15} />
                  <span>{uiCopy.ctaLabel}</span>
                  <Icon name="arrow-up-right" size={15} />
                {/if}
              </button>
              <a class="btn-ghost" href="https://github.com/evan1liu/sinosphere-sans" target="_blank" rel="noopener noreferrer">
                <Icon name="github" size={14} />
                <span>{t(appState.dict, 'viewOnGitHub')}</span>
                <Icon name="arrow-up-right" size={14} />
              </a>
            </div>
          </div>

          {#if errorMsg}
            <p class="donations-error" id="donations-amount-error" role="alert">
              <span>{errorMsg}</span>
              {#if fallbackHref}
                <a href={fallbackHref} class="donations-fallback-link" target="_blank" rel="noopener noreferrer">{uiCopy.fallbackLinkLabel}</a>
              {/if}
            </p>
          {/if}
        </form>
      {:else}
        <div class="donations-actions">
          <a
            id="donations-stripe-cta"
            href={stripeUrl}
            target="_blank"
            rel="noopener noreferrer"
            class="btn-primary donations-primary-btn"
            onclick={() => trackEvent('donate_click', { dim: 'donations_page', lang: appState.lang })}
          >
            <Icon name="coffee" size={15} />
            <span>{uiCopy.ctaLabel}</span>
            <Icon name="arrow-up-right" size={15} />
          </a>
          <a class="btn-ghost" href="https://github.com/evan1liu/sinosphere-sans" target="_blank" rel="noopener noreferrer">
            <Icon name="github" size={14} />
            <span>{t(appState.dict, 'viewOnGitHub')}</span>
            <Icon name="arrow-up-right" size={14} />
          </a>
        </div>
      {/if}

      <p class="donations-checkout-note">{uiCopy.checkoutNote}</p>

      {#if inAppWebView}
        <p class="webview-checkout-hint" id="donations-webview-hint">{t(appState.dict, 'webviewCheckoutHint')}</p>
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
  .donations-infra-note { margin: 0; font-size: 13.5px; color: var(--ink-soft); line-height: 1.55; text-wrap: balance; }
  .donations-thanks { display: flex; align-items: flex-start; gap: 10px; padding: 12px 14px; border-radius: var(--radius-md); }
  .donations-thanks-icon { display: inline-flex; margin-top: 2px; flex-shrink: 0; }
  .donations-thanks-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .donations-thanks-title { margin: 0; font-size: 13.5px; font-weight: 600; line-height: 1.4; }
  .donations-thanks-body { margin: 0; font-size: 13px; line-height: 1.45; opacity: 0.9; }
  .donations-form { display: flex; flex-direction: column; gap: 12px; }
  .donations-currency-bar { display: inline-flex; align-items: center; gap: 3px; padding: 3px; width: fit-content; max-width: 100%; background: var(--paper); border: 1px solid var(--hairline); border-radius: 999px; }
  .donations-currency-pill { display: inline-flex; align-items: center; justify-content: center; gap: 4px; padding: 5px 10px; border: 1px solid transparent; border-radius: 999px; background: transparent; color: var(--ink-soft); font-size: 12px; font-weight: 500; line-height: 1.2; white-space: nowrap; transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease; }
  .donations-currency-pill:hover:not(:disabled) { color: var(--ink); background: var(--paper-deep); }
  .donations-currency-pill.active { background: var(--surface); color: var(--ink); border-color: var(--hairline-strong); font-weight: 600; box-shadow: 0 1px 2px rgba(22, 22, 20, 0.06); }
  .donations-currency-pill:disabled { opacity: 0.6; cursor: not-allowed; }
  .donations-currency-sym { font-family: var(--font-mono); font-size: 11px; color: var(--ink-muted); }
  .donations-currency-pill.active .donations-currency-sym { color: var(--ink-soft); }
  .donations-submit-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .donations-amount-field { display: inline-flex; align-items: center; gap: 6px; height: 41px; width: 164px; padding: 0 12px; background: var(--paper); border: 1px solid var(--hairline-strong); border-radius: 999px; transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease; }
  .donations-amount-field:focus-within { background: var(--surface); border-color: var(--ink); box-shadow: 0 0 0 2px rgba(22, 22, 20, 0.08); }
  .donations-amount-field.invalid { border-color: var(--seal-border); background: var(--seal-soft); }
  .donations-amount-prefix { font-family: var(--font-mono); font-size: 13px; font-weight: 500; color: var(--ink-muted); flex-shrink: 0; }
  .donations-amount-input { width: 100%; min-width: 0; border: none; outline: none; background: transparent; font-family: var(--font-mono); font-size: 15px; font-weight: 500; font-variant-numeric: tabular-nums; color: var(--ink); padding: 0; }
  .donations-amount-input::placeholder { font-family: var(--font-ui); font-size: 13px; font-weight: 400; color: var(--ink-muted); }
  .donations-error { margin: 0; font-size: 12.5px; line-height: 1.45; color: #7d2018; display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
  .donations-fallback-link { color: var(--ink); border-bottom: 1px solid var(--hairline-strong); font-weight: 500; }
  .donations-fallback-link:hover { border-bottom-color: var(--ink); }
  .donations-checkout-note { margin: 0; font-size: 12px; line-height: 1.45; color: var(--ink-muted); }
  .donations-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
  :global(.donations-spinner) { animation: donations-spin 0.85s linear infinite; }
  @keyframes donations-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
  @media (max-width: 520px) {
    .donations-currency-bar { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); width: 100%; }
    .donations-currency-pill { padding: 6px 2px; font-size: 11px; }
    .donations-currency-sym { display: none; }
    .donations-amount-field { width: 100%; }
  }
</style>
