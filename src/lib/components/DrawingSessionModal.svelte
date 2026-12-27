<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { fitBox } from '$lib/domain/strokeGeometry';
  import type { ClientDrawingMetaPayload } from '$lib/domain/drawingMetaCodec';
  import { ensureExtGlyphRenderable } from '$lib/domain/tofuGuard';
  import type { HistoricalScriptId } from '$lib/domain/catalogRanges';
  import { normalizeRegionId, ORIGIN_CHOICES, ORIGIN_BY_ID, REGION_FLAG_MAP } from '$lib/constants';
  import { t, type Dict } from '$lib/i18n';
  import { getAnonIdSync } from '$lib/utils/identity';
  import { saveContributorNameApi, submitDrawingApi, submitDrawingsBatchApi } from '$lib/utils/drawApi';
  import { buildClientDrawingMeta, type CaptureStateSnapshot } from '$lib/utils/strokeCapture';
  import { trackEvent } from '$lib/utils/telemetry';
  import { getAppState, isInspectableChar } from '$lib/state/appState.svelte';
  import type { AtlasEntry, GlyphMeta, RegionalReading, RegionId, ReplayItem, ReplayPayload, Stroke } from '$lib/types';
  import { fallbackGamePhrase, getPhraseTranslation, pickPhraseDirection, type PhrasePrompt } from '$lib/domain/phraseCatalog';
  import { analyzePhraseCapture, type PhraseAnalysis } from '$lib/domain/phraseAnalysis';
  import type { PhraseStrokeInput } from '$lib/domain/phraseCodec';
  import { fetchPhraseRoundApi, submitPhraseDrawingApi, type PhraseCapturePayload } from '$lib/utils/phraseApi';
  import SessionDrawPad from './SessionDrawPad.svelte';
  import SessionResultsView, { type SessionPhraseResult } from './SessionResultsView.svelte';
  import PhraseDrawPad from './PhraseDrawPad.svelte';
  import Icon from './Icon.svelte';
  import '$lib/styles/phrases.css';

  const ROUND_TOTAL_STEPS = 10;
  const PHRASE_SLOT_INDICES = new Set([3, 7]);

  interface SessionDraftItem extends ReplayItem {
    drawingMeta?: ClientDrawingMetaPayload;
    completedAtMs?: number;
  }

  interface PhraseDraftItem {
    prompt: PhrasePrompt;
    dir: 'h' | 'v';
    payload: PhraseCapturePayload;
    analysis: PhraseAnalysis;
  }

  type RoundStep =
    | { kind: 'char'; glyph: GlyphMeta }
    | { kind: 'phrase'; prompt: PhrasePrompt; dir: 'h' | 'v' };

  const appState = getAppState();

  interface Props {
    dict: Dict;
    /** 'page' = dedicated /play page layout (no backdrop); 'modal' = legacy overlay. */
    mode?: 'page' | 'modal';
    initialReplay?: ReplayPayload | null;
    initialScript?: HistoricalScriptId | null;
    onClose: () => void;
    onDrawOwn?: () => void;
    onDrawingSaved?: (glyphId: string, atlasEntry: AtlasEntry) => void;
  }

  let { dict, mode = 'modal', initialReplay = null, initialScript = null, onClose, onDrawOwn, onDrawingSaved }: Props = $props();

  const initReplay = untrack(() => initialReplay);
  const activeScript = untrack(() => initialScript);
  let phase = $state<'origin' | 'draw' | 'results' | 'replay'>(initReplay ? 'replay' : 'origin');
  let originId = $state<RegionId>(initReplay?.originId || appState.selectedOriginId || 'cn');
  let nickname = $state<string>(initReplay?.nickname || appState.contributorName || '');
  let loadingRound = $state(false);
  let roundSteps = $state<RoundStep[]>([]);
  let readingsById = $state.raw<Record<string, RegionalReading[]>>({});
  let totalRoundSteps = $state<number>(ROUND_TOTAL_STEPS);
  let currentStepIdx = $state(0);

  // Per-step draft state (unified across single-char and freehand phrase steps)
  let strokes = $state<Stroke[]>([]);
  let draftCharItems = $state<Array<SessionDraftItem | null>>([]);
  let draftCaptures = $state<Array<CaptureStateSnapshot | null>>([]);
  let draftCompletedAt = $state<Array<number | null>>([]);
  let draftPhraseItems = $state<Array<PhraseDraftItem | null>>([]);
  let draftPhraseRawStrokes = $state<Array<PhraseStrokeInput[] | null>>([]);

  // Completed round state
  let completedCharItems = $state<SessionDraftItem[]>(initReplay?.items || []);
  let completedPhraseItems = $state<SessionPhraseResult[]>([]);
  let savedCount = $state(0);
  let saveState = $state<'idle' | 'saving' | 'done'>('idle');
  let failedCharItems = $state<SessionDraftItem[]>([]);
  let failedPhraseItems = $state<PhraseDraftItem[]>([]);

  let sessionId = '', flushed = false;
  let roundStartMs = 0, roundCompletedFired = false, abandonedFired = false;

  const currentStep = $derived(roundSteps[currentStepIdx] || null);
  const inspectLabel = $derived(t(dict, 'playInspectChar') !== 'playInspectChar' ? t(dict, 'playInspectChar') : 'Inspect character');
  const displayCharItems = $derived(phase === 'replay' ? initialReplay?.items || [] : completedCharItems);
  const displayPhraseItems = $derived<SessionPhraseResult[]>(
    phase === 'replay'
      ? (initialReplay?.phrases || []).map((p) => ({
          id: p.id,
          phrase: p.phrase,
          flags: p.flags || REGION_FLAG_MAP[p.region] || '🌐',
          region: normalizeRegionId(p.region),
          dir: p.dir === 'v' ? 'v' : 'h',
          charCount: Array.from(p.phrase).length,
          strokes: p.strokes,
          analysis: null,
        }))
      : completedPhraseItems
  );
  const failedTotalSteps = $derived(failedCharItems.length + failedPhraseItems.length);

  const toBatchItem = (it: SessionDraftItem, sendNowMs: number) => ({
    glyphId: it.glyphId,
    strokes: it.rawStrokes || it.strokes,
    ...(it.drawingMeta ? { meta: it.drawingMeta } : {}),
    ...(typeof it.completedAtMs === 'number' && Number.isFinite(it.completedAtMs)
      ? { completedOffsetMs: Math.max(-3_600_000, Math.min(0, Math.round(it.completedAtMs - sendNowMs))) }
      : {}),
  });

  async function submitUnifiedRoundWithRetry(
    charsToSave: SessionDraftItem[],
    phrasesToSave: PhraseDraftItem[],
    region: RegionId
  ): Promise<void> {
    if (charsToSave.length === 0 && phrasesToSave.length === 0) return;
    saveState = 'saving';
    const delays = [500, 1200, 2400];

    const saveCharsPromise = (async (): Promise<SessionDraftItem[]> => {
      if (charsToSave.length === 0) return [];
      let remaining = [...charsToSave];
      let useSingleFallback = false;

      for (let attempt = 0; attempt <= delays.length && remaining.length > 0; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, delays[attempt - 1]));
        const sendNowMs = Date.now();
        const batchRes = await submitDrawingsBatchApi({
          items: remaining.map((it) => toBatchItem(it, sendNowMs)),
          region,
          sessionId,
          displayName: nickname.trim(),
        });
        if (batchRes.unsupported) { useSingleFallback = true; break; }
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
      return remaining;
    })();

    const savePhrasesPromise = (async (): Promise<PhraseDraftItem[]> => {
      if (phrasesToSave.length === 0) return [];
      const failed: PhraseDraftItem[] = [];
      const ownerId = getAnonIdSync();
      const cleanName = nickname.trim() || undefined;
      for (const p of phrasesToSave) {
        let ok = false;
        for (let attempt = 0; attempt <= 2; attempt++) {
          if (attempt > 0) await new Promise((r) => setTimeout(r, delays[attempt - 1]));
          const res = await submitPhraseDrawingApi({
            phrase: p.payload.phrase,
            region,
            dir: p.dir,
            strokes: p.payload.strokes,
            canvasW: p.payload.canvasW,
            canvasH: p.payload.canvasH,
            undoCount: p.payload.undoCount,
            clearCount: p.payload.clearCount,
            durationMs: p.payload.durationMs,
            sessionId,
            ownerId,
            displayName: cleanName,
            uiLang: appState.lang,
          });
          if (res.ok) {
            savedCount += 1;
            if (res.id || res.analysis) {
              completedPhraseItems = completedPhraseItems.map((item) =>
                item.phrase === p.prompt.phrase && item.dir === p.dir
                  ? { ...item, id: res.id || item.id, analysis: res.analysis ?? item.analysis }
                  : item
              );
            }
            try {
              const prev = JSON.parse(window.localStorage.getItem('sinosphere_seen_phrases') || '[]') as string[];
              window.localStorage.setItem(
                'sinosphere_seen_phrases',
                JSON.stringify([...prev.filter((x) => x !== p.prompt.phrase), p.prompt.phrase].slice(-80))
              );
            } catch { /* ignore */ }
            ok = true;
            break;
          }
        }
        if (!ok) failed.push(p);
      }
      return failed;
    })();

    const [remChars, remPhrases] = await Promise.all([saveCharsPromise, savePhrasesPromise]);
    failedCharItems = remChars;
    failedPhraseItems = remPhrases;
    saveState = 'done';
  }

  function countDoneSteps(): number {
    const singleDone = draftCharItems.filter((it) => Boolean(it && (it.rawStrokes?.length || it.strokes.length))).length;
    const phraseDone = draftPhraseItems.filter((it) => Boolean(it && it.payload.strokes.length > 0)).length;
    return singleDone + phraseDone;
  }

  function trackAbandonIfMidRound(): void {
    if (abandonedFired || phase !== 'draw') return;
    const doneCount = countDoneSteps();
    if (doneCount > 0 && doneCount < totalRoundSteps) {
      abandonedFired = true;
      trackEvent('round_abandoned', { dim: String(doneCount), val: doneCount, lang: appState.lang });
    }
  }

  function flushDrafts(
    charList: Array<SessionDraftItem | null>,
    phraseList: Array<PhraseDraftItem | null>,
    mode: 'fetch' | 'beacon' = 'fetch'
  ): void {
    if (flushed) return;
    const readyChars = charList.filter((it): it is SessionDraftItem => Boolean(it && (it.rawStrokes?.length || it.strokes.length)));
    const readyPhrases = phraseList.filter((it): it is PhraseDraftItem => Boolean(it && it.payload.strokes.length > 0));
    if (readyChars.length === 0 && readyPhrases.length === 0) return;
    flushed = true;
    const chosen = ORIGIN_BY_ID[originId] || ORIGIN_BY_ID.other;
    try {
      const prevSeen = JSON.parse(window.localStorage.getItem('sinosphere_seen_glyphs') || '[]') as string[];
      const newIds = readyChars.map((it) => it.glyphId);
      window.localStorage.setItem('sinosphere_seen_glyphs', JSON.stringify([...prevSeen.filter((id) => !newIds.includes(id)), ...newIds].slice(-250)));
    } catch { /* ignore */ }

    if (mode === 'beacon' && typeof navigator !== 'undefined' && navigator.sendBeacon) {
      const anonId = getAnonIdSync(), displayName = nickname.trim() || undefined, sendNowMs = Date.now();
      if (readyChars.length > 0) {
        const batchPayload = JSON.stringify({
          items: readyChars.map((it) => toBatchItem(it, sendNowMs)),
          region: chosen.backendRegion,
          sessionId,
          anonId,
          displayName,
        });
        if (!(batchPayload.length <= 58000 && navigator.sendBeacon('/api/drawings/batch', new Blob([batchPayload], { type: 'application/json' })))) {
          for (const it of readyChars) {
            const body = JSON.stringify({
              glyphId: it.glyphId, strokes: it.rawStrokes || it.strokes, region: chosen.backendRegion, sessionId, anonId, displayName,
              ...(it.drawingMeta ? { meta: it.drawingMeta } : {}),
            });
            navigator.sendBeacon('/api/drawings', new Blob([body], { type: 'application/json' }));
          }
        }
      }
      for (const p of readyPhrases) {
        const body = JSON.stringify({
          phrase: p.payload.phrase, region: chosen.backendRegion, dir: p.dir, strokes: p.payload.strokes,
          canvasW: p.payload.canvasW, canvasH: p.payload.canvasH,
          undoCount: p.payload.undoCount, clearCount: p.payload.clearCount, durationMs: p.payload.durationMs,
          sessionId, ownerId: anonId, displayName, uiLang: appState.lang,
        });
        navigator.sendBeacon('/api/phrases/drawings', new Blob([body], { type: 'application/json' }));
      }
      return;
    }
    void submitUnifiedRoundWithRetry(readyChars, readyPhrases, chosen.backendRegion);
  }

  $effect(() => {
    const onPageHide = () => {
      if (phase === 'draw') {
        trackAbandonIfMidRound();
        flushDrafts(draftCharItems, draftPhraseItems, 'beacon');
      }
    };
    // Escape closes only the legacy overlay, and never while the floating character window sits on top.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && mode === 'modal' && !appState.charModal) handleCloseModal(); };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('pagehide', onPageHide); window.removeEventListener('keydown', onKey); };
  });

  // Leaving /play mid-round (header link, "View page", Back) still saves finished steps.
  onDestroy(() => {
    if (phase === 'draw' && typeof window !== 'undefined') {
      trackAbandonIfMidRound();
      flushDrafts(draftCharItems, draftPhraseItems, 'fetch');
    }
  });

  function handleCloseModal(): void {
    if (phase === 'draw') {
      trackAbandonIfMidRound();
      flushDrafts(draftCharItems, draftPhraseItems, 'fetch');
    }
    onClose();
  }

  async function startRoundWithOrigin(chosenId: RegionId): Promise<void> {
    if (loadingRound) return;
    loadingRound = true;
    const chosen = ORIGIN_BY_ID[chosenId] || ORIGIN_BY_ID.other;
    originId = chosen.id; appState.selectedOriginId = chosen.id;
    sessionId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `s-${Date.now()}`;
    flushed = false; roundStartMs = Date.now(); roundCompletedFired = false; abandonedFired = false;

    let seenIds: string[] = [];
    let seenPhrases: string[] = [];
    try { seenIds = JSON.parse(window.localStorage.getItem('sinosphere_seen_glyphs') || '[]'); } catch { seenIds = []; }
    try { seenPhrases = JSON.parse(window.localStorage.getItem('sinosphere_seen_phrases') || '[]'); } catch { seenPhrases = []; }

    try {
      const [charRes, phraseRes] = await Promise.all([
        fetch('/api/round', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ origin: chosen.id, seenIds, ...(activeScript ? { script: activeScript } : {}) }),
        }).then((r) => r.json()) as Promise<{
          ok?: boolean; glyphs?: GlyphMeta[]; backups?: GlyphMeta[]; readingsById?: Record<string, RegionalReading[]>;
        }>,
        activeScript ? Promise.resolve(null) : fetchPhraseRoundApi(chosen.id, 2, seenPhrases, true),
      ]);

      readingsById = charRes.readingsById && typeof charRes.readingsById === 'object' ? charRes.readingsById : {};
      const glyphs = charRes.glyphs || [];
      const backups = [...(charRes.backups || [])];
      const okList = await Promise.all(glyphs.map((g) => ensureExtGlyphRenderable(g.char)));
      const verifiedGlyphs = glyphs.map((g, idx) => (okList[idx] ? g : backups.shift() || g));
      if (verifiedGlyphs.length === 0) return;

      const steps: RoundStep[] = [];
      if (activeScript) {
        verifiedGlyphs.forEach((g) => steps.push({ kind: 'char', glyph: g }));
      } else {
        // Unified 10-step game [R493]: 8 single chars + 2 everyday multi-char phrases (each counts as 1 step)
        const pickedPhrases: PhrasePrompt[] = [...(phraseRes?.prompts ?? [])].slice(0, 2);
        while (pickedPhrases.length < 2) {
          pickedPhrases.push(fallbackGamePhrase(chosen.id, [...seenPhrases, ...pickedPhrases.map((p) => p.phrase)]));
        }
        const phraseCharSet = new Set(pickedPhrases.flatMap((p) => p.chars));
        const singleTarget = ROUND_TOTAL_STEPS - pickedPhrases.length;
        const singleSlice = [
          ...verifiedGlyphs.filter((g) => !phraseCharSet.has(g.char)),
          ...backups.filter((g) => !phraseCharSet.has(g.char)),
          ...verifiedGlyphs,
        ].slice(0, singleTarget);

        let singleIdx = 0, phraseIdx = 0;
        for (let slot = 0; slot < singleSlice.length + pickedPhrases.length; slot++) {
          if (PHRASE_SLOT_INDICES.has(slot) && phraseIdx < pickedPhrases.length) {
            const p = pickedPhrases[phraseIdx++];
            steps.push({ kind: 'phrase', prompt: p, dir: p.dir ?? pickPhraseDirection(p.region) });
          } else if (singleIdx < singleSlice.length) {
            steps.push({ kind: 'char', glyph: singleSlice[singleIdx++] });
          } else if (phraseIdx < pickedPhrases.length) {
            const p = pickedPhrases[phraseIdx++];
            steps.push({ kind: 'phrase', prompt: p, dir: p.dir ?? pickPhraseDirection(p.region) });
          }
        }
      }

      roundSteps = steps;
      totalRoundSteps = steps.length || ROUND_TOTAL_STEPS;
      draftCharItems = new Array(steps.length).fill(null);
      draftCaptures = new Array(steps.length).fill(null);
      draftCompletedAt = new Array(steps.length).fill(null);
      draftPhraseItems = new Array(steps.length).fill(null);
      draftPhraseRawStrokes = new Array(steps.length).fill(null);
      currentStepIdx = 0;
      strokes = [];
      completedCharItems = [];
      completedPhraseItems = [];
      savedCount = 0;
      saveState = 'idle';
      failedCharItems = [];
      failedPhraseItems = [];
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
    const step = currentStep;
    if (!step || step.kind !== 'char') return;
    const editedAt = next.length > 0 ? Date.now() : null;
    if (nextCapture) {
      const caps = [...draftCaptures];
      caps[currentStepIdx] = nextCapture;
      draftCaptures = caps;
    }
    const times = [...draftCompletedAt];
    times[currentStepIdx] = editedAt;
    draftCompletedAt = times;
    if (draftCharItems[currentStepIdx] !== null) {
      const updated = [...draftCharItems];
      updated[currentStepIdx] = next.length > 0
        ? buildDraftItem(step.glyph, next, nextCapture ?? draftCaptures[currentStepIdx], editedAt)
        : null;
      draftCharItems = updated;
    }
  }

  function handlePhraseStrokesDraft(next: PhraseStrokeInput[]): void {
    const arr = [...draftPhraseRawStrokes];
    arr[currentStepIdx] = next.length > 0 ? next : null;
    draftPhraseRawStrokes = arr;
  }

  function moveToStep(nextIdx: number): void {
    currentStepIdx = nextIdx;
    const target = roundSteps[nextIdx];
    strokes = target?.kind === 'char' ? draftCharItems[nextIdx]?.rawStrokes || [] : [];
  }

  function handleBackStep(): void {
    if (currentStepIdx <= 0) return;
    const step = currentStep;
    if (step?.kind === 'char') {
      const next = [...draftCharItems];
      next[currentStepIdx] = strokes.length > 0
        ? buildDraftItem(step.glyph, strokes, draftCaptures[currentStepIdx], draftCompletedAt[currentStepIdx] ?? draftCharItems[currentStepIdx]?.completedAtMs)
        : null;
      draftCharItems = next;
    }
    moveToStep(currentStepIdx - 1);
  }

  function finishRound(
    nextChars: Array<SessionDraftItem | null>,
    nextPhrases: Array<PhraseDraftItem | null>
  ): void {
    completedCharItems = nextChars.filter((x): x is SessionDraftItem => Boolean(x));
    const readyPhrases = nextPhrases.filter((x): x is PhraseDraftItem => Boolean(x));
    completedPhraseItems = readyPhrases.map((p, idx) => ({
      id: `local-phrase-${idx}-${Date.now()}`,
      phrase: p.prompt.phrase,
      flags: p.prompt.flags,
      region: p.prompt.region,
      dir: p.dir,
      charCount: p.prompt.chars.length,
      strokes: p.payload.strokes.map((s) => s.pts),
      analysis: p.analysis,
    }));
    strokes = [];
    phase = 'results';
    if (!roundCompletedFired) {
      roundCompletedFired = true;
      const elapsedSec = roundStartMs ? Math.round((Date.now() - roundStartMs) / 1000) : 0;
      trackEvent('round_completed', { dim: originId, val: elapsedSec, lang: appState.lang });
    }
    flushDrafts(nextChars, nextPhrases, 'fetch');
  }

  function handleAdvanceCharacter(): void {
    const step = currentStep;
    if (!step || step.kind !== 'char' || strokes.length === 0) return;
    const nextChars = [...draftCharItems];
    const completedAt = draftCompletedAt[currentStepIdx] ?? draftCharItems[currentStepIdx]?.completedAtMs ?? Date.now();
    nextChars[currentStepIdx] = buildDraftItem(step.glyph, strokes, draftCaptures[currentStepIdx], completedAt);
    draftCharItems = nextChars;
    trackEvent('char_submitted', { dim: originId, val: currentStepIdx + 1, lang: appState.lang });
    if (currentStepIdx + 1 >= roundSteps.length) {
      finishRound(nextChars, draftPhraseItems);
    } else {
      moveToStep(currentStepIdx + 1);
    }
  }

  function handleAdvancePhrase(payload: PhraseCapturePayload): void {
    const step = currentStep;
    if (!step || step.kind !== 'phrase' || payload.strokes.length === 0) return;
    const analysis = analyzePhraseCapture(step.prompt.phrase, payload.strokes, step.dir);
    const nextPhrases = [...draftPhraseItems];
    nextPhrases[currentStepIdx] = { prompt: step.prompt, dir: step.dir, payload, analysis };
    draftPhraseItems = nextPhrases;
    const nextRaw = [...draftPhraseRawStrokes];
    nextRaw[currentStepIdx] = payload.strokes;
    draftPhraseRawStrokes = nextRaw;
    trackEvent('char_submitted', { dim: originId, val: currentStepIdx + 1, lang: appState.lang });
    if (currentStepIdx + 1 >= roundSteps.length) {
      finishRound(draftCharItems, nextPhrases);
    } else {
      moveToStep(currentStepIdx + 1);
    }
  }
