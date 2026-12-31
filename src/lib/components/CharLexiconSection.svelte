<script lang="ts">
  import { onDestroy } from 'svelte';
  import { REGION_FLAG_MAP, SCRIPT_LABELS } from '$lib/constants';
  import { t, type Dict } from '$lib/i18n';
  import type { CharLexiconEntry, CharLexiconVariantLink, LexiconRegionId } from '$lib/server/charLexicon';
  import { getAppState } from '$lib/state/appState.svelte';
  import type { GlyphMeta, LangCode } from '$lib/types';
  import { speakRegionalText, stopPronunciationSpeech } from '$lib/utils/pronunciationAudio';
  import {
    alignZhuyinToText,
    formatReadingForLocale,
    formatRegionMeaningForLocale,
    isLikelyRawEnglish,
    pinyinToZhuyin,
  } from '$lib/utils/zhuyin';
  import Icon from './Icon.svelte';
  import ZhuyinRuby from './ZhuyinRuby.svelte';

  interface Props {
    lang: LangCode;
    dict: Dict;
    glyphMeta: GlyphMeta;
    lexicon: CharLexiconEntry | null;
    selectedRegion?: string | null;
  }

  const REGION_ORDER: ReadonlyArray<LexiconRegionId> = ['cn', 'jp', 'kr', 'tw', 'hk'];

  const LANG_DEFAULT_REGION: Partial<Record<LangCode, LexiconRegionId>> = {
    'zh-CN': 'cn',
    ja: 'jp',
    ko: 'kr',
    'zh-TW': 'tw',
    'zh-HK': 'hk',
  };

  function deriveMetaFlaggedRegions(
    meta: Pick<GlyphMeta, 'groups' | 'flags' | 'scriptType'> | null | undefined
  ): LexiconRegionId[] {
    if (!meta) return [];
    const groups = new Set<string>(Array.isArray(meta.groups) ? meta.groups : []);
    const flags = String(meta.flags || '');
    const out: LexiconRegionId[] = [];
    for (const r of REGION_ORDER) {
      const flag = REGION_FLAG_MAP[r];
      const inGroup = groups.has(r) || ((r === 'tw' || r === 'hk') && groups.has('tw_hk'));
      if (inGroup || (flag && flags.includes(flag))) {
        out.push(r);
      }
    }
    return out;
  }

  let { lang, dict, glyphMeta, lexicon, selectedRegion = null }: Props = $props();
  const appState = getAppState();

  let availableRegions = $derived.by((): LexiconRegionId[] => {
    if (!lexicon?.regions) return [];
    const flagged = deriveMetaFlaggedRegions(glyphMeta);
    const allowed = flagged.length > 0 ? new Set<LexiconRegionId>(flagged) : null;
    return REGION_ORDER.filter((r) => Boolean(lexicon.regions[r]) && (!allowed || allowed.has(r)));
  });

  function pickPreferredRegion(
    regions: LexiconRegionId[],
    sel: string | null | undefined,
    uiLang: LangCode
  ): LexiconRegionId | null {
    if (regions.length === 0) return null;
    const norm = String(sel || '').trim().toLowerCase();
    if (norm === 'tw_hk') {
      if (uiLang === 'zh-HK' && regions.includes('hk')) return 'hk';
      if (regions.includes('tw')) return 'tw';
      if (regions.includes('hk')) return 'hk';
    } else if (regions.includes(norm as LexiconRegionId)) {
      return norm as LexiconRegionId;
    }
    const withUsage = regions.filter((region) => {
      const entry = lexicon?.regions[region];
      return Boolean(entry && (entry.phrases.length > 0 || entry.sentence));
    });
    const candidates = norm ? regions : withUsage.length ? withUsage : regions;
    const langRegion = LANG_DEFAULT_REGION[uiLang];
    if (langRegion && candidates.includes(langRegion)) return langRegion;
    return candidates[0];
  }

  let selectedTabRegion = $state<LexiconRegionId | null>(null);
  let activeRegion = $derived.by(() => selectedTabRegion && availableRegions.includes(selectedTabRegion)
    ? selectedTabRegion
    : pickPreferredRegion(availableRegions, selectedRegion, lang));
  let speakingKey = $state<string | null>(null);

  $effect(() => {
    const _char = glyphMeta.char;
    availableRegions;
    const _selected = selectedRegion;
    selectedTabRegion = null;
    speakingKey = null;
    stopPronunciationSpeech();
  });

  onDestroy(() => stopPronunciationSpeech());

  function buildLocalizedFallbackDef(): string {
    const labelEntry = SCRIPT_LABELS[glyphMeta.scriptType] || SCRIPT_LABELS.cjk_symbol;
    const label = labelEntry?.[lang] || labelEntry?.en || '';
    const rawReading = String(glyphMeta.reading || '').split('/')[0].trim();
    const regionReadingMatch = activeEntry?.meaning ? /^\(([^)]+)\)/.exec(activeEntry.meaning) : null;
    const candidateReading = regionReadingMatch?.[1]?.trim() || rawReading;
    let formattedReading = '';
    if (candidateReading) {
      if (lang === 'zh-TW' && glyphMeta.scriptType !== 'bopomofo') {
        formattedReading = pinyinToZhuyin(candidateReading) || candidateReading;
      } else if (activeRegion) {
        formattedReading = formatReadingForLocale(candidateReading, activeRegion, lang);
      } else {
        formattedReading = candidateReading;
      }
    }
    if (lang === 'ko') {
      return formattedReading ? `${label} '${glyphMeta.char}' (${formattedReading})` : `${label} '${glyphMeta.char}'`;
    }
    return formattedReading ? `${label}「${glyphMeta.char}」（${formattedReading}）` : `${label}「${glyphMeta.char}」`;
  }

  let activeEntry = $derived(activeRegion && lexicon?.regions ? lexicon.regions[activeRegion] ?? null : null);
  let sentenceKey = $derived(activeRegion ? `${activeRegion}:sentence` : '');
  let sentenceSpeaking = $derived(Boolean(sentenceKey) && speakingKey === sentenceKey);
  let primaryDef = $derived.by(() => {
    if (!lexicon) return '';
    if (lang === 'en') return lexicon.def.en || '';
    const direct = lexicon.def[lang] || (lang === 'zh-HK' ? lexicon.def['zh-TW'] : '') || '';
    if (direct && !isLikelyRawEnglish(direct)) return direct;
    return buildLocalizedFallbackDef();
  });
  let fallbackMeaning = $derived.by(() => {
    if (lexicon) return '';
    const m = glyphMeta.meaning?.trim() || '';
    if (!m) return '';
    if (lang === 'en' || !isLikelyRawEnglish(m)) return m;
    return buildLocalizedFallbackDef();
  });
  let visibleOriginNote = $derived(
    availableRegions.length === 0 &&
      glyphMeta.originNote &&
      (lang === 'en' || !isLikelyRawEnglish(glyphMeta.originNote))
      ? glyphMeta.originNote
      : ''
  );
  let displayMeaning = $derived.by(() => {
    if (!activeRegion || !activeEntry?.meaning) return '';
    const formatted = formatRegionMeaningForLocale(activeEntry.meaning, activeRegion, lang);
    if (!formatted || !primaryDef) return formatted;
    const paren = /^\(([^)]+)\)\s*(.+)$/.exec(formatted);
    if (paren && paren[2].trim() === primaryDef.trim()) return paren[1].trim();
    if (formatted.trim() === primaryDef.trim()) return '';
    return formatted;
  });
  let useInlineZhuyin = $derived(activeRegion === 'tw' && glyphMeta.scriptType !== 'bopomofo');
  let hasContent = $derived(Boolean(lexicon || fallbackMeaning));

  function resolveLocalizedGloss(
    item: { text: string; gloss?: string; t?: Partial<Record<LangCode, string>> },
    region: LexiconRegionId,
    uiLang: LangCode
  ): string {
    if (uiLang === 'en') {
      return (item.t?.en || item.gloss || '').trim();
    }
    const raw = (item.t?.[uiLang] || (uiLang === 'zh-HK' ? item.t?.['zh-TW'] : '') || '').trim();
    if (!raw || isLikelyRawEnglish(raw)) return '';
    const ownRegion = LANG_DEFAULT_REGION[uiLang];
    if (region === ownRegion && raw === item.text.trim()) return '';
    return raw;
  }

  function regionLabel(r: LexiconRegionId): string {
    return t(dict, `region_${r}`);
  }

  function isSinosphereChar(ch: string): boolean {
    const cp = ch.codePointAt(0);
    if (cp === undefined) return false;
    return (
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0x20000 && cp <= 0x323af) ||
      (cp >= 0x3041 && cp <= 0x3096) ||
      (cp >= 0x30a1 && cp <= 0x30fa) ||
      cp === 0x3005 ||
      (cp >= 0x3105 && cp <= 0x312f) ||
      (cp >= 0x3131 && cp <= 0x3163) ||
      (cp >= 0xac00 && cp <= 0xd7a3)
    );
  }

  const JAMO_CHO = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
  const JAMO_JUNG = "ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ";
  const JAMO_JONG = ["", "ㄱ", "ㄲ", "ㄳ", "ㄴ", "ㄵ", "ㄶ", "ㄷ", "ㄹ", "ㄺ", "ㄻ", "ㄼ", "ㄽ", "ㄾ", "ㄿ", "ㅀ", "ㅁ", "ㅂ", "ㅄ", "ㅅ", "ㅆ", "ㅇ", "ㅈ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ"];

  function matchesTargetChar(ch: string, target: string): boolean {
    if (ch === target) return true;
    const tCp = target.codePointAt(0);
    const cCp = ch.codePointAt(0);
    if (tCp === undefined || cCp === undefined) return false;
    if (tCp >= 0x3131 && tCp <= 0x3163 && cCp >= 0xac00 && cCp <= 0xd7a3) {
      const off = cCp - 0xac00;
      return (
        JAMO_CHO[Math.floor(off / 588)] === target ||
        JAMO_JUNG[Math.floor((off % 588) / 28)] === target ||
        JAMO_JONG[off % 28] === target
      );
    }
    return false;
  }

  function splitTextChars(text: string): Array<{ ch: string; clickable: boolean; isTarget: boolean }> {
    return Array.from(text).map((ch) => ({
      ch,
      clickable: isSinosphereChar(ch),
      isTarget: matchesTargetChar(ch, glyphMeta.char),
    }));
  }

  function speechTextForRegion(region: LexiconRegionId, text: string): string {
    if (region === 'kr') {
      const stripped = text.replace(/\s*[（(][\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]+[）)]/gu, '').trim();
      if (stripped) return stripped;
    }
    return text.trim();
  }

  function handleSelectTab(r: LexiconRegionId): void {
    if (activeRegion === r) return;
    stopPronunciationSpeech();
    speakingKey = null;
    selectedTabRegion = r;
  }

  function relationLabel(link: CharLexiconVariantLink): string {
    return t(dict, `lexiconLink${link.relation[0].toUpperCase()}${link.relation.slice(1)}`);
  }

  function handleCharClick(ch: string): void {
    appState.openCharModal(ch, null, activeRegion ? { region: activeRegion } : undefined);
  }

  function handleSpeak(region: LexiconRegionId, text: string, key: string): void {
    if (speakingKey === key) {
      stopPronunciationSpeech();
      speakingKey = null;
      return;
    }
    let ended = false;
    speakingKey = key;
    const spoken = speechTextForRegion(region, text);
    const started = speakRegionalText(region, spoken, {
      onStart: () => {
        if (!ended) speakingKey = key;
      },
      onEnd: () => {
        ended = true;
        if (speakingKey === key) speakingKey = null;
      },
    });
    if (!started && speakingKey === key) speakingKey = null;
  }
