<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import { getPaperTheme, getSealTheme, resolveInkStyle, resolveDefaultLetterPaper, formatLetterDate } from '$lib/domain/letterThemes';
  import {
    buildLetterTimeline, buildLetterUrl, decodeLetterPayload, findPendingLookupChars, PUNCT_ALIAS, splitGraphemes, type LetterKerningEntry,
  } from '$lib/utils/letterShare';
  import { planIncrementalPlayback, timelinePlaybackTokens, type PlaybackToken } from '$lib/utils/letterIncremental';
  import { fetchPhraseKerningApi } from '$lib/utils/phraseApi';
  import { getAnonIdSync } from '$lib/utils/identity';
  import { submitDrawingApi } from '$lib/utils/drawApi';
  import { trackEvent } from '$lib/utils/telemetry';
  import { getAppState } from '$lib/state/appState.svelte';
  import { mergeAtlasMap } from '$lib/state/statsMerge';
  import { t, type Dict } from '$lib/i18n';
  import type { AtlasEntry, GlyphMeta, LangCode, LetterData, SubmitDrawingParams, SubmitDrawingResult } from '$lib/types';
  import BackButton from './BackButton.svelte';
  import LetterComposerBar from './LetterComposerBar.svelte';
  import LetterPaper from './LetterPaper.svelte';
  import Icon from './Icon.svelte';
  import '$lib/styles/letter.css';

  const appState = getAppState();

  interface Props {
    lang: LangCode;
    dict: Dict;
    initialLetter?: LetterData | null;
    initialAtlas?: Record<string, AtlasEntry>;
    initialMetaByChar?: Record<string, GlyphMeta>;
  }

  let { lang, dict, initialLetter = null, initialAtlas = {}, initialMetaByChar = {} }: Props = $props();

  const initLetter = untrack(() => initialLetter);
  const initAtlas = untrack(() => initialAtlas);
  const initMetaByChar = untrack(() => initialMetaByChar);

  let atlas = $state<Record<string, AtlasEntry>>({ ...initAtlas });
  let metaByChar = $state<Record<string, GlyphMeta | null>>({ ...initMetaByChar });
  let isReading = $state(Boolean(initLetter?.text));
  let envelopeSealed = $state(Boolean(initLetter?.text));
  let envelopeOpening = $state(false);
  let text = $state(initLetter?.text || '');
  let to = $state(initLetter?.to || '');
  let from = $state(initLetter?.text ? initLetter.from || '' : appState.contributorName || '');
  let paper = $state(initLetter?.paper || resolveDefaultLetterPaper(appState.isDark));
  let paperUserPicked = $state(Boolean(initLetter?.paper));
  let failedLookupChars = $state(new Set<string>());
  let ink = $state(initLetter?.ink || (initLetter?.colorByOrder ? 'order' : 'sumi'));
  let dir = $state<'h' | 'v'>(initLetter?.dir || 'h');
  let seal = $state(initLetter?.seal || 'gong');
  let hydratedKey = initLetter?.id || (initLetter?.text ? `raw:${initLetter.text}` : 'compose');

  $effect(() => {
    const key = initialLetter?.id || (initialLetter?.text ? `raw:${initialLetter.text}` : 'compose');
    if (key === hydratedKey) return;
    hydratedKey = key;
    atlas = { ...initialAtlas };
    metaByChar = { ...initialMetaByChar };
    isReading = Boolean(initialLetter?.text);
    envelopeSealed = Boolean(initialLetter?.text);
    envelopeOpening = false;
    text = initialLetter?.text || '';
    to = initialLetter?.to || '';
    from = initialLetter?.text ? initialLetter.from || '' : appState.contributorName || '';
    paper = initialLetter?.paper || resolveDefaultLetterPaper(appState.isDark);
    paperUserPicked = Boolean(initialLetter?.paper);
    failedLookupChars = new Set();
    ink = initialLetter?.ink || (initialLetter?.colorByOrder ? 'order' : 'sumi');
    dir = initialLetter?.dir || 'h';
    seal = initialLetter?.seal || 'gong';
    inFlightChars.clear();
    retriedIncompleteChars.clear();
  });
  let globalTick = $state(0);
  let playing = $state(false);
  let replayNonce = $state(0);
  /** Exclusive step bound of the current draw-out; later tokens stay fully drawn (Infinity = full replay). */
  let animEnd = $state(Number.POSITIVE_INFINITY);
  let prevPlaybackTokens: PlaybackToken[] = [];
  let shareFeedback = $state('');
  let sharing = $state(false);
  let textareaEl = $state<HTMLTextAreaElement | null>(null);
  let drawMissingMeta = $state<GlyphMeta | null>(null);
  let QuickDrawComp = $state<typeof import('./QuickDrawGlyphModal.svelte').default | null>(null);
  let savedShare = { sig: '', url: '' };
  let kerningMap = $state<Record<string, LetterKerningEntry>>({});
  const inFlightChars = new Set<string>();
  const retriedIncompleteChars = new Set<string>();

  const timeline = $derived(buildLetterTimeline(text, atlas, metaByChar, kerningMap));
  const pendingChars = $derived.by(() => {
    const pending = new Set(findPendingLookupChars(text, metaByChar, new Set(), atlas, retriedIncompleteChars));
    const chars = new Set<string>();
    for (const ch of splitGraphemes(text)) {
      const lookup = PUNCT_ALIAS[ch] || ch;
      if (pending.has(ch) || pending.has(lookup)) {
        if (!failedLookupChars.has(ch) && !failedLookupChars.has(lookup)) chars.add(ch);
      }
    }
    return chars;
  });
  const paperTheme = $derived(getPaperTheme(paper));
  $effect(() => { if (!paperUserPicked && !isReading) paper = resolveDefaultLetterPaper(appState.isDark); });
  const sealTheme = $derived(getSealTheme(seal));
  const inkStyle = $derived(resolveInkStyle(paper, ink));
  const dateLabel = $derived(formatLetterDate(lang));
  const curStepObj = $derived(timeline.steps[Math.min(Math.max(globalTick - 1, 0), Math.max(0, timeline.totalSteps - 1))]);
  const activeDurSec = $derived(curStepObj ? Math.max(0.06, Math.round(curStepObj.drawMs) / 1000) : 0.18);
  const paperStyle = $derived(
    `--lp-bg:${paperTheme.paperBg};--lp-border:${paperTheme.border};--lp-frame:${paperTheme.innerFrame};--lp-rule:${paperTheme.ruleColor};--lp-muted:${paperTheme.mutedText};--lp-head:${paperTheme.headerText};--lp-ink:${inkStyle.strokeColor};`
  );

  const previewLabel = $derived(t(dict, 'letterPreview') !== 'letterPreview' ? t(dict, 'letterPreview') : 'Preview');

  const restartPlayback = () => { globalTick = 1; playing = true; animEnd = Number.POSITIVE_INFINITY; replayNonce += 1; };

  // Composer: whenever the timeline changes (typing, deleting, async glyph lookups, quick-draw saves),
  // draw out ONLY the changed characters; everything already on the paper stays steady.
  $effect.pre(() => {
    const nextTokens = timelinePlaybackTokens(timeline);
    untrack(() => {
      if (!isReading && !envelopeSealed) {
        const plan = planIncrementalPlayback(prevPlaybackTokens, nextTokens, { playing, tick: globalTick, end: animEnd });
        playing = plan.playing; globalTick = plan.tick; animEnd = plan.end;
      }
      prevPlaybackTokens = nextTokens;
    });
  });

  function handlePreview(): void {
    if (timeline.totalSteps === 0) return;
    restartPlayback();
    const paperEl = document.querySelector<HTMLElement>('.letter-page .letter-paper');
    if (!paperEl) return;
    const rect = paperEl.getBoundingClientRect();
    if (rect.top < 0 || rect.top > window.innerHeight - 120) {
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      paperEl.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    }
  }

  onMount(() => {
    if (!initialLetter && window.location.hash.startsWith('#letter=')) {
      const decoded = decodeLetterPayload(window.location.hash);
      if (decoded?.text) {
        isReading = true; envelopeSealed = true; text = decoded.text; to = decoded.to || '';
        from = decoded.from || ''; if (decoded.paper) { paper = decoded.paper; paperUserPicked = true; } ink = decoded.ink || 'sumi';
        dir = decoded.dir || 'h'; seal = decoded.seal || 'gong';
      }
    } else if (!initialLetter) {
      const sp = new URLSearchParams(window.location.search);
      const qText = sp.get('text')?.trim();
      if (qText) {
        text = qText;
        if (sp.get('dir') === 'v') dir = 'v';
        restartPlayback();
      }
    }
  });

  $effect(() => {
    const activeDir = dir;
    let cancelled = false;
    fetchPhraseKerningApi(activeDir)
      .then((res) => { if (!cancelled && res?.ok && res.pairs) kerningMap = res.pairs; })
      .catch(() => { /* ignore when kerning API is empty or unavailable */ });
    return () => { cancelled = true; };
  });

  $effect(() => {
    const needed = findPendingLookupChars(text, metaByChar, inFlightChars, atlas, retriedIncompleteChars);
    if (needed.length === 0) return;
    const timer = setTimeout(() => {
      const batch = findPendingLookupChars(text, metaByChar, inFlightChars, atlas, retriedIncompleteChars);
      if (batch.length === 0) return;
      for (const ch of batch) {
        if (ch in metaByChar) retriedIncompleteChars.add(ch);
        inFlightChars.add(ch);
      }
      fetch(`/api/glyph-meta?chars=${encodeURIComponent(batch.join(''))}&atlas=1`)
        .then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.json();
        })
        .then((res: { ok?: boolean; byChar?: Record<string, GlyphMeta>; atlas?: Record<string, AtlasEntry> }) => {
          if (!res?.ok) throw new Error('Glyph lookup failed');
          const nextMeta: Record<string, GlyphMeta | null> = { ...metaByChar };
          for (const ch of batch) nextMeta[ch] = res.byChar?.[ch] ?? null;
          metaByChar = nextMeta;
          if (res.atlas && Object.keys(res.atlas).length > 0) atlas = mergeAtlasMap(atlas, res.atlas);
        })
        .catch(() => { failedLookupChars = new Set([...failedLookupChars, ...batch]); })
        .finally(() => {
          for (const ch of batch) inFlightChars.delete(ch);
        });
    }, 120);
    return () => clearTimeout(timer);
  });

  $effect(() => {
    if (!playing || timeline.totalSteps === 0 || envelopeSealed) return;
    const cur = timeline.steps[Math.min(Math.max(globalTick - 1, 0), timeline.totalSteps - 1)];
    if (!cur) return;
    if (globalTick >= Math.min(animEnd, timeline.totalSteps)) {
      const done = setTimeout(() => (playing = false), cur.drawMs + 80);
      return () => clearTimeout(done);
    }
    const timer = setTimeout(() => (globalTick = Math.min(animEnd, timeline.totalSteps, globalTick + 1)), Math.max(45, cur.drawMs + cur.gapMs));
    return () => clearTimeout(timer);
  });

  function handleOpenEnvelope(): void {
    if (envelopeOpening) return;
    envelopeOpening = true;
    setTimeout(() => {
      envelopeSealed = false; envelopeOpening = false;
      if (timeline.totalSteps > 0) restartPlayback();
    }, 460);
  }

  function handleCreateOwn(): void {
    isReading = false; envelopeSealed = false; text = ''; to = ''; from = appState.contributorName || '';
    paperUserPicked = false; paper = resolveDefaultLetterPaper(appState.isDark); failedLookupChars = new Set();
    globalTick = 0; playing = false;
    void goto('/letter', { replaceState: true });
    setTimeout(() => textareaEl?.focus(), 40);
  }

  async function openQuickDraw(meta: GlyphMeta): Promise<void> {
    if (!QuickDrawComp) QuickDrawComp = (await import('./QuickDrawGlyphModal.svelte')).default;
    drawMissingMeta = meta;
  }

  async function handleQuickSubmit(params: SubmitDrawingParams): Promise<SubmitDrawingResult> {
    const res = await submitDrawingApi(params);
    if (res.ok) {
      trackEvent('quick_draw_submitted', { dim: params.region || 'other', lang });
      if (res.atlasEntry) {
        atlas = { ...atlas, [params.glyphId]: res.atlasEntry };
        appState.notifyDrawingSaved(params.glyphId, res.atlasEntry);
      }
      if (res.stats) appState.mergeStats(res.stats);
    }
    return res;
  }

  async function handleShareLetter(): Promise<void> {
    if (!text.trim() || sharing) return;
    const payload = { text, to, from, paper, ink, dir, seal, colorByOrder: ink === 'order' };
    let shareUrl = initialLetter?.id && isReading ? `${window.location.origin}/l/${initialLetter.id}` : '';
    const sig = JSON.stringify(payload);
    if (!shareUrl && savedShare.sig === sig && savedShare.url) shareUrl = savedShare.url;
    if (!shareUrl) {
      sharing = true;
      try {
        const res = (await fetch('/api/letters', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
          body: JSON.stringify({ ...payload, anonId: getAnonIdSync() }),
        }).then((r) => r.json())) as { ok?: boolean; id?: string; url?: string };
        if (res?.ok && (res.id || res.url)) {
          shareUrl = res.id ? `${window.location.origin}/l/${res.id}` : res.url!;
          savedShare = { sig, url: shareUrl };
        }
      } catch { /* fallback below */ } finally { sharing = false; }
    }
    if (!shareUrl) shareUrl = buildLetterUrl(payload);
    trackEvent('share_click', { dim: 'letter_link', lang });
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({ title: t(dict, 'brandNative'), url: shareUrl });
        trackEvent('share_success', { dim: 'letter_link', lang });
        return;
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      trackEvent('share_success', { dim: 'letter_link', lang });
      shareFeedback = t(dict, 'letterLinkCopied');
      setTimeout(() => (shareFeedback = ''), 2600);
    } catch { window.prompt(t(dict, 'letterShareLink'), shareUrl); }
  }