</script>

{#snippet sessionBody()}
    {#if phase === 'origin'}
      <div class="modal-header">
        <strong style="font-size:16px;">
          {activeScript ? `${t(dict, `histScript_${activeScript}`)} — ${t(dict, 'whereAreYouFrom')}` : t(dict, 'whereAreYouFrom')}
        </strong>
        <button type="button" class="menu-trigger" onclick={onClose} aria-label={t(dict, 'close')}><Icon name="x" size={20} /></button>
      </div>
      <div class="modal-body" style="padding:18px 20px 22px;">
        <div class="origin-picker-grid">
          {#each ORIGIN_CHOICES as opt (opt.id)}
            {const locLabel = $derived(t(dict, `region_${opt.id}`))}
            <button type="button" disabled={loadingRound} class="origin-choice-btn {appState.selectedOriginId === opt.id ? 'selected' : ''}" onclick={() => startRoundWithOrigin(opt.id)}>
              <span class="origin-choice-flag">{opt.flag}</span>
              <span class="origin-choice-label">{locLabel}</span>
              {#if opt.id !== 'other' && opt.native !== locLabel}<span class="origin-choice-native">{opt.native}</span>{/if}
            </button>
          {/each}
        </div>
      </div>
    {:else if phase === 'draw' && currentStep?.kind === 'char'}
      <SessionDrawPad
        lang={appState.lang}
        {dict}
        glyph={currentStep.glyph}
        {originId}
        regionalReadings={readingsById[currentStep.glyph.id] ?? []}
        stepIdx={currentStepIdx}
        totalSteps={roundSteps.length}
        stepBadgeText={`${currentStepIdx + 1} / ${totalRoundSteps}`}
        progressPct={((currentStepIdx + 1) / Math.max(1, totalRoundSteps)) * 100}
        isLastStep={currentStepIdx + 1 >= roundSteps.length}
        {strokes}
        captureState={draftCaptures[currentStepIdx] ?? null}
        onStrokesChange={handleStrokesChange}
        onBack={handleBackStep}
        onNext={handleAdvanceCharacter}
        onClose={handleCloseModal}
      />
    {:else if phase === 'draw' && currentStep?.kind === 'phrase'}
      {const phraseStep = $derived(currentStep)}
      {const translationText = $derived(getPhraseTranslation(phraseStep.prompt, appState.lang))}
      <div class="session-progress-bar" aria-hidden="true">
        <div class="session-progress-fill" style="width:{((currentStepIdx + 1) / Math.max(1, totalRoundSteps)) * 100}%;"></div>
      </div>
      <div class="modal-header phrase-modal-header">
        <span class="session-step-badge">{currentStepIdx + 1} / {totalRoundSteps}</span>
        <div class="phrase-modal-head-center">
          <span class="phrase-flags" aria-hidden="true">{phraseStep.prompt.flags}</span>
          <span class="phrase-modal-prompt-text">{#each Array.from(phraseStep.prompt.phrase) as ch, chIdx (`${chIdx}-${ch}`)}{#if isInspectableChar(ch)}<button type="button" class="prompt-char-btn" title={inspectLabel} onclick={() => appState.openCharModal(ch)}>{ch}</button>{:else}{ch}{/if}{/each}</span>
        </div>
        <button type="button" class="menu-trigger" onclick={handleCloseModal} aria-label={t(dict, 'close')}><Icon name="x" size={20} /></button>
      </div>
      <div class="modal-body phrase-modal-body">
        <PhraseDrawPad
          {dict}
          phrase={phraseStep.prompt.phrase}
          flags={phraseStep.prompt.flags}
          translation={translationText}
          dir={phraseStep.dir}
          compact
          hidePromptTitle
          initialStrokes={draftPhraseRawStrokes[currentStepIdx] ?? draftPhraseItems[currentStepIdx]?.payload.strokes}
          showBack={currentStepIdx > 0}
          onBack={handleBackStep}
          onStrokesChange={handlePhraseStrokesDraft}
          submitLabel={currentStepIdx + 1 >= roundSteps.length ? t(dict, 'seeMyResults') : t(dict, 'next')}
          onSubmit={handleAdvancePhrase}
        />
      </div>
    {:else}
      <SessionResultsView
        lang={appState.lang}
        {dict}
        phase={phase === 'replay' ? 'replay' : 'results'}
        {originId}
        {nickname}
        items={displayCharItems}
        phraseItems={displayPhraseItems}
        {saveState}
        {savedCount}
        failedCount={failedTotalSteps}
        onSyncNickname={() => {
          const clean = nickname.trim();
          if (clean) { appState.contributorName = clean; void saveContributorNameApi(clean); }
          return clean;
        }}
        onRetryFailed={() => {
          const retryChars = [...failedCharItems];
          const retryPhrases = [...failedPhraseItems];
          failedCharItems = [];
          failedPhraseItems = [];
          void submitUnifiedRoundWithRetry(retryChars, retryPhrases, (ORIGIN_BY_ID[originId] || ORIGIN_BY_ID.other).backendRegion);
        }}
        onStartAnother={() => startRoundWithOrigin(originId)}
        onDrawOwn={() => (onDrawOwn ? onDrawOwn() : (phase = 'origin'))}
        {onClose}
      />
    {/if}
{/snippet}

{#if mode === 'page'}
  <section class="play-page-stage" aria-label={t(dict, 'startDrawing')}>
    <div class="modal-sheet {phase === 'origin' || (phase === 'draw' && currentStep?.kind === 'char') ? 'modal-sheet-compact' : ''} {phase === 'draw' && currentStep?.kind === 'phrase' ? 'modal-sheet-phrase' : ''} play-page-sheet">
      {@render sessionBody()}
    </div>
  </section>
{:else}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="modal-backdrop" onclick={(e) => { e.preventDefault(); e.stopPropagation(); handleCloseModal(); }} role="dialog" aria-modal="true" aria-label={t(dict, 'startDrawing')} tabindex="-1">
    <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
    <div class="modal-sheet {phase === 'origin' || (phase === 'draw' && currentStep?.kind === 'char') ? 'modal-sheet-compact' : ''} {phase === 'draw' && currentStep?.kind === 'phrase' ? 'modal-sheet-phrase' : ''}" onclick={(e) => e.stopPropagation()}>
      {@render sessionBody()}
    </div>
  </div>
{/if}

<style>
  .play-page-stage {
    display: flex;
    justify-content: center;
    width: 100%;
    padding: 4px 0 24px;
  }
  .play-page-sheet {
    max-height: none;
    margin: 0 auto;
    box-shadow: var(--shadow-card);
  }
  .prompt-char-btn {
    font: inherit;
    color: inherit;
    letter-spacing: inherit;
    line-height: inherit;
    background: none;
    border: 0;
    padding: 0;
    margin: 0;
    cursor: pointer;
    border-radius: 4px;
    transition: color 0.14s ease, background 0.14s ease;
  }
  .prompt-char-btn:hover {
    color: var(--seal);
    background: var(--paper-deep);
  }
  .prompt-char-btn:focus-visible {
    outline: 2px solid var(--seal);
    outline-offset: 2px;
  }
</style>