</script>

{#if hasContent}
  <section class="lexicon-section" aria-label={t(dict, 'charLexiconTitle')}>
    <div class="lexicon-head">
      <div class="lexicon-head-copy">
        <h2 class="lexicon-eyebrow">{t(dict, 'charLexiconTitle')}</h2>
        {#if lexicon}
          <p class="lexicon-def-main">{primaryDef}</p>
          {#if lexicon.links?.length}
            <div class="lexicon-links" aria-label={t(dict, 'lexiconRelatedForms')}>
              {#each lexicon.links as link (`${link.relation}-${link.char}`)}
                <button type="button" class="lexicon-link" onclick={() => handleCharClick(link.char)} title={link.note || undefined}>
                  <span>{relationLabel(link)}</span><strong>{link.char}</strong>
                </button>
              {/each}
            </div>
          {/if}
          {#if visibleOriginNote}
            <p class="lexicon-def-sub">{visibleOriginNote}</p>
          {/if}
        {:else if fallbackMeaning}
          <p class="lexicon-def-main">{fallbackMeaning}</p>
        {/if}
      </div>

      {#if availableRegions.length > 1}
        <div class="lexicon-tabs" role="tablist" aria-label={t(dict, 'regionsToggle')}>
          {#each availableRegions as r (r)}
            <button
              type="button"
              role="tab"
              id={`lexicon-tab-${r}`}
              class="lexicon-tab {activeRegion === r ? 'active' : ''}"
              aria-selected={activeRegion === r}
              aria-controls={`lexicon-panel-${r}`}
              onclick={() => handleSelectTab(r)}
            >
              <span class="lexicon-tab-flag" aria-hidden="true">{REGION_FLAG_MAP[r]}</span>
              <span>{regionLabel(r)}</span>
            </button>
          {/each}
        </div>
      {:else if availableRegions.length === 1}
        <div class="lexicon-single-region" aria-label={regionLabel(availableRegions[0])}>
          <span class="lexicon-tab-flag" aria-hidden="true">{REGION_FLAG_MAP[availableRegions[0]]}</span>
          <span>{regionLabel(availableRegions[0])}</span>
        </div>
      {/if}
    </div>

    {#if activeRegion && activeEntry}
      <div
        class="lexicon-card"
        id={`lexicon-panel-${activeRegion}`}
        role={availableRegions.length > 1 ? 'tabpanel' : undefined}
        aria-labelledby={availableRegions.length > 1 ? `lexicon-tab-${activeRegion}` : undefined}
      >
        {#if displayMeaning}
          <p class="lexicon-meaning-text">{displayMeaning}</p>
        {/if}

        {#if activeEntry.phrases.length > 0}
        <div class="lexicon-block">
          <h3 class="lexicon-sublabel">{t(dict, 'charCommonPhrases')}</h3>
          <div class="lexicon-phrases-grid">
            {#each activeEntry.phrases as phrase, idx (`${activeRegion}-p-${idx}`)}
              {const audioKey = $derived(`${activeRegion}:phrase:${idx}`)}
              {const isSpeaking = $derived(speakingKey === audioKey)}
              {const zhuyinAlign = $derived(useInlineZhuyin ? alignZhuyinToText(phrase.text, phrase.reading) : null)}
              {const displayPhraseReading = $derived(
                zhuyinAlign
                  ? (zhuyinAlign.aligned ? '' : zhuyinAlign.fallbackZhuyin)
                  : formatReadingForLocale(phrase.reading, activeRegion!, lang)
              )}
              {const phraseGloss = $derived(resolveLocalizedGloss(phrase, activeRegion!, lang))}
              <div class="lexicon-phrase-card">
                <div class="lexicon-phrase-top">
                  <div class="lexicon-phrase-text {zhuyinAlign?.aligned ? 'has-inline-zhuyin' : ''}">
                    {#if zhuyinAlign?.aligned}
                      {#each zhuyinAlign.aligned as tok, cIdx (cIdx)}
                        {#if tok.zhuyin}
                          <span class="lexicon-char-zhuyin-pair">
                            <button
                              type="button"
                              class="lexicon-char-btn {matchesTargetChar(tok.ch, glyphMeta.char) ? 'is-target' : ''}"
                              title={t(dict, 'playInspectChar')}
                              onclick={() => handleCharClick(tok.ch)}
                            >{tok.ch}</button>
                            <ZhuyinRuby zhuyin={tok.zhuyin} />
                          </span>
                        {:else if isSinosphereChar(tok.ch)}
                          <button
                            type="button"
                            class="lexicon-char-btn {matchesTargetChar(tok.ch, glyphMeta.char) ? 'is-target' : ''}"
                            title={t(dict, 'playInspectChar')}
                            onclick={() => handleCharClick(tok.ch)}
                          >{tok.ch}</button>
                        {:else}
                          <span class="lexicon-punct">{tok.ch}</span>
                        {/if}
                      {/each}
                    {:else}
                      {#each splitTextChars(phrase.text) as tok, cIdx (cIdx)}
                        {#if tok.clickable}
                          <button
                            type="button"
                            class="lexicon-char-btn {tok.isTarget ? 'is-target' : ''}"
                            title={t(dict, 'playInspectChar')}
                            onclick={() => handleCharClick(tok.ch)}
                          >{tok.ch}</button>
                        {:else}
                          <span class="lexicon-punct">{tok.ch}</span>
                        {/if}
                      {/each}
                    {/if}
                  </div>
                  <button
                    type="button"
                    class="lexicon-audio-btn {isSpeaking ? 'is-speaking' : ''}"
                    aria-label={`${t(dict, 'playPronounceChar')}: ${phrase.text}`}
                    aria-pressed={isSpeaking}
                    onclick={() => handleSpeak(activeRegion!, phrase.text, audioKey)}
                  >
                    <Icon name="volume-2" size={14} class="lexicon-audio-icon" />
                  </button>
                </div>
                {#if displayPhraseReading}
                  <div class="lexicon-phrase-reading">{displayPhraseReading}</div>
                {/if}
                {#if phraseGloss}
                  <div class="lexicon-phrase-gloss">{phraseGloss}</div>
                {/if}
              </div>
            {/each}
          </div>
        </div>
        {/if}

        {#if activeEntry.sentence}
        {const sentenceZhuyin = $derived(useInlineZhuyin ? alignZhuyinToText(activeEntry.sentence.text, activeEntry.sentence.reading) : null)}
        {const displaySentenceReading = $derived(
          sentenceZhuyin
            ? (sentenceZhuyin.aligned ? '' : sentenceZhuyin.fallbackZhuyin)
            : formatReadingForLocale(activeEntry.sentence.reading, activeRegion!, lang)
        )}
        {const sentenceGloss = $derived(resolveLocalizedGloss(activeEntry.sentence, activeRegion!, lang))}
        <div class="lexicon-block lexicon-sentence-block">
          <div class="lexicon-sentence-head">
            <h3 class="lexicon-sublabel">{t(dict, 'charExampleSentence')}</h3>
            <button
              type="button"
              class="lexicon-audio-btn lexicon-sentence-audio {sentenceSpeaking ? 'is-speaking' : ''}"
              aria-label={`${t(dict, 'playPronounceChar')}: ${activeEntry.sentence.text}`}
              aria-pressed={sentenceSpeaking}
              onclick={() => activeEntry?.sentence && handleSpeak(activeRegion!, activeEntry.sentence.text, sentenceKey)}
            >
              <Icon name="volume-2" size={14} class="lexicon-audio-icon" />
              <span>{t(dict, 'playPronounceChar')}</span>
            </button>
          </div>
          <p class="lexicon-sentence-text {sentenceZhuyin?.aligned ? 'has-inline-zhuyin' : ''}">
            {#if sentenceZhuyin?.aligned}
              {#each sentenceZhuyin.aligned as tok, cIdx (cIdx)}
                {#if tok.zhuyin}
                  <span class="lexicon-char-zhuyin-pair">
                    <button
                      type="button"
                      class="lexicon-char-btn {matchesTargetChar(tok.ch, glyphMeta.char) ? 'is-target' : ''}"
                      title={t(dict, 'playInspectChar')}
                      onclick={() => handleCharClick(tok.ch)}
                    >{tok.ch}</button>
                    <ZhuyinRuby zhuyin={tok.zhuyin} />
                  </span>
                {:else if isSinosphereChar(tok.ch)}
                  <button
                    type="button"
                    class="lexicon-char-btn {matchesTargetChar(tok.ch, glyphMeta.char) ? 'is-target' : ''}"
                    title={t(dict, 'playInspectChar')}
                    onclick={() => handleCharClick(tok.ch)}
                  >{tok.ch}</button>
                {:else}
                  <span class="lexicon-punct">{tok.ch}</span>
                {/if}
              {/each}
            {:else}
              {#each splitTextChars(activeEntry.sentence.text) as tok, cIdx (cIdx)}
                {#if tok.clickable}
                  <button
                    type="button"
                    class="lexicon-char-btn {tok.isTarget ? 'is-target' : ''}"
                    title={t(dict, 'playInspectChar')}
                    onclick={() => handleCharClick(tok.ch)}
                  >{tok.ch}</button>
                {:else}
                  <span class="lexicon-punct">{tok.ch}</span>
                {/if}
              {/each}
            {/if}
          </p>
          {#if displaySentenceReading}
            <p class="lexicon-sentence-reading">{displaySentenceReading}</p>
          {/if}
          {#if sentenceGloss}
            <p class="lexicon-sentence-gloss">{sentenceGloss}</p>
          {/if}
        </div>
        {/if}

        {#if activeEntry.phrases.length === 0 && !activeEntry.sentence}
          <p class="lexicon-rare-note">{t(dict, 'lexiconRareNoUsage')}</p>
        {/if}
      </div>
    {/if}
  </section>
{/if}

<style>
  .lexicon-section {
    margin-top: 28px;
    padding-top: 22px;
    border-top: 1px solid var(--border);
  }

  .lexicon-head {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 14px 20px;
    margin-bottom: 16px;
  }

  .lexicon-head-copy {
    min-width: 0;
    flex: 1 1 280px;
  }

  .lexicon-eyebrow {
    margin: 0 0 6px;
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-muted);
  }

  .lexicon-links { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
  .lexicon-link { display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--border); border-radius: 999px; padding: 4px 9px; background: var(--surface); color: var(--ink-muted); font: inherit; font-size: 12px; cursor: pointer; transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease; }
  .lexicon-link:hover { background: var(--surface-hover, var(--surface)); border-color: var(--ink-muted); color: var(--ink); }
  .lexicon-link strong { color: var(--ink); font-size: 14px; font-weight: 600; }

  .lexicon-def-main {
    margin: 0;
    font-size: 20px;
    font-weight: 600;
    line-height: 1.4;
    letter-spacing: -0.01em;
    color: var(--ink);
  }

  .lexicon-def-sub {
    margin: 4px 0 0;
    font-size: 13.5px;
    line-height: 1.45;
    color: var(--ink-muted);
  }

  .lexicon-tabs {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    padding: 3px;
    background: var(--paper-deep);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
  }

  .lexicon-tab {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 11px;
    border: 1px solid transparent;
    border-radius: 7px;
    background: transparent;
    color: var(--ink-soft);
    font-family: var(--font-ui);
    font-size: 13px;
    font-weight: 500;
    line-height: 1.25;
    white-space: nowrap;
    cursor: pointer;
    transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease;
  }

  .lexicon-tab:hover {
    color: var(--ink);
  }

  .lexicon-tab:focus-visible {
    outline: 2px solid var(--seal);
    outline-offset: 1px;
  }

  .lexicon-tab.active {
    background: var(--surface);
    border-color: var(--hairline-strong);
    color: var(--ink);
    font-weight: 600;
    box-shadow: 0 1px 2px rgba(22, 22, 20, 0.06);
  }

  .lexicon-single-region {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 11px;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--surface);
    color: var(--ink-soft);
    font-size: 12.5px;
    font-weight: 500;
    white-space: nowrap;
  }

  .lexicon-tab-flag {
    font-size: 14px;
    line-height: 1;
  }

  .lexicon-card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    padding: 20px 22px;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }

  .lexicon-meaning-text {
    margin: 0;
    font-size: 15.5px;
    font-weight: 500;
    line-height: 1.5;
    color: var(--ink);
  }

  .lexicon-block {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .lexicon-sublabel {
    margin: 0;
    font-size: 11.5px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--ink-muted);
  }

  .lexicon-phrases-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
    gap: 10px;
  }

  .lexicon-phrase-card {
    background: var(--paper);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .lexicon-phrase-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .lexicon-phrase-text {
    font-family: var(--font-cjk);
    font-size: 19px;
    font-weight: 500;
    line-height: 1.35;
    color: var(--ink);
    display: inline-flex;
    align-items: baseline;
    flex-wrap: wrap;
  }

  .lexicon-char-btn {
    appearance: none;
    border: none;
    background: transparent;
    padding: 0 1px;
    margin: 0;
    font: inherit;
    color: inherit;
    line-height: inherit;
    border-radius: 4px;
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease;
  }

  .lexicon-char-btn.is-target {
    color: var(--seal);
    font-weight: 600;
  }

  .lexicon-char-btn:hover {
    background: var(--surface-hover);
    color: var(--seal);
  }

  .lexicon-char-btn:focus-visible {
    outline: 2px solid var(--seal);
    outline-offset: 1px;
  }

  .lexicon-punct {
    white-space: pre-wrap;
  }

  .lexicon-phrase-text.has-inline-zhuyin {
    align-items: center;
    row-gap: 4px;
  }

  .lexicon-sentence-text.has-inline-zhuyin {
    line-height: 1.75;
  }

  .lexicon-char-zhuyin-pair {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    margin-right: 2px;
    vertical-align: middle;
  }

  .lexicon-rare-note {
    margin: 0;
    font-size: 13.5px;
    line-height: 1.5;
    color: var(--ink-muted);
  }

  .lexicon-phrase-reading {
    font-family: var(--font-mono);
    font-size: 12.5px;
    line-height: 1.45;
    color: var(--ink-soft);
    word-break: break-word;
  }

  .lexicon-phrase-gloss {
    font-size: 13px;
    line-height: 1.45;
    color: var(--ink-muted);
  }

  .lexicon-audio-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: 28px;
    min-width: 28px;
    padding: 0 6px;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--surface);
    color: var(--ink-muted);
    font-family: var(--font-ui);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    flex-shrink: 0;
    transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease, transform 0.12s ease;
  }

  .lexicon-audio-btn:hover {
    background: var(--surface-hover);
    border-color: var(--hairline-strong);
    color: var(--ink);
  }

  .lexicon-audio-btn:active {
    transform: scale(0.96);
  }

  .lexicon-audio-btn:focus-visible {
    outline: 2px solid var(--seal);
    outline-offset: 2px;
  }

  .lexicon-audio-btn.is-speaking {
    background: var(--seal-soft);
    border-color: var(--seal);
    color: var(--seal);
    animation: lexiconSpeakPulse 1.15s ease-in-out infinite;
  }

  .lexicon-sentence-block {
    padding-top: 16px;
    border-top: 1px solid var(--border);
    gap: 6px;
  }

  .lexicon-sentence-block:first-child {
    padding-top: 0;
    border-top: none;
  }

  .lexicon-sentence-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 2px;
  }

  .lexicon-sentence-audio {
    padding: 0 10px;
    height: 28px;
  }

  .lexicon-sentence-text {
    margin: 0;
    font-family: var(--font-cjk);
    font-size: 17.5px;
    font-weight: 400;
    line-height: 1.65;
    color: var(--ink);
  }

  .lexicon-sentence-reading {
    margin: 2px 0 0;
    font-family: var(--font-mono);
    font-size: 12.5px;
    line-height: 1.55;
    color: var(--ink-soft);
    word-break: break-word;
  }

  .lexicon-sentence-gloss {
    margin: 2px 0 0;
    font-size: 13.5px;
    line-height: 1.5;
    color: var(--ink-muted);
  }

  :global(:root[data-theme='dark']) .lexicon-audio-btn.is-speaking {
    background: rgba(220, 84, 70, 0.22);
    color: #f5978b;
  }

  @media (prefers-color-scheme: dark) {
    :global(:root:not([data-theme='light'])) .lexicon-audio-btn.is-speaking {
      background: rgba(220, 84, 70, 0.22);
      color: #f5978b;
    }
  }

  @keyframes lexiconSpeakPulse {
    0%, 100% { box-shadow: 0 0 0 0 var(--seal-soft); }
    50% { box-shadow: 0 0 0 3px var(--seal-soft); }
  }

  @media (prefers-reduced-motion: reduce) {
    .lexicon-audio-btn.is-speaking { animation: none; }
  }

  @media (max-width: 600px) {
    .lexicon-card {
      padding: 16px;
      gap: 16px;
    }

    .lexicon-links { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
  .lexicon-link { display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--border); border-radius: 999px; padding: 4px 9px; background: var(--surface); color: var(--ink-muted); font: inherit; font-size: 12px; cursor: pointer; transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease; }
  .lexicon-link:hover { background: var(--surface-hover, var(--surface)); border-color: var(--ink-muted); color: var(--ink); }
  .lexicon-link strong { color: var(--ink); font-size: 14px; font-weight: 600; }

  .lexicon-def-main {
      font-size: 18px;
    }

    .lexicon-sentence-text {
      font-size: 16px;
    }
  }
</style>
