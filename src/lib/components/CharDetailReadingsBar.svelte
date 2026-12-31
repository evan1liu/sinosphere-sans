<script lang="ts">
  import { FLAG_POPULATION_ORDER, SCRIPT_LABELS, sortFlagsByPopulation } from '$lib/constants';
  import { ensureExtFontLoaded } from '$lib/domain/tofuGuard';
  import { t, type Dict } from '$lib/i18n';
  import {
    hepburnToHiragana,
    resolveSpeechTarget,
    romanizedKoreanToHangul,
    speakRegionalReading,
    stopPronunciationSpeech,
  } from '$lib/utils/pronunciationAudio';
  import { isLikelyRawEnglish, pinyinToZhuyin } from '$lib/utils/zhuyin';
  import {
    cleanVisibleUcdText,
    fetchSmallSealAncestor,
    fetchUcdGlyphMeta,
    type SmallSealAncestor,
    type UcdGlyphMeta,
  } from '$lib/utils/ucdMeta';
  import { getAppState } from '$lib/state/appState.svelte';
  import type { GlyphMeta, LangCode, RegionalReading } from '$lib/types';
  import Icon from './Icon.svelte';

  interface DisplayReading extends RegionalReading {
    speechItem: RegionalReading;
  }

  interface Props {
    lang: LangCode;
    dict: Dict;
    glyphMeta: GlyphMeta;
    regionalReadings?: RegionalReading[];
  }

  let { lang, dict, glyphMeta, regionalReadings = [] }: Props = $props();

  const appState = getAppState();

  let ucdMeta = $state<UcdGlyphMeta | null>(null);
  let sealAncestor = $state<SmallSealAncestor | null>(null);
  let speakingIdx = $state<number | null>(null);

  const glyphId = $derived(glyphMeta.id);
  const glyphChar = $derived(glyphMeta.char);
  const glyphScriptType = $derived(glyphMeta.scriptType);

  $effect(() => {
    void glyphId;
    speakingIdx = null;
    stopPronunciationSpeech();
    return () => {
      speakingIdx = null;
      stopPronunciationSpeech();
    };
  });

  $effect(() => {
    const id = glyphId;
    const ch = glyphChar;
    const scriptType = glyphScriptType;
    ucdMeta = null;
    sealAncestor = null;
    if (typeof window === 'undefined') return;
    let cancelled = false;
    void fetchUcdGlyphMeta(id, ch).then((meta) => {
      if (!cancelled && meta) ucdMeta = meta;
    });
    void fetchSmallSealAncestor(id, scriptType).then((anc) => {
      if (!cancelled && anc) {
        sealAncestor = anc;
        void ensureExtFontLoaded(anc.sealChar);
      }
    });
    return () => { cancelled = true; };
  });

  function convertSlashTokens(raw: string, fn: (tok: string) => string | null): string | null {
    const parts = raw.split('/').map((p) => p.trim()).filter(Boolean);
    if (!parts.length) return null;
    const converted = parts.map(fn);
    return converted.every((c): c is string => Boolean(c)) ? converted.join(' / ') : null;
  }

  function flagPopulationRank(flags: string): number {
    const idx = FLAG_POPULATION_ORDER.findIndex((f) => flags.includes(f));
    return idx === -1 ? 99 : idx;
  }

  function localizeSingleFlagReading(normFlags: string, reading: string, scriptType: string): string | null {
    if (lang === 'ja' && normFlags === '🇯🇵' && scriptType !== 'hiragana' && scriptType !== 'katakana') {
      return convertSlashTokens(reading, hepburnToHiragana);
    }
    if (lang === 'ko' && normFlags === '🇰🇷' && scriptType !== 'hangul_syllable' && scriptType !== 'hangul_jamo') {
      return convertSlashTokens(reading, romanizedKoreanToHangul);
    }
    return null;
  }

  const displayReadings = $derived.by((): DisplayReading[] => {
    const out: DisplayReading[] = [];
    for (const item of regionalReadings) {
      const normFlags = sortFlagsByPopulation(item.flags);
      if (lang === 'zh-TW' && glyphMeta.scriptType !== 'bopomofo' && normFlags.includes('🇹🇼')) {
        const zh = pinyinToZhuyin(item.reading);
        if (zh) {
          const otherFlags = sortFlagsByPopulation(normFlags.replace(/🇹🇼/g, ''));
          if (otherFlags) out.push({ flags: otherFlags, reading: item.reading, speechItem: { flags: otherFlags, reading: item.reading } });
          out.push({ flags: '🇹🇼', reading: zh, speechItem: { flags: '🇹🇼', reading: item.reading } });
          continue;
        }
      }
      const localized = localizeSingleFlagReading(normFlags, item.reading, glyphMeta.scriptType);
      const speechItem = localized ? item : { flags: normFlags, reading: item.reading };
      out.push({ flags: normFlags, reading: localized ?? item.reading, speechItem });
    }
    return out
      .map((entry, idx) => ({ entry, idx, rank: flagPopulationRank(entry.flags) }))
      .sort((a, b) => (a.rank - b.rank) || (a.idx - b.idx))
      .map((item) => item.entry);
  });

  const visibleUcdReading = $derived.by(() => {
    const raw = cleanVisibleUcdText(ucdMeta?.reading);
    if (!raw || lang !== 'zh-TW' || glyphMeta.scriptType === 'bopomofo') return raw;
    const isTw = Boolean(glyphMeta.groups?.includes('tw') || glyphMeta.groups?.includes('tw_hk') || glyphMeta.flags?.includes('🇹🇼'));
    return (isTw && pinyinToZhuyin(raw)) || raw;
  });

  const visibleUcdScript = $derived.by(() => {
    const raw = ucdMeta?.script?.trim() || '';
    return raw && lang !== 'en' && isLikelyRawEnglish(raw) ? (SCRIPT_LABELS[glyphMeta.scriptType]?.[lang] || raw) : raw;
  });

  const visibleUcdMeaning = $derived.by(() => {
    const raw = cleanVisibleUcdText(ucdMeta?.meaning);
    return raw && lang !== 'en' && isLikelyRawEnglish(raw) ? '' : raw;
  });

  function readingAudioLabel(item: DisplayReading): string {
    const { lang: speechLang } = resolveSpeechTarget(item.speechItem, glyphMeta.char, lang);
    return `Play ${glyphMeta.char} (${item.reading}, ${speechLang})`;
  }

  function handleSpeakReading(item: DisplayReading, idx: number): void {
    let ended = false;
    speakingIdx = idx;
    const started = speakRegionalReading(item.speechItem, glyphMeta.char, lang, {
      onStart: () => { if (!ended) speakingIdx = idx; },
      onEnd: () => {
        ended = true;
        if (speakingIdx === idx) speakingIdx = null;
      },
    });
    if (!started && speakingIdx === idx) speakingIdx = null;
  }
