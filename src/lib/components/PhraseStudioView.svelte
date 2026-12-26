<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { FALLBACK_PHRASE_PROMPTS, getPhraseTranslation, pickPhraseDirection, type PhrasePrompt } from '$lib/domain/phraseCatalog';
  import { analyzePhraseCapture, type EmpiricalKerningEntry } from '$lib/domain/phraseAnalysis';
  import { fetchPhraseRecentApi, fetchPhraseRoundApi, submitPhraseDrawingApi, type PhraseCapturePayload, type PhraseRecentItem } from '$lib/utils/phraseApi';
  import { REGION_FLAG_MAP, SHORT_TAB_EN } from '$lib/constants';
  import { getAnonIdSync } from '$lib/utils/identity';
  import { getAppState } from '$lib/state/appState.svelte';
  import { t, type Dict } from '$lib/i18n';
  import type { AtlasEntry, GlyphMeta, LangCode, RegionId } from '$lib/types';
  import BackButton from './BackButton.svelte';
  import PhraseDrawPad from './PhraseDrawPad.svelte';
  import PhraseSpecimenLab, { type ActivePhraseSpecimen } from './PhraseSpecimenLab.svelte';
  import '$lib/styles/phrases.css';

  const REGIONS: ReadonlyArray<RegionId> = ['cn', 'jp', 'kr', 'tw', 'hk'];
  const appState = getAppState();

  interface Props {
    lang: LangCode; dict: Dict; initialRegion: RegionId; initialPhrase: string; initialPrompts: PhrasePrompt[];
    initialDir: 'h' | 'v'; initialTab: 'pad' | 'lab';
    initialRecent: PhraseRecentItem[]; initialKerning: EmpiricalKerningEntry[];
    initialSingleAtlas: Record<string, AtlasEntry>; initialSingleMeta: Record<string, GlyphMeta>;
    initialCounts: Record<string, number>;
  }

  let { lang, dict, initialRegion, initialPhrase, initialPrompts, initialDir, initialTab, initialRecent, initialKerning, initialSingleAtlas, initialSingleMeta, initialCounts }: Props = $props();

  const toSpecimen = (it: PhraseRecentItem): ActivePhraseSpecimen => ({
    id: it.id, phrase: it.phrase, dir: it.dir, strokes: it.strokes, gapsMs: it.gapsMs,
    analysis: it.analysis, isLiveUser: false, displayName: it.displayName, region: it.region,
  });

  const initRec = untrack(() => initialRecent);
  let region = $state<RegionId>(untrack(() => (REGIONS.includes(initialRegion) ? initialRegion : 'tw')));
  let phrase = $state<string>(untrack(() => initialPhrase));
  let dir = $state<'h' | 'v'>(untrack(() => initialDir));
  let tab = $state<'pad' | 'lab'>(untrack(() => initialTab));
  let customInput = $state('');
  let saving = $state(false);
  let saveError = $state('');
  let recentItems = $state<PhraseRecentItem[]>([...initRec]);
  let kerningPairs = $state<EmpiricalKerningEntry[]>([...untrack(() => initialKerning)]);
  let singleCharAtlas = $state<Record<string, AtlasEntry>>({ ...untrack(() => initialSingleAtlas) });
  let singleCharMeta = $state<Record<string, GlyphMeta>>({ ...untrack(() => initialSingleMeta) });
  let counts = $state<Record<string, number>>({ ...untrack(() => initialCounts) });
  let regionPrompts = $state<PhrasePrompt[]>(untrack(() => (initialPrompts?.length ? [...initialPrompts] : FALLBACK_PHRASE_PROMPTS.filter((p) => p.region === initialRegion))));
  let activeSpecimen = $state<ActivePhraseSpecimen | null>(initRec[0] ? toSpecimen(initRec[0]) : null);

  const currentPrompt = $derived(regionPrompts.find((p) => p.phrase === phrase) ?? null);
  const currentFlags = $derived(currentPrompt?.flags || REGION_FLAG_MAP[region] || '🌐');
  const currentTranslation = $derived(getPhraseTranslation(currentPrompt, lang));

  function syncUrl(): void {
    if (typeof window === 'undefined') return;
    const qs = new URLSearchParams({ region, phrase, dir });
    if (tab === 'lab') qs.set('tab', 'lab');
    const nextUrl = `/phrases?${qs.toString()}`;
    if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
      window.history.replaceState(window.history.state, '', nextUrl);
    }
  }

  let fetchSeq = 0;
  async function refreshPhraseData(targetPhrase: string, targetDir: 'h' | 'v', keepUserSpecimen = false): Promise<void> {
    const seq = ++fetchSeq;
    const res = await fetchPhraseRecentApi({ phrase: targetPhrase, dir: targetDir, limit: 24 });
    if (seq !== fetchSeq || !res) return;
    if (res.kerningPairs?.length) kerningPairs = res.kerningPairs;
    if (res.singleCharAtlas) singleCharAtlas = { ...singleCharAtlas, ...res.singleCharAtlas };
    if (res.singleCharMeta) singleCharMeta = { ...singleCharMeta, ...res.singleCharMeta };
    let items = res.items;
    if (items.length === 0) {
      const broad = await fetchPhraseRecentApi({ dir: targetDir, limit: 24 });
      if (seq !== fetchSeq) return;
      if (broad?.items?.length) items = broad.items;
      if (broad?.kerningPairs?.length) kerningPairs = broad.kerningPairs;
    }
    recentItems = items;
    if (!keepUserSpecimen) {
      const top = items.find((it) => it.phrase === targetPhrase) ?? null;
      activeSpecimen = top ? toSpecimen(top) : null;
    }
  }

  function handleSelectRecent(item: PhraseRecentItem): void {
    activeSpecimen = toSpecimen(item);
    const missing = Array.from(item.phrase).some((ch) => !/\s/.test(ch) && !(ch in singleCharMeta));
    if (missing) {
      void fetchPhraseRecentApi({ phrase: item.phrase, dir: item.dir, limit: 1 }).then((res) => {
        if (!res) return;
        if (res.singleCharAtlas) singleCharAtlas = { ...singleCharAtlas, ...res.singleCharAtlas };
        if (res.singleCharMeta) singleCharMeta = { ...singleCharMeta, ...res.singleCharMeta };
      });
    }
  }

  let regionSeq = 0;
  async function selectRegion(nextRegion: RegionId): Promise<void> {
    region = nextRegion; appState.selectedOriginId = nextRegion; saveError = '';
    const seq = ++regionSeq;
    const res = await fetchPhraseRoundApi(nextRegion, 12);
    if (seq !== regionSeq) return;
    if (res?.prompts?.length) {
      regionPrompts = res.prompts;
      if (res.counts) counts = { ...counts, ...res.counts };
      phrase = res.prompts[0].phrase; dir = res.prompts[0].dir ?? pickPhraseDirection(nextRegion);
    } else {
      const fb = FALLBACK_PHRASE_PROMPTS.filter((p) => p.region === nextRegion);
      if (fb.length) { regionPrompts = fb; phrase = fb[0].phrase; }
      dir = pickPhraseDirection(nextRegion);
    }
    syncUrl(); void refreshPhraseData(phrase, dir, false);
  }

  function selectPhrase(nextPhrase: string): void {
    const clean = nextPhrase.trim();
    if (!clean) return;
    phrase = clean;
    dir = pickPhraseDirection(region);
    saveError = '';
    syncUrl();
    void refreshPhraseData(clean, dir, false);
  }

  function handleCustomSubmit(e: SubmitEvent): void {
    e.preventDefault();
    const chars = Array.from(customInput.trim().replace(/\s+/g, ''));
    if (chars.length < 2) return;
    selectPhrase(chars.slice(0, 12).join(''));
    customInput = '';
    tab = 'pad';
    syncUrl();
  }

  async function handleSaveCapture(payload: PhraseCapturePayload): Promise<void> {
    saving = true;
    saveError = '';
    try {
      const res = await submitPhraseDrawingApi({
        phrase: payload.phrase, region, dir: payload.dir, strokes: payload.strokes,
        canvasW: payload.canvasW, canvasH: payload.canvasH,
        undoCount: payload.undoCount, clearCount: payload.clearCount, durationMs: payload.durationMs,
        ownerId: getAnonIdSync(), displayName: appState.contributorName || undefined, uiLang: lang,
      });
      if (!res.ok) { saveError = res.error || t(dict, 'phraseSaveError'); return; }
      const rawStrokes = payload.strokes.map((s) => s.pts);
      const analysis = res.analysis ?? analyzePhraseCapture(payload.phrase, payload.strokes, payload.dir);
      activeSpecimen = {
        id: res.id || `live-${Date.now()}`, phrase: payload.phrase, dir: payload.dir,
        strokes: rawStrokes, gapsMs: payload.strokes.map((s) => s.gapMs ?? 0),
        analysis, isLiveUser: true, displayName: appState.contributorName || undefined, region,
      };
      if (res.kerningPairs?.length) kerningPairs = res.kerningPairs;
      counts = { ...counts, [payload.phrase]: (counts[payload.phrase] || 0) + 1 };
      tab = 'lab';
      syncUrl();
      void refreshPhraseData(payload.phrase, payload.dir, true);
    } finally {
      saving = false;
    }
  }

  onMount(() => {
    const onPop = () => {
      const sp = new URLSearchParams(window.location.search);
      const r = sp.get('region') as RegionId | null;
      if (r && REGIONS.includes(r)) region = r;
      const p = sp.get('phrase')?.trim();
      if (p) phrase = p;
      const d = sp.get('dir');
      dir = d === 'v' ? 'v' : d === 'h' ? 'h' : pickPhraseDirection(region);
      tab = sp.get('tab') === 'lab' ? 'lab' : 'pad';
      void refreshPhraseData(phrase, dir, false);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  });
</script>

<main class="page-container phrases-page">
  <h1 class="sr-only">{t(dict, 'phrasesTitle')}</h1>
  <div class="phrases-top">
    <div class="phrases-top-left"><BackButton fallbackHref="/" id="phrases-back-btn" label={t(dict, 'back')} /></div>
    <div class="phrases-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={tab === 'pad'} class="phrases-tab {tab === 'pad' ? 'active' : ''}"
        onclick={() => { tab = 'pad'; syncUrl(); }}>{t(dict, 'phrasesTabPad')}</button>
      <button type="button" role="tab" aria-selected={tab === 'lab'} class="phrases-tab {tab === 'lab' ? 'active' : ''}"
        onclick={() => { tab = 'lab'; syncUrl(); }}>
        <span>{t(dict, 'phrasesTabLab')}</span>
        {#if kerningPairs.length > 0}<span class="phrases-tab-badge">{kerningPairs.length}</span>{/if}
      </button>
    </div>
  </div>

  <div class="phrases-selector-bar">
    <div class="phrases-region-row">
      <div class="phrases-region-pills" role="group">
        {#each REGIONS as r (r)}
          <button type="button" class="phrases-region-pill {region === r ? 'active' : ''}" onclick={() => selectRegion(r)}>
            <span>{REGION_FLAG_MAP[r]}</span><span>{lang === 'en' ? SHORT_TAB_EN[r] : t(dict, `region_${r}`)}</span>
          </button>
        {/each}
      </div>
      <form class="phrases-custom-form" onsubmit={handleCustomSubmit}>
        <input class="phrases-custom-input" type="text" maxlength="16" bind:value={customInput}
          placeholder={t(dict, 'phraseCustomPlaceholder')} aria-label={t(dict, 'phraseCustomPlaceholder')} />
        <button type="submit" class="btn-ghost" disabled={Array.from(customInput.trim().replace(/\s+/g, '')).length < 2}>
          {t(dict, 'phraseCustomUse')}
        </button>
      </form>
    </div>
    <div class="phrases-prompt-strip">
      {#each regionPrompts as p (p.id)}
        <button type="button" class="phrases-prompt-chip {phrase === p.phrase ? 'active' : ''}" onclick={() => selectPhrase(p.phrase)}>
          <span class="phrases-chip-flag" aria-hidden="true">{p.flags}</span>
          <span class="phrases-chip-text">{p.phrase}</span>
          {#if counts[p.phrase]}<span class="phrases-chip-meta">{counts[p.phrase]}</span>{/if}
        </button>
      {/each}
    </div>
  </div>

  {#if tab === 'pad'}
    <PhraseDrawPad {dict} {phrase} flags={currentFlags} translation={currentTranslation} {dir} {saving} errorText={saveError} submitLabel={t(dict, 'phraseSaveInspect')} onSubmit={handleSaveCapture} />
  {:else}
    <PhraseSpecimenLab
      {dict} {phrase} {dir} {activeSpecimen} {recentItems} {kerningPairs}
      {singleCharAtlas} {singleCharMeta}
      onSelectRecent={handleSelectRecent}
      onWriteNow={() => { tab = 'pad'; syncUrl(); }}
    />
  {/if}
</main>
