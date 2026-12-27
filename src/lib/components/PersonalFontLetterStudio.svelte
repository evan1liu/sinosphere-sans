<script lang="ts">
  import { untrack } from 'svelte';
  import { getPaperTheme, getSealTheme, resolveInkStyle, resolveDefaultLetterPaper, formatLetterDate } from '$lib/domain/letterThemes';
  import { charToGlyphId, collectUncachedChars, isPanSinosphereChar } from '$lib/domain/personalFontSession';
  import type { PersonalFontReference, PersonalFontRegion } from '$lib/domain/personalFontTypes';
  import { buildLetterTimeline } from '$lib/utils/letterShare';
  import { planIncrementalPlayback, timelinePlaybackTokens, type PlaybackToken } from '$lib/utils/letterIncremental';
  import type { PersonalFontEngine } from '$lib/utils/personalFontEngine';
  import { t, type Dict } from '$lib/i18n';
  import { getAppState } from '$lib/state/appState.svelte';
  import type { AtlasEntry, GlyphMeta, LangCode } from '$lib/types';
  import LetterComposerBar from './LetterComposerBar.svelte';
  import LetterPaper from './LetterPaper.svelte';
  import Icon from './Icon.svelte';
  import '$lib/styles/letter.css';

  interface Props {
    lang: LangCode;
    dict: Dict;
    engine: PersonalFontEngine;
    region: PersonalFontRegion;
    samples: PersonalFontReference[];
    displayName: string;
  }

  let { lang, dict, engine, region, samples, displayName }: Props = $props();

  const PREVIEW_DEBOUNCE_MS = 90;
  const appState = getAppState();

  // The letter starts empty; the signature is pre-filled with the writer's name.
  let text = $state('');
  let to = $state('');
  let from = $state(untrack(() => displayName.trim()));
  let paper = $state(resolveDefaultLetterPaper(appState.isDark));
  let paperUserPicked = $state(false);
  let failedChars = $state(new Set<string>());
  let ink = $state('sumi');
  let dir = $state<'h' | 'v'>('h');
  let seal = $state('gong');
  let textareaEl = $state<HTMLTextAreaElement | null>(null);

  /** Glyphs decoded in the writer's style, keyed like the community atlas so LetterPaper renders them natively. */
  let personalAtlas = $state<Record<string, AtlasEntry>>({});
  let metaByChar = $state<Record<string, GlyphMeta | null>>({});
  let previewError = $state('');
  /** Characters already requested from the worker (in flight or resolved) — never decoded twice for the same style. */
  const requested = new Set<string>();
  let styleEpoch = $state(0);
  let prevStyleSig = untrack(() => `${region}:${samples.length}:${samples[samples.length - 1]?.glyphId ?? ''}`);

  $effect(() => {
    const sig = `${region}:${samples.length}:${samples[samples.length - 1]?.glyphId ?? ''}`;
    if (sig !== prevStyleSig) {
      prevStyleSig = sig;
      requested.clear();
      personalAtlas = {};
      metaByChar = {};
      failedChars = new Set();
      styleEpoch += 1;
    }
  });

  let envelopeSealed = $state(false);
  let envelopeOpening = $state(false);
  let globalTick = $state(0);
  let playing = $state(false);
  let replayNonce = $state(0);
  let animEnd = $state(Number.POSITIVE_INFINITY);
  let prevPlaybackTokens: PlaybackToken[] = [];

  const timeline = $derived(buildLetterTimeline(text, personalAtlas, metaByChar));
  const pendingChars = $derived(new Set(Array.from(text).filter((ch) => isPanSinosphereChar(ch) && !(ch in metaByChar) && !failedChars.has(ch))));
  $effect(() => { if (!paperUserPicked) paper = resolveDefaultLetterPaper(appState.isDark); });
  const paperTheme = $derived(getPaperTheme(paper));
  const sealTheme = $derived(getSealTheme(seal));
  const inkStyle = $derived(resolveInkStyle(paper, ink));
  const dateLabel = $derived(formatLetterDate(lang));
  const curStepObj = $derived(timeline.steps[Math.min(Math.max(globalTick - 1, 0), Math.max(0, timeline.totalSteps - 1))]);
  const activeDurSec = $derived(curStepObj ? Math.max(0.06, Math.round(curStepObj.drawMs) / 1000) : 0.18);
  const paperStyle = $derived(
    `--lp-bg:${paperTheme.paperBg};--lp-border:${paperTheme.border};--lp-frame:${paperTheme.innerFrame};--lp-rule:${paperTheme.ruleColor};--lp-muted:${paperTheme.mutedText};--lp-head:${paperTheme.headerText};--lp-ink:${inkStyle.strokeColor};`
  );
  const attribution = $derived(
    displayName.trim() ? t(dict, 'myFontNamedStyle', { name: displayName.trim() }) : t(dict, 'myFontYourStyle')
  );

  const restartPlayback = () => {
    globalTick = 1;
    playing = true;
    animEnd = Number.POSITIVE_INFINITY;
    replayNonce += 1;
  };

  // While composing, draw out ONLY the changed characters (typing or newly decoded glyphs).
  $effect.pre(() => {
    const nextTokens = timelinePlaybackTokens(timeline);
    untrack(() => {
      if (!envelopeSealed) {
        const plan = planIncrementalPlayback(prevPlaybackTokens, nextTokens, { playing, tick: globalTick, end: animEnd });
        playing = plan.playing;
        globalTick = plan.tick;
        animEnd = plan.end;
      }
      prevPlaybackTokens = nextTokens;
    });
  });

  // Debounced decode of newly typed characters in the writer's style (and re-decode on region/style updates).
  $effect(() => {
    const currentText = text;
    const currentRegion = region;
    const currentSamples = samples;
    const epochAtStart = styleEpoch;
    if (collectUncachedChars(currentText, requested).length === 0) return;
    const timer = setTimeout(() => {
      const batch = collectUncachedChars(currentText, requested);
      if (batch.length === 0) return;
      for (const ch of batch) requested.add(ch);
      engine
        .preview(batch, currentRegion, currentSamples)
        .then((glyphs) => {
          if (epochAtStart !== styleEpoch) return;
          const nextAtlas = { ...personalAtlas };
          const nextMeta = { ...metaByChar };
          for (const g of glyphs) {
            if (g.strokes.length === 0) {
              nextMeta[g.char] = null;
              continue;
            }
            const id = charToGlyphId(g.char);
            nextAtlas[id] = { n: 0, s: g.strokes };
            nextMeta[g.char] = { id, char: g.char, flags: '', groups: [], scriptType: '' };
          }
          for (const ch of batch) {
            if (!(ch in nextMeta)) nextMeta[ch] = null;
          }
          personalAtlas = nextAtlas;
          metaByChar = nextMeta;
          failedChars = new Set([...failedChars].filter((ch) => !batch.includes(ch)));
          previewError = '';
        })
        .catch((err: unknown) => {
          if (epochAtStart !== styleEpoch) return;
          for (const ch of batch) requested.delete(ch);
          failedChars = new Set([...failedChars, ...batch]);
          previewError = (err as Error)?.message || 'Could not render your handwriting.';
        });
    }, PREVIEW_DEBOUNCE_MS);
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
    const timer = setTimeout(
      () => (globalTick = Math.min(animEnd, timeline.totalSteps, globalTick + 1)),
      Math.max(45, cur.drawMs + cur.gapMs)
    );
    return () => clearTimeout(timer);
  });

  function handlePreview(): void {
    if (timeline.totalSteps === 0) return;
    restartPlayback();
    const paperEl = document.querySelector<HTMLElement>('.mf-letter-studio .letter-paper');
    if (!paperEl) return;
    const rect = paperEl.getBoundingClientRect();
    if (rect.top < 0 || rect.top > window.innerHeight - 120) {
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      paperEl.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    }
  }

  function handleOpenEnvelope(): void {
    if (envelopeOpening) return;
    envelopeOpening = true;
    setTimeout(() => {
      envelopeSealed = false;
      envelopeOpening = false;
      if (timeline.totalSteps > 0) restartPlayback();
    }, 460);
  }
