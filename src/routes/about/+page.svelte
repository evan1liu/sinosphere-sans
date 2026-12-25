<script lang="ts">
  import type { PageData } from './$types';
  import { getAppState } from '$lib/state/appState.svelte';
  import { getStripeDonationUrl } from '$lib/domain/donations';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { t } from '$lib/i18n';
  import GlyphSvg from '$lib/components/GlyphSvg.svelte';
  import Icon from '$lib/components/Icon.svelte';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();

  const stripeUrl = getStripeDonationUrl();
  const aiEntry = $derived(appState.logoAtlas['U+611B']);
  const liveStrokes = $derived(data.aiGlyph?.meanStrokes?.length ? data.aiGlyph.meanStrokes : aiEntry?.s || []);
  const liveOrder = $derived(data.aiGlyph?.consensusOrder?.length ? data.aiGlyph.consensusOrder : aiEntry?.o || null);
  const liveCount = $derived(data.aiGlyph?.drawingCount || aiEntry?.n || 0);
  const liveShare = $derived(data.aiGlyph?.dominantShare || aiEntry?.sh || 0);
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

  <div class="manifesto-grid">
    <article class="manifesto-prose">
      <h1 style="font-size:28px;letter-spacing:-0.025em;margin:0 0 14px;">{t(appState.dict, 'aboutTitle')}</h1>

      <div class="about-hero-actions">
        <a
          id="about-github-cta"
          class="about-github-btn"
          href="https://github.com/evan1liu/sinosphere-sans"
          target="_blank"
          rel="noopener noreferrer"
        >
          <Icon name="github" size={18} />
          <span>{t(appState.dict, 'starOnGitHub')}</span>
          <Icon name="arrow-up-right" size={16} />
        </a>
        <a
          id="about-download-font-btn"
          class="about-download-btn"
          href="/api/font.ttf"
          download="SinosphereSans-Regular.ttf"
          onclick={() => appState.notifyFontDownload('about')}
        >
          <Icon name="download" size={16} />
          <span>{t(appState.dict, 'downloadFont')}</span>
        </a>
      </div>

      <p>{t(appState.dict, 'aboutP1')}</p>

      <h2>{t(appState.dict, 'aboutH2Origin')}</h2>
      <p>{t(appState.dict, 'aboutP2')}</p>

      <h2>{t(appState.dict, 'aboutH2Method')}</h2>
      <p>{t(appState.dict, 'aboutP3')}</p>

      <h2>{t(appState.dict, 'aboutH2License')}</h2>
      <p>{t(appState.dict, 'aboutP4')}</p>
      <p class="about-ext-font-credit">
        {t(appState.dict, 'aboutExtFontCreditPrefix')}{' '}
        <a href="/api/ext-font/v2/OFL.txt" target="_blank" rel="noreferrer">SIL OFL 1.1</a>{t(appState.dict, 'aboutExtFontCreditSuffix')}
      </p>

      <div class="about-secondary-actions">
        <button type="button" class="btn-ghost" onclick={() => appState.openSession('notes')}>
          <Icon name="pen-tool" size={14} />
          <span>{t(appState.dict, 'startDrawing')}</span>
        </button>
        <a href={`/char/${encodeURIComponent('愛')}`} class="btn-ghost">
          <span>{t(appState.dict, 'inspectAi')}</span>
        </a>
        {#if stripeUrl}
          <a href="/donations" id="about-donations-btn" class="btn-ghost">
            <Icon name="coffee" size={14} />
            <span>{t(appState.dict, 'navDonations')}</span>
          </a>
        {/if}
      </div>
    </article>

    <aside class="lab-panel" style="position:sticky;top:76px;">
      <div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:var(--ink-muted);margin-bottom:8px;">
        <span>{t(appState.dict, 'liveSpecimen')}</span>
        <span style="font-size:13px;color:var(--ink);letter-spacing:0;">愛 🇯🇵🇹🇼🇭🇰</span>
      </div>
      <a
        href={`/char/${encodeURIComponent('愛')}`}
        style="display:block;width:100%;aspect-ratio:1/1;background:#fdfcf9;border:1px solid var(--hairline);border-radius:8px;padding:12px;"
      >
        {#if liveStrokes.length > 0}
          <GlyphSvg strokes={liveStrokes} order={liveOrder} strokeWidth={STROKE_WIDTH.STANDARD} showGrid="tian" colorByOrder animateWave />
        {:else}
          <div style="display:flex;align-items:center;justify-content:center;height:100%;font-size:120px;color:var(--ink-ghost);">愛</div>
        {/if}
      </a>
      <p style="font-size:12.5px;color:var(--ink-soft);margin-top:10px;line-height:1.5;">
        {liveCount > 0
          ? t(appState.dict, 'specimenLive', { n: liveCount.toLocaleString(), share: liveShare })
          : t(appState.dict, 'specimenEmpty')}
      </p>
    </aside>
  </div>
</main>

<style>
  .about-hero-actions { display: flex; flex-wrap: wrap; align-items: stretch; gap: 10px; margin: 0 0 22px; }
  .about-github-btn,
  .about-download-btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 9px;
    min-height: 46px; padding: 11px 22px; border-radius: var(--radius-md);
    border: 1.5px solid var(--ink); font-size: 14.5px; font-weight: 600;
    letter-spacing: -0.01em; text-decoration: none; cursor: pointer;
    transition: background 0.15s ease, transform 0.14s ease, box-shadow 0.15s ease;
  }
  .about-github-btn { background: var(--ink); color: #fff; box-shadow: 0 6px 20px rgba(22, 22, 20, 0.14), 0 1px 2px rgba(22, 22, 20, 0.08); }
  .about-github-btn:hover { background: #2b2a26; transform: translateY(-1px); box-shadow: 0 10px 24px rgba(22, 22, 20, 0.18); }
  .about-download-btn { background: var(--surface); color: var(--ink); box-shadow: 0 4px 14px rgba(22, 22, 20, 0.06); }
  .about-download-btn:hover { background: var(--paper-deep); transform: translateY(-1px); box-shadow: 0 8px 20px rgba(22, 22, 20, 0.1); }
  .about-github-btn:active, .about-download-btn:active { transform: translateY(0); }
  .about-secondary-actions { margin-top: 20px; display: flex; gap: 10px; flex-wrap: wrap; }
  .about-ext-font-credit { font-size: 12.5px; color: var(--ink-muted); line-height: 1.6; }
  .about-ext-font-credit a { color: var(--ink-soft); text-decoration: underline; text-underline-offset: 2px; }
  .about-ext-font-credit a:hover { color: var(--seal); }
  @media (max-width: 560px) {
    .about-hero-actions { flex-direction: column; }
    .about-github-btn, .about-download-btn { width: 100%; }
  }
</style>
