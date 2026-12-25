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
      <h1 style="font-size:28px;letter-spacing:-0.025em;margin:0 0 12px;">{t(appState.dict, 'aboutTitle')}</h1>
      <p>{t(appState.dict, 'aboutP1')}</p>

      <h2>{t(appState.dict, 'aboutH2Origin')}</h2>
      <p>{t(appState.dict, 'aboutP2')}</p>

      <h2>{t(appState.dict, 'aboutH2Method')}</h2>
      <p>{t(appState.dict, 'aboutP3')}</p>

      <h2>{t(appState.dict, 'aboutH2License')}</h2>
      <p>{t(appState.dict, 'aboutP4')}</p>

      <div style="margin-top:20px;display:flex;gap:10px;flex-wrap:wrap;">
        <button type="button" class="btn-primary" onclick={() => appState.openSession('notes')}>
          <Icon name="pen-tool" size={14} />
          <span>{t(appState.dict, 'startDrawing')}</span>
        </button>
        <a href={`/char/${encodeURIComponent('愛')}`} class="btn-ghost">
          <span>{t(appState.dict, 'inspectAi')}</span>
        </a>
        <button
          type="button"
          id="about-download-font-btn"
          class="btn-ghost"
          disabled={appState.downloadingFont}
          onclick={() => appState.triggerDownloadFont('about')}
        >
          <Icon name="download" size={14} />
          <span>{appState.downloadingFont ? t(appState.dict, 'buildingFont') : t(appState.dict, 'downloadFont')}</span>
        </button>
        {#if stripeUrl}
          <a href="/donations" id="about-donations-btn" class="btn-ghost">
            <Icon name="coffee" size={14} />
            <span>{t(appState.dict, 'navDonations')}</span>
          </a>
        {/if}
        <a class="btn-ghost" href="https://github.com/evan1liu/sinosphere-sans" target="_blank" rel="noreferrer">
          <span>{t(appState.dict, 'viewOnGitHub')}</span>
        </a>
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