</script>

{#if displayReadings.length > 0}
  <div class="regional-readings-bar" id="modal-regional-readings" aria-label="Pronunciation by region">
    {#each displayReadings as item, idx (`${item.flags}-${idx}`)}
      <button
        type="button"
        class="regional-reading-chip regional-reading-btn {speakingIdx === idx ? 'is-speaking' : ''}"
        onclick={() => handleSpeakReading(item, idx)}
        aria-label={readingAudioLabel(item)}
        title={readingAudioLabel(item)}
      >
        <span class="regional-reading-flags">{item.flags}</span>
        <span class="regional-reading-text">{item.reading}</span>
        <Icon name="volume-2" size={12} class="regional-reading-audio-icon" />
      </button>
    {/each}
  </div>
{/if}

{#if visibleUcdScript || visibleUcdReading || visibleUcdMeaning || ucdMeta?.sourceRef || ucdMeta?.modernHanzi || sealAncestor}
  <div class="char-ucd-meta-strip" id="char-ucd-meta-strip">
    {#if visibleUcdScript}
      <span class="char-ucd-chip">{visibleUcdScript}</span>
    {/if}
    {#if visibleUcdReading}
      <span class="char-ucd-chip char-ucd-mono">{visibleUcdReading}</span>
    {/if}
    {#if visibleUcdMeaning}
      <span class="char-ucd-chip">{visibleUcdMeaning}</span>
    {/if}
    {#if ucdMeta?.sourceRef}
      <span class="char-ucd-chip char-ucd-muted">{cleanVisibleUcdText(ucdMeta.sourceRef)}</span>
    {/if}
    {#if ucdMeta?.modernHanzi}
      {const modernChar = $derived(ucdMeta.modernHanzi)}
      <a
        href={`/char/${encodeURIComponent(modernChar)}`}
        class="seal-ancestor-link"
        id="modern-hanzi-cognate-link"
        onclick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          appState.openCharModal(modernChar);
        }}
      >
        <span>{t(dict, 'modernHanziCognate')}:</span>
        <span class="seal-ancestor-glyph">{modernChar}</span>
        <span aria-hidden="true">→</span>
      </a>
    {/if}
    {#if sealAncestor}
      {const sealChar = $derived(sealAncestor.sealChar)}
      <a
        href={`/char/${encodeURIComponent(sealChar)}`}
        class="seal-ancestor-link"
        id="seal-ancestor-link"
        onclick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          appState.openCharModal(sealChar);
        }}
      >
        <span>{t(dict, 'smallSealAncestor')}:</span>
        <span class="seal-ancestor-glyph">{sealChar}</span>
        <span aria-hidden="true">→</span>
      </a>
    {/if}
  </div>
{/if}

<style>
  .regional-reading-btn {
    appearance: none;
    cursor: pointer;
    line-height: 1.35;
    transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease, transform 0.12s ease;
  }

  .regional-reading-btn:hover {
    background: var(--surface);
    border-color: var(--hairline-strong);
  }

  .regional-reading-btn:hover .regional-reading-text {
    color: var(--ink);
  }

  .regional-reading-btn:active {
    transform: scale(0.97);
  }

  .regional-reading-btn:focus-visible {
    outline: 2px solid var(--seal);
    outline-offset: 2px;
  }

  .regional-reading-btn :global(.regional-reading-audio-icon) {
    color: var(--ink-muted);
    opacity: 0.55;
    flex-shrink: 0;
    margin-left: 1px;
    transition: opacity 0.14s ease, color 0.14s ease;
  }

  .regional-reading-btn:hover :global(.regional-reading-audio-icon) {
    opacity: 1;
    color: var(--ink);
  }

  .regional-reading-btn.is-speaking {
    background: var(--seal-soft);
    border-color: var(--seal);
    color: var(--seal);
    animation: readingSpeakPulse 1.15s ease-in-out infinite;
  }

  .regional-reading-btn.is-speaking .regional-reading-text,
  .regional-reading-btn.is-speaking :global(.regional-reading-audio-icon) {
    color: var(--seal);
    opacity: 1;
  }

  :global(:root[data-theme='dark']) .regional-reading-btn.is-speaking {
    background: rgba(196, 75, 62, 0.22);
    color: #f5978b;
  }

  :global(:root[data-theme='dark']) .regional-reading-btn.is-speaking .regional-reading-text,
  :global(:root[data-theme='dark']) .regional-reading-btn.is-speaking :global(.regional-reading-audio-icon) {
    color: #f5978b;
  }

  @media (prefers-color-scheme: dark) {
    :global(:root:not([data-theme='light'])) .regional-reading-btn.is-speaking {
      background: rgba(196, 75, 62, 0.22);
      color: #f5978b;
    }

    :global(:root:not([data-theme='light'])) .regional-reading-btn.is-speaking .regional-reading-text,
    :global(:root:not([data-theme='light'])) .regional-reading-btn.is-speaking :global(.regional-reading-audio-icon) {
      color: #f5978b;
    }
  }

  @keyframes readingSpeakPulse {
    0%, 100% { box-shadow: 0 0 0 0 var(--seal-soft); }
    50% { box-shadow: 0 0 0 3px var(--seal-soft); }
  }

  @media (prefers-reduced-motion: reduce) {
    .regional-reading-btn.is-speaking { animation: none; }
  }
</style>