</script>

<section class="mf-letter-studio" aria-label={t(dict, 'myFontStudioHeading')}>
  <LetterComposerBar
    {dict} {text} {to} {from} {paper} {ink} {dir} {seal} bind:textareaEl
    heading={t(dict, 'myFontStudioHeading')}
    onTextChange={(v) => (text = v)}
    onToChange={(v) => (to = v)}
    onFromChange={(v) => (from = v)}
    onPaperChange={(v) => { paper = v; paperUserPicked = true; }}
    onInkChange={(v) => (ink = v)}
    onToggleDir={() => (dir = dir === 'h' ? 'v' : 'h')}
    onSealChange={(v) => (seal = v)}
  />

  {#if envelopeSealed}
    <div
      class="letter-envelope is-{paper} {envelopeOpening ? 'is-opening' : ''}"
      style={paperStyle}
      onclick={handleOpenEnvelope}
      role="button"
      tabindex="0"
      onkeydown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleOpenEnvelope();
        }
      }}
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
    <LetterPaper
      {dict} {paper} {dir} {paperStyle} {dateLabel} {to} {from} {sealTheme} {inkStyle} {timeline}
      {playing} {globalTick} {animEnd} {replayNonce} {activeDurSec} {pendingChars}
      attributionOverride={attribution}
      hideMissingDraw
      onDrawMissing={() => {}}
    />
  {/if}

  {#if previewError}
    <div class="inline-alert error mf-letter-error" role="alert">{previewError}</div>
  {/if}

  {#if !envelopeSealed}
    <div class="letter-toolbar">
      <button
        type="button"
        id="my-font-letter-preview-btn"
        class="btn-ghost"
        disabled={timeline.totalSteps === 0}
        onclick={handlePreview}
      >
        <Icon name="play" size={14} /><span>{t(dict, 'letterPreview')}</span>
      </button>
      <button
        type="button"
        id="my-font-letter-envelope-btn"
        class="btn-ghost"
        disabled={!text.trim()}
        onclick={() => (envelopeSealed = true)}
      >
        <Icon name="mail" size={14} /><span>{t(dict, 'letterPreviewEnvelope')}</span>
      </button>
    </div>
  {/if}
</section>

<style>
  .mf-letter-studio {
    display: flex;
    flex-direction: column;
  }

  .mf-letter-studio :global(.btn-ghost) {
    cursor: pointer;
  }

  .mf-letter-studio :global(.btn-ghost:disabled) {
    cursor: default;
  }

  .mf-letter-error {
    margin: 12px 0 0;
  }
</style>