</script>

<main class="page-container letter-page">
  <h1 class="sr-only">{t(dict, 'navLetter')}</h1>
  <BackButton fallbackHref="/" id="letter-back-btn" label={t(dict, 'back')} />

  {#if !isReading}
    <LetterComposerBar
      {dict} {text} {to} {from} {paper} {ink} {dir} {seal} bind:textareaEl
      onTextChange={(v) => { text = v; failedLookupChars = new Set(); }}
      onToChange={(v) => (to = v)} onFromChange={(v) => (from = v)} onPaperChange={(v) => { paper = v; paperUserPicked = true; }}
      onInkChange={(v) => (ink = v)} onToggleDir={() => (dir = dir === 'h' ? 'v' : 'h')} onSealChange={(v) => (seal = v)}
    />
  {/if}

  {#if envelopeSealed}
    <div
      class="letter-envelope is-{paper} {envelopeOpening ? 'is-opening' : ''}" style={paperStyle}
      onclick={handleOpenEnvelope} role="button" tabindex="0"
      onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleOpenEnvelope(); } }}
      aria-label={t(dict, 'letterEnvelopeTap')}
    >
      <div class="envelope-flap"></div>
      <div class="envelope-body">
        {#if to.trim()}<div class="envelope-to">{t(dict, 'letterSalutation', { name: to.trim() })}</div>{/if}
        <div class="envelope-seal is-{sealTheme.shape}" style="background:{sealTheme.bg};"><span>{sealTheme.char}</span></div>
        <div class="envelope-meta">
          {#if from.trim()}<span class="envelope-from">{from.trim()}</span>{/if}
          <span class="envelope-tap">{t(dict, 'letterEnvelopeTap')}</span>
        </div>
      </div>
    </div>
  {:else}
    <LetterPaper {dict} {paper} {dir} {paperStyle} {dateLabel} {to} {from} {sealTheme} {inkStyle} {timeline} {playing} {globalTick} {animEnd} {replayNonce} {activeDurSec} {pendingChars} onDrawMissing={openQuickDraw} />
  {/if}

  <div class="letter-toolbar">
    {#if isReading && !envelopeSealed}
      <button type="button" id="letter-replay-btn" class="btn-ghost" disabled={timeline.totalSteps === 0} onclick={() => timeline.totalSteps > 0 && restartPlayback()}>
        <Icon name="play" size={14} /><span>{t(dict, 'replayRun')}</span>
      </button>
    {/if}
    {#if !isReading && !envelopeSealed}
      <button type="button" id="letter-preview-btn" class="btn-ghost" disabled={timeline.totalSteps === 0} onclick={handlePreview}>
        <Icon name="play" size={14} /><span>{previewLabel}</span>
      </button>
      <button type="button" class="btn-ghost" disabled={!text.trim()} onclick={() => (envelopeSealed = true)}>
        <Icon name="mail" size={14} /><span>{t(dict, 'letterPreviewEnvelope')}</span>
      </button>
    {/if}
    <button type="button" id="letter-share-btn" class={isReading ? 'btn-ghost' : 'btn-seal'} disabled={!text.trim() || sharing} onclick={handleShareLetter}>
      <Icon name="share-2" size={14} /><span>{shareFeedback || t(dict, 'letterShareLink')}</span>
    </button>
    {#if isReading}
      <button type="button" id="letter-create-own-btn" class="btn-primary" onclick={handleCreateOwn}>
        <Icon name="pen-tool" size={14} /><span>{t(dict, 'letterCreateOwn')}</span>
      </button>
      <button type="button" id="letter-start-drawing-btn" class="btn-seal" onclick={() => appState.openSession()}>
        <Icon name="pen-tool" size={14} /><span>{t(dict, 'startDrawing')}</span>
      </button>
    {/if}
  </div>

  {#if drawMissingMeta && QuickDrawComp}
    <QuickDrawComp
      {lang} {dict} glyphMeta={drawMissingMeta} initialRegion={appState.selectedOriginId} surface="letter"
      onSelectRegion={(rid) => (appState.selectedOriginId = rid)}
      onSubmitDrawing={handleQuickSubmit}
      onClose={(res) => { drawMissingMeta = null; if (res?.ok && isReading) restartPlayback(); }}
    />
  {/if}
</main>
