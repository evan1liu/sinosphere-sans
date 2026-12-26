<script lang="ts">
  import { untrack } from 'svelte';
  import { fitBox } from '$lib/domain/strokeGeometry';
  import type { ClientDrawingMetaPayload } from '$lib/domain/drawingMetaCodec';
  import { ensureExtGlyphRenderable } from '$lib/domain/tofuGuard';
  import type { HistoricalScriptId } from '$lib/domain/catalogRanges';
  import { ORIGIN_CHOICES, ORIGIN_BY_ID } from '$lib/constants';
  import { t, type Dict } from '$lib/i18n';
  import { getAnonIdSync } from '$lib/utils/identity';
  import { saveContributorNameApi, submitDrawingApi, submitDrawingsBatchApi } from '$lib/utils/drawApi';
  import { buildClientDrawingMeta, type CaptureStateSnapshot } from '$lib/utils/strokeCapture';
  import { trackEvent } from '$lib/utils/telemetry';
  import { getAppState } from '$lib/state/appState.svelte';
  import type { AtlasEntry, GlyphMeta, RegionId, ReplayItem, ReplayPayload, Stroke } from '$lib/types';
  import { pickPhraseRound, type PhrasePrompt } from '$lib/domain/phraseCatalog';
  import { analyzePhraseCapture } from '$lib/domain/phraseAnalysis';
  import { fetchPhraseRoundApi, submitPhraseDrawingApi, type PhraseCapturePayload } from '$lib/utils/phraseApi';
  import SessionDrawPad from './SessionDrawPad.svelte';
  import SessionResultsView from './SessionResultsView.svelte';
  import PhraseDrawPad from './PhraseDrawPad.svelte';
  import PhraseSessionResults, { type PhraseSessionItem } from './PhraseSessionResults.svelte';
  import Icon from './Icon.svelte';
  import '$lib/styles/phrases.css';

  interface SessionDraftItem extends ReplayItem {
    drawingMeta?: ClientDrawingMetaPayload;
    completedAtMs?: number;
  }

  const appState = getAppState();

  interface Props {
    dict: Dict;
    initialReplay?: ReplayPayload | null;
    initialScript?: HistoricalScriptId | null;
    onClose: () => void;
    onDrawingSaved?: (glyphId: string, atlasEntry: AtlasEntry) => void;
  }

  let { dict, initialReplay = null, initialScript = null, onClose, onDrawingSaved }: Props = $props();

  const initReplay = untrack(() => initialReplay);
  const activeScript = untrack(() => initialScript);
  let phase = $state<'origin' | 'draw' | 'results' | 'replay' | 'phrase_draw' | 'phrase_results'>(initReplay ? 'replay' : 'origin');
  let sessionMode = $state<'chars' | 'phrases'>('chars');
  let phrasePrompts = $state<PhrasePrompt[]>([]);
  let phraseIdx = $state(0);
  let phraseDir = $state<'h' | 'v'>('h');
  let phraseSaving = $state(false);
  let phraseError = $state('');
  let phraseResults = $state<PhraseSessionItem[]>([]);
  let originId = $state<RegionId>(initReplay?.originId || appState.selectedOriginId || 'cn');
  let nickname = $state<string>(initReplay?.nickname || appState.contributorName || '');
  let loadingRound = $state(false);
  let roundGlyphs = $state<GlyphMeta[]>([]);
  let currentIdx = $state(0);
  let strokes = $state<Stroke[]>([]);
  let draftItems = $state<Array<SessionDraftItem | null>>([]);
  let draftCaptures = $state<Array<CaptureStateSnapshot | null>>([]);
  let draftCompletedAt = $state<Array<number | null>>([]);
  let completedItems = $state<SessionDraftItem[]>(initReplay?.items || []);
  let savedCount = $state(0);
  let saveState = $state<'idle' | 'saving' | 'done'>('idle');
  let failedItems = $state<SessionDraftItem[]>([]);

  let sessionId = '', flushed = false;
  let roundStartMs = 0, roundCompletedFired = false, abandonedFired = false;
  const currentGlyph = $derived(roundGlyphs[currentIdx] || null);
  const displayItems = $derived(phase === 'replay' ? initialReplay?.items || [] : completedItems);

  const toBatchItem = (it: SessionDraftItem, sendNowMs: number) => ({
    glyphId: it.glyphId,
    strokes: it.rawStrokes || it.strokes,
    ...(it.drawingMeta ? { meta: it.drawingMeta } : {}),
    ...(typeof it.completedAtMs === 'number' && Number.isFinite(it.completedAtMs)
      ? { completedOffsetMs: Math.max(-3_600_000, Math.min(0, Math.round(it.completedAtMs - sendNowMs))) }
      : {}),
  });

  async function submitItemsWithRetry(itemsToSave: SessionDraftItem[], region: RegionId): Promise<void> {
    if (itemsToSave.length === 0) return;
    saveState = 'saving';
    const delays = [500, 1200, 2400];
    let remaining = [...itemsToSave];
    let useSingleFallback = false;

    // 1. Atomic single-batch submission (`POST /api/drawings/batch`) — 10x fewer D1 write locks!
    for (let attempt = 0; attempt <= delays.length && remaining.length > 0; attempt++) {
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, delays[attempt - 1]));
      }
      const sendNowMs = Date.now();
      const batchRes = await submitDrawingsBatchApi({
        items: remaining.map((it) => toBatchItem(it, sendNowMs)),
        region,
        sessionId,
        displayName: nickname.trim(),
      });
      if (batchRes.unsupported) {
        useSingleFallback = true;
        break;
      }
      if (batchRes.ok && Array.isArray(batchRes.results)) {
        if (batchRes.stats) appState.mergeStats(batchRes.stats);
        const nextRemaining: SessionDraftItem[] = [];
        for (let idx = 0; idx < remaining.length; idx++) {
          const item = remaining[idx];
          const r = batchRes.results[idx];
          if (r?.ok) {
            savedCount += 1;
            if (r.atlasEntry) {
              appState.notifyDrawingSaved(item.glyphId, r.atlasEntry);
              onDrawingSaved?.(item.glyphId, r.atlasEntry);
            }
          } else if (r?.retryable !== false) {
            nextRemaining.push(item);
          }
        }
        remaining = nextRemaining;
        if (remaining.length === 0) break;
        trackEvent('api_retry', { dim: `/api/drawings/batch:${batchRes.status || 200}`, val: delays[Math.min(attempt, delays.length - 1)], lang: appState.lang });
        continue;
      }
      if (!batchRes.retryable || attempt === delays.length) break;
      trackEvent('api_retry', { dim: `/api/drawings/batch:${batchRes.status || 0}`, val: delays[attempt], lang: appState.lang });
    }

    // 2. Clean backwards-compatible single-item fallback ONLY if batch endpoint is unavailable (404)
    if (useSingleFallback && remaining.length > 0) {
      const failed: SessionDraftItem[] = [];
      for (const it of remaining) {
        let ok = false;
        let lastStatus = 0;
        for (let i = 0; i <= delays.length; i++) {
          if (i > 0) trackEvent('api_retry', { dim: `/api/drawings:${lastStatus}`, val: delays[i - 1], lang: appState.lang });
          const res = await submitDrawingApi({
            glyphId: it.glyphId, strokes: it.rawStrokes || it.strokes, region, sessionId, displayName: nickname.trim(),
            ...(it.drawingMeta ? { meta: it.drawingMeta } : {}),
          });
          if (res.ok) {
            savedCount += 1;
            if (res.stats) appState.mergeStats(res.stats);
            if (res.atlasEntry) {
              appState.notifyDrawingSaved(it.glyphId, res.atlasEntry);
              onDrawingSaved?.(it.glyphId, res.atlasEntry);
            }
            ok = true; break;
          }
          lastStatus = res.status || 0;
          if (!res.retryable || i === delays.length) break;
          await new Promise((r) => setTimeout(r, delays[i]));
        }
        if (!ok) failed.push(it);
      }
      remaining = failed;
    }

    failedItems = remaining;
    saveState = 'done';
  }

  function trackAbandonIfMidRound(): void {
    if (abandonedFired || phase !== 'draw') return;
    const doneCount = draftItems.filter((it) => Boolean(it && (it.rawStrokes?.length || it.strokes.length))).length;
    if (doneCount > 0 && doneCount < 10) {
      abandonedFired = true;
      trackEvent('round_abandoned', { dim: String(doneCount), val: doneCount, lang: appState.lang });
    }
  }

  function flushDrafts(itemsList: Array<SessionDraftItem | null>, mode: 'fetch' | 'beacon' = 'fetch'): void {
    if (flushed) return;
    const ready = itemsList.filter((it): it is SessionDraftItem => Boolean(it && (it.rawStrokes?.length || it.strokes.length)));
    if (ready.length === 0) return;
    flushed = true;
    const chosen = ORIGIN_BY_ID[originId] || ORIGIN_BY_ID.other;
    try {
      const prevSeen = JSON.parse(window.localStorage.getItem('sinosphere_seen_glyphs') || '[]') as string[];
      const newIds = ready.map((it) => it.glyphId);
      window.localStorage.setItem('sinosphere_seen_glyphs', JSON.stringify([...prevSeen.filter((id) => !newIds.includes(id)), ...newIds].slice(-250)));
    } catch { /* ignore */ }
    if (mode === 'beacon' && typeof navigator !== 'undefined' && navigator.sendBeacon) {
      const anonId = getAnonIdSync(), displayName = nickname.trim() || undefined, sendNowMs = Date.now();
      const batchPayload = JSON.stringify({
        items: ready.map((it) => toBatchItem(it, sendNowMs)),
        region: chosen.backendRegion,
        sessionId,
        anonId,
        displayName,
      });
      if (batchPayload.length <= 58000 && navigator.sendBeacon('/api/drawings/batch', new Blob([batchPayload], { type: 'application/json' }))) {
        return;
      }
      for (const it of ready) {
        const body = JSON.stringify({
          glyphId: it.glyphId, strokes: it.rawStrokes || it.strokes, region: chosen.backendRegion, sessionId, anonId, displayName,
          ...(it.drawingMeta ? { meta: it.drawingMeta } : {}),
        });
        navigator.sendBeacon('/api/drawings', new Blob([body], { type: 'application/json' }));
      }
      return;
    }
    void submitItemsWithRetry(ready, chosen.backendRegion);
  }

  $effect(() => {
    const onPageHide = () => {
      if (phase === 'draw') {
        trackAbandonIfMidRound();
        flushDrafts(draftItems, 'beacon');
      }
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') handleCloseModal(); };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('pagehide', onPageHide); window.removeEventListener('keydown', onKey); };
  });

  function handleCloseModal(): void {
    if (phase === 'draw') {
      trackAbandonIfMidRound();
      flushDrafts(draftItems, 'fetch');
    }
    onClose();
  }

  async function startPhraseRound(chosen: (typeof ORIGIN_CHOICES)[number]): Promise<void> {
    let seenPhrases: string[] = [];
    try { seenPhrases = JSON.parse(window.localStorage.getItem('sinosphere_seen_phrases') || '[]'); } catch { seenPhrases = []; }
    const apiRes = await fetchPhraseRoundApi(chosen.id, 3, seenPhrases);
    const prompts = apiRes?.prompts?.length ? apiRes.prompts : pickPhraseRound(chosen.id, 3, {}, seenPhrases);
    if (prompts.length === 0) return;
    phrasePrompts = prompts;
    phraseIdx = 0;
    phraseDir = 'h';
    phraseSaving = false;
    phraseError = '';
    phraseResults = [];
    phase = 'phrase_draw';
  }

  async function handlePhraseSubmit(payload: PhraseCapturePayload): Promise<void> {
    const prompt = phrasePrompts[phraseIdx];
    if (!prompt || phraseSaving) return;
    phraseSaving = true;
    phraseError = '';
    const chosen = ORIGIN_BY_ID[originId] || ORIGIN_BY_ID.other;
    try {
      const res = await submitPhraseDrawingApi({
        phrase: payload.phrase, region: chosen.backendRegion, dir: payload.dir, strokes: payload.strokes,
        canvasW: payload.canvasW, canvasH: payload.canvasH,
        undoCount: payload.undoCount, clearCount: payload.clearCount, durationMs: payload.durationMs,
        sessionId, ownerId: getAnonIdSync(), displayName: nickname.trim() || undefined, uiLang: appState.lang,
      });
      if (!res.ok) { phraseError = res.error || 'Could not save phrase'; return; }
      const rawStrokes = payload.strokes.map((s) => s.pts);
      const analysis = res.analysis ?? analyzePhraseCapture(payload.phrase, payload.strokes, payload.dir);
      phraseResults = [...phraseResults, { id: res.id || `p-${Date.now()}`, phrase: payload.phrase, dir: payload.dir, strokes: rawStrokes, analysis }];
      try {
        const prev = JSON.parse(window.localStorage.getItem('sinosphere_seen_phrases') || '[]') as string[];
        window.localStorage.setItem('sinosphere_seen_phrases', JSON.stringify([...prev.filter((p) => p !== payload.phrase), payload.phrase].slice(-80)));
      } catch { /* ignore */ }
      if (phraseIdx + 1 >= phrasePrompts.length) phase = 'phrase_results';
      else phraseIdx += 1;
    } finally {
      phraseSaving = false;
    }
  }

  async function startRoundWithOrigin(chosenId: RegionId): Promise<void> {
    if (loadingRound) return;
    const chosen = ORIGIN_BY_ID[chosenId] || ORIGIN_BY_ID.other;
    originId = chosen.id;
    appState.selectedOriginId = chosen.id;
    loadingRound = true;
    sessionId = `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    flushed = false;
    roundStartMs = Date.now();
    roundCompletedFired = false;
    abandonedFired = false;
    if (!activeScript && sessionMode === 'phrases') {
      try { await startPhraseRound(chosen); } finally { loadingRound = false; }
      return;
    }
    let seenIds: string[] = [];
    try { seenIds = JSON.parse(window.localStorage.getItem('sinosphere_seen_glyphs') || '[]'); } catch { seenIds = []; }
    try {
      const res = (await fetch('/api/round', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ origin: chosen.id, seenIds, ...(activeScript ? { script: activeScript } : {}) }),
      }).then((r) => r.json())) as { ok?: boolean; glyphs?: GlyphMeta[]; backups?: GlyphMeta[] };
      const glyphs = res.glyphs || [];
      const backups = [...(res.backups || [])];
      const okList = await Promise.all(glyphs.map((g) => ensureExtGlyphRenderable(g.char)));
      const nextRound = glyphs.map((g, idx) => (okList[idx] ? g : backups.shift() || g));
      if (nextRound.length === 0) return;
      roundGlyphs = nextRound; draftItems = new Array(nextRound.length).fill(null);
      draftCaptures = new Array(nextRound.length).fill(null); draftCompletedAt = new Array(nextRound.length).fill(null);
      currentIdx = 0; strokes = []; completedItems = []; savedCount = 0; saveState = 'idle'; failedItems = [];
      phase = 'draw';
      trackEvent('pad_opened', { dim: chosen.id, lang: appState.lang });
    } finally {
      loadingRound = false;
    }
  }

  const buildDraftItem = (
    glyph: GlyphMeta,
    raw: Stroke[],
    capture?: CaptureStateSnapshot | null,
    completedAtMs?: number | null
  ): SessionDraftItem => ({
    glyphId: glyph.id, meta: glyph, strokes: fitBox(raw), rawStrokes: raw, isCrossRegion: Boolean(glyph.isCrossRegion),
    drawingMeta: buildClientDrawingMeta(capture, { surface: 'session', uiLang: appState.lang, strokes: raw }),
    completedAtMs: typeof completedAtMs === 'number' ? completedAtMs : Date.now(),
  });

  function handleStrokesChange(next: Stroke[], nextCapture?: CaptureStateSnapshot): void {
    strokes = next;
    const editedAt = next.length > 0 ? Date.now() : null;
    if (nextCapture) {
      const caps = [...draftCaptures];
      caps[currentIdx] = nextCapture;
      draftCaptures = caps;
    }
    const times = [...draftCompletedAt];
    times[currentIdx] = editedAt;
    draftCompletedAt = times;
    // Keep draftItems[currentIdx] in sync when revisiting an earlier character via Back
    if (draftItems[currentIdx] !== null && currentGlyph) {
      const updated = [...draftItems];
      updated[currentIdx] = next.length > 0
        ? buildDraftItem(currentGlyph, next, nextCapture ?? draftCaptures[currentIdx], editedAt)
        : null;
      draftItems = updated;
    }
  }

  function handleBackCharacter(): void {
    if (currentIdx <= 0) return;
    const next = [...draftItems];
    next[currentIdx] = currentGlyph && strokes.length > 0
      ? buildDraftItem(currentGlyph, strokes, draftCaptures[currentIdx], draftCompletedAt[currentIdx] ?? draftItems[currentIdx]?.completedAtMs)
      : null;
    draftItems = next; currentIdx -= 1; strokes = next[currentIdx]?.rawStrokes || [];
  }

  function handleAdvanceCharacter(): void {
    if (!currentGlyph || strokes.length === 0) return;
    const next = [...draftItems];
    const completedAt = draftCompletedAt[currentIdx] ?? draftItems[currentIdx]?.completedAtMs ?? Date.now();
    next[currentIdx] = buildDraftItem(currentGlyph, strokes, draftCaptures[currentIdx], completedAt);
    draftItems = next;
    trackEvent('char_submitted', { dim: originId, val: currentIdx + 1, lang: appState.lang });
    if (currentIdx + 1 >= roundGlyphs.length) {
      completedItems = next.filter((x): x is SessionDraftItem => Boolean(x));
      strokes = []; phase = 'results';
      if (!roundCompletedFired) {
        roundCompletedFired = true;
        const elapsedSec = roundStartMs ? Math.round((Date.now() - roundStartMs) / 1000) : 0;
        trackEvent('round_completed', { dim: originId, val: elapsedSec, lang: appState.lang });
      }
      flushDrafts(completedItems, 'fetch');
    } else {
      currentIdx += 1; strokes = next[currentIdx]?.rawStrokes || [];
    }
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div class="modal-backdrop" onclick={(e) => { e.preventDefault(); e.stopPropagation(); handleCloseModal(); }} role="dialog" aria-modal="true" aria-label={t(dict, 'startDrawing')} tabindex="-1">
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
  <div class="modal-sheet {phase === 'origin' || phase === 'draw' ? 'modal-sheet-compact' : ''}" onclick={(e) => e.stopPropagation()}>
    {#if phase === 'origin'}
      <div class="modal-header">
        <strong style="font-size:16px;">
          {activeScript ? `${t(dict, `histScript_${activeScript}`)} — ${t(dict, 'whereAreYouFrom')}` : t(dict, 'whereAreYouFrom')}
        </strong>
        <button type="button" class="menu-trigger" onclick={onClose} aria-label={t(dict, 'close')}><Icon name="x" size={20} /></button>
      </div>
      <div class="modal-body" style="padding:18px 20px 22px;">
        {#if !activeScript}
          <div class="session-mode-switch">
            <div class="phrase-seg" role="group">
              <button type="button" class="phrase-seg-btn {sessionMode === 'chars' ? 'active' : ''}" onclick={() => (sessionMode = 'chars')}>
                {t(dict, 'modeTenChars')}
              </button>
              <button type="button" class="phrase-seg-btn {sessionMode === 'phrases' ? 'active' : ''}" onclick={() => (sessionMode = 'phrases')}>
                {t(dict, 'modeThreePhrases')}
              </button>
            </div>
          </div>
        {/if}
        <div class="origin-picker-grid">
          {#each ORIGIN_CHOICES as opt (opt.id)}
            {const locLabel = $derived(t(dict, `region_${opt.id}`))}
            <button type="button" disabled={loadingRound} class="origin-choice-btn {appState.selectedOriginId === opt.id ? 'selected' : ''}" onclick={() => startRoundWithOrigin(opt.id)}>
              <span class="origin-choice-flag">{opt.flag}</span>
              <span class="origin-choice-label">{locLabel}</span>
              {#if opt.native !== locLabel}<span class="origin-choice-native">{opt.native}</span>{/if}
            </button>
          {/each}
        </div>
      </div>
    {:else if phase === 'draw' && currentGlyph}
      <SessionDrawPad
        lang={appState.lang} {dict} glyph={currentGlyph} stepIdx={currentIdx} totalSteps={roundGlyphs.length} {strokes}
        captureState={draftCaptures[currentIdx] ?? null}
        onStrokesChange={handleStrokesChange}
        onBack={handleBackCharacter} onNext={handleAdvanceCharacter} onClose={handleCloseModal}
      />
    {:else if phase === 'phrase_draw' && phrasePrompts[phraseIdx]}
      <div class="modal-header">
        <div style="display:flex;align-items:center;gap:8px;">
          <strong style="font-size:15px;">{t(dict, 'phrasesTitle')}</strong>
          <span class="session-step-badge">{phraseIdx + 1} / {phrasePrompts.length}</span>
        </div>
        <button type="button" class="menu-trigger" onclick={handleCloseModal} aria-label={t(dict, 'close')}><Icon name="x" size={20} /></button>
      </div>
      <div class="modal-body" style="padding:16px 20px 20px;">
        <div class="session-progress-bar" style="margin-bottom:12px;">
          <div class="session-progress-fill" style="width:{((phraseIdx + 1) / Math.max(1, phrasePrompts.length)) * 100}%;"></div>
        </div>
        <PhraseDrawPad
          {dict} phrase={phrasePrompts[phraseIdx].phrase}
          gloss={phrasePrompts[phraseIdx].hint} dir={phraseDir} compact saving={phraseSaving} errorText={phraseError}
          submitLabel={phraseIdx + 1 < phrasePrompts.length ? t(dict, 'phraseSaveNext') : t(dict, 'phraseSaveInspect')}
          onDirChange={(d) => (phraseDir = d)} onSubmit={handlePhraseSubmit}
        />
      </div>
    {:else if phase === 'phrase_results'}
      <PhraseSessionResults
        {dict} {originId} items={phraseResults}
        onWriteAnother={() => startRoundWithOrigin(originId)}
        {onClose}
      />
    {:else}
      <SessionResultsView
        lang={appState.lang} {dict} phase={phase === 'replay' ? 'replay' : 'results'} {originId} {nickname} items={displayItems}
        {saveState} {savedCount} failedCount={failedItems.length}
        onSyncNickname={() => {
          const clean = nickname.trim();
          if (clean) { appState.contributorName = clean; void saveContributorNameApi(clean); }
          return clean;
        }}
        onRetryFailed={() => {
          const toRetry = [...failedItems]; failedItems = [];
          void submitItemsWithRetry(toRetry, (ORIGIN_BY_ID[originId] || ORIGIN_BY_ID.other).backendRegion);
        }}
        onStartAnother={() => startRoundWithOrigin(originId)}
        onDrawOwn={() => (phase = 'origin')}
        {onClose}
      />
    {/if}
  </div>
</div>
