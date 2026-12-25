import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  ArrowLeft,
  ArrowRight,
  Share2,
  Play,
  RotateCcw,
  Undo2,
  Trash2,
  Coffee,
  ArrowUpRight,
  Download,
} from 'lucide-react';
import { fitBox } from '../../shared/averaging.js';
import { STROKE_WIDTH } from '../../shared/strokePath.js';
import { t } from '../../shared/i18n.js';
import { getStripeDonationUrl } from '../../shared/donations.js';
import { isInAppWebView, trackEvent } from '../utils/telemetry.js';
import {
  ORIGIN_CHOICES,
  ORIGIN_BY_ID,
  pickCrossRegionRound,
  buildReplayUrl,
  renderSessionCardBlob,
} from '../utils/shareSession.js';
import GlyphSvg from './GlyphSvg.jsx';
import { getAnonIdSync } from '../utils/identity.js';

export default function DrawingSessionModal({
  lang = 'en',
  atlas = {},
  contributorName = '',
  onSaveContributorName,
  selectedOriginId = null,
  initialReplay = null,
  onSelectOrigin,
  onSubmitDrawing,
  onOpenDonations,
  onDownloadFont,
  downloadingFont = false,
  onClose,
}) {
  const [phase, setPhase] = useState(initialReplay ? 'replay' : 'origin');
  const [originId, setOriginId] = useState(
    initialReplay?.originId || selectedOriginId || 'cn'
  );
  const [nickname, setNickname] = useState(
    initialReplay?.nickname || contributorName || ''
  );
  const [roundGlyphs, setRoundGlyphs] = useState([]);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [strokes, setStrokes] = useState([]);
  const [activeStroke, setActiveStroke] = useState(null);
  const [draftItems, setDraftItems] = useState([]);
  const [completedItems, setCompletedItems] = useState(initialReplay?.items || []);

  // Playback state for results / shared replay (plays immediately, Replay restarts from stroke 1)
  const [replaying, setReplaying] = useState(true);
  const [playTick, setPlayTick] = useState(1);
  const [replayNonce, setReplayNonce] = useState(0);

  const [sharingImage, setSharingImage] = useState(false);
  const [savedCount, setSavedCount] = useState(0);
  const [saveState, setSaveState] = useState('idle');
  const [failedItems, setFailedItems] = useState([]);

  const canvasRef = useRef(null);
  const drawingRef = useRef(false);
  const activeStrokeRef = useRef(null);
  const sessionIdRef = useRef('');
  const flushedRef = useRef(false);
  const latestDraftsRef = useRef([]);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const originRef = useRef(originId);
  originRef.current = originId;
  const nicknameRef = useRef(nickname);
  nicknameRef.current = nickname;
  const langRef = useRef(lang);
  langRef.current = lang;
  const roundStartRef = useRef(0);
  const roundCompletedFiredRef = useRef(false);
  const abandonedFiredRef = useRef(false);
  const inAppWebView = useMemo(() => isInAppWebView(), []);

  const currentOrigin = ORIGIN_BY_ID[originId] || ORIGIN_BY_ID.other;
  const currentOriginLabel = t(lang, `region_${currentOrigin.id}`);
  const currentGlyph = roundGlyphs[currentIdx] || null;
  const cleanNickname = nickname.trim();

  const maxStrokeCount = useMemo(() => {
    const items = phase === 'replay' ? initialReplay?.items || [] : completedItems;
    return Math.max(1, ...items.map((it) => (it.strokes ? it.strokes.length : 1)));
  }, [phase, initialReplay, completedItems]);

  useEffect(() => {
    if ((phase !== 'results' && phase !== 'replay') || !replaying) return undefined;
    if (playTick >= maxStrokeCount) {
      const doneTimer = setTimeout(() => setReplaying(false), 460);
      return () => clearTimeout(doneTimer);
    }
    const timer = setTimeout(() => {
      setPlayTick((prev) => Math.min(maxStrokeCount, prev + 1));
    }, 460);
    return () => clearTimeout(timer);
  }, [phase, replaying, playTick, maxStrokeCount, replayNonce]);

  const handleReplayStrokes = () => {
    setPlayTick(1);
    setReplaying(true);
    setReplayNonce((n) => n + 1);
  };

  const submitItemsWithRetry = useCallback(async (itemsToSave, region) => {
    if (!onSubmitDrawing || itemsToSave.length === 0) return;
    setSaveState('saving');
    const delays = [400, 1000, 2000];
    const failed = [];
    for (const it of itemsToSave) {
      let ok = false;
      for (let i = 0; i <= delays.length; i++) {
        const res = await onSubmitDrawing({ glyphId: it.glyphId, strokes: it.rawStrokes, region, sessionId: sessionIdRef.current }).catch(() => ({ ok: false, retryable: true }));
        if (res?.ok) { setSavedCount((c) => c + 1); ok = true; break; }
        if (!res?.retryable || i === delays.length) break;
        await new Promise((r) => setTimeout(r, delays[i]));
      }
      if (!ok) failed.push(it);
    }
    setFailedItems(failed);
    setSaveState('done');
  }, [onSubmitDrawing]);

  const flushDrafts = useCallback((itemsList, mode = 'fetch') => {
    if (flushedRef.current) return;
    const ready = (itemsList || []).filter((it) => it?.rawStrokes?.length > 0);
    if (ready.length === 0) return;
    flushedRef.current = true;
    const chosenOrigin = ORIGIN_BY_ID[originRef.current] || ORIGIN_BY_ID.other;
    try {
      const prevSeen = JSON.parse(window.localStorage.getItem('sinosphere_seen_glyphs') || '[]');
      const newIds = ready.map((it) => it.glyphId);
      window.localStorage.setItem('sinosphere_seen_glyphs', JSON.stringify([...prevSeen.filter((id) => !newIds.includes(id)), ...newIds].slice(-250)));
    } catch {}
    if (mode === 'beacon' && typeof navigator !== 'undefined' && navigator.sendBeacon) {
      const anonId = getAnonIdSync();
      const displayName = String(nicknameRef.current || '').trim() || undefined;
      for (const it of ready) {
        const body = JSON.stringify({ glyphId: it.glyphId, strokes: it.rawStrokes, region: chosenOrigin.backendRegion, sessionId: sessionIdRef.current, anonId, displayName });
        navigator.sendBeacon('/api/drawings', new Blob([body], { type: 'application/json' }));
      }
      return;
    }
    submitItemsWithRetry(ready, chosenOrigin.backendRegion);
  }, [submitItemsWithRetry]);

  const trackAbandonIfMidRound = useCallback(() => {
    if (abandonedFiredRef.current || phaseRef.current !== 'draw') return;
    const doneCount = latestDraftsRef.current.filter((it) => it?.rawStrokes?.length > 0).length;
    if (doneCount > 0 && doneCount < 10) {
      abandonedFiredRef.current = true;
      trackEvent('round_abandoned', { dim: String(doneCount), val: doneCount, lang: langRef.current });
    }
  }, []);

  useEffect(() => {
    const onPageHide = () => {
      if (phaseRef.current === 'draw') {
        trackAbandonIfMidRound();
        flushDrafts(latestDraftsRef.current, 'beacon');
      }
    };
    window.addEventListener('pagehide', onPageHide);
    return () => window.removeEventListener('pagehide', onPageHide);
  }, [flushDrafts, trackAbandonIfMidRound]);

  const handleCloseModal = useCallback(() => {
    if (phase === 'draw') {
      trackAbandonIfMidRound();
      flushDrafts(latestDraftsRef.current, 'fetch');
    }
    onClose();
  }, [phase, flushDrafts, onClose, trackAbandonIfMidRound]);

  const startRoundWithOrigin = (chosenId) => {
    const chosen = ORIGIN_BY_ID[chosenId] || ORIGIN_BY_ID.other;
    setOriginId(chosen.id);
    if (onSelectOrigin) onSelectOrigin(chosen);
    sessionIdRef.current = `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    flushedRef.current = false;
    roundStartRef.current = Date.now();
    roundCompletedFiredRef.current = false;
    abandonedFiredRef.current = false;
    let seenIds = [];
    try {
      seenIds = JSON.parse(window.localStorage.getItem('sinosphere_seen_glyphs') || '[]');
    } catch {
      seenIds = [];
    }
    const nextRound = pickCrossRegionRound(chosen.id, { atlas, seenIds });
    const emptyDrafts = new Array(nextRound.length).fill(null);
    latestDraftsRef.current = emptyDrafts;
    setRoundGlyphs(nextRound);
    setDraftItems(emptyDrafts);
    setCurrentIdx(0);
    setStrokes([]);
    activeStrokeRef.current = null;
    setActiveStroke(null);
    setCompletedItems([]);
    setSavedCount(0);
    setSaveState('idle');
    setFailedItems([]);
    setPhase('draw');
  };

  const toBoxPoint = (e) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(1000, ((e.clientX - rect.left) / rect.width) * 1000));
    const y = Math.max(0, Math.min(1000, ((e.clientY - rect.top) / rect.height) * 1000));
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
  };

  const handlePointerDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    if (typeof window !== 'undefined') window.getSelection?.()?.removeAllRanges?.();
    e.currentTarget.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    const initial = [toBoxPoint(e)];
    activeStrokeRef.current = initial;
    setActiveStroke(initial);
  };

  const handlePointerMove = (e) => {
    if (!drawingRef.current) return;
    e.preventDefault();
    const pt = toBoxPoint(e);
    const prev = activeStrokeRef.current;
    if (!prev || prev.length === 0) {
      activeStrokeRef.current = [pt];
      setActiveStroke([pt]);
      return;
    }
    const last = prev[prev.length - 1];
    if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) < 6) return;
    const next = [...prev, pt];
    activeStrokeRef.current = next;
    setActiveStroke(next);
  };

  const handlePointerUp = (e) => {
    if (!drawingRef.current) return;
    e.preventDefault();
    drawingRef.current = false;
    const finished = activeStrokeRef.current;
    activeStrokeRef.current = null;
    setActiveStroke(null);
    if (finished && finished.length > 0) {
      setStrokes((list) => [...list, finished]);
    }
  };

  const buildDraftItem = (glyph, raw) => ({
    glyphId: glyph.id,
    meta: glyph,
    strokes: fitBox(raw),
    rawStrokes: raw,
    isCrossRegion: Boolean(glyph.isCrossRegion),
  });

  const handleBackCharacter = () => {
    if (currentIdx <= 0) return;
    const nextDrafts = [...draftItems];
    if (currentGlyph && strokes.length > 0) {
      nextDrafts[currentIdx] = buildDraftItem(currentGlyph, strokes);
    } else {
      nextDrafts[currentIdx] = null;
    }
    latestDraftsRef.current = nextDrafts;
    setDraftItems(nextDrafts);

    const prevIdx = currentIdx - 1;
    setCurrentIdx(prevIdx);
    activeStrokeRef.current = null;
    setActiveStroke(null);
    setStrokes(nextDrafts[prevIdx]?.rawStrokes || []);
  };

  const handleAdvanceCharacter = () => {
    if (!currentGlyph || strokes.length === 0) return;

    const nextDrafts = [...draftItems];
    nextDrafts[currentIdx] = buildDraftItem(currentGlyph, strokes);
    latestDraftsRef.current = nextDrafts;
    setDraftItems(nextDrafts);
    activeStrokeRef.current = null;
    setActiveStroke(null);

    if (currentIdx + 1 >= roundGlyphs.length) {
      const finalized = nextDrafts.filter(Boolean);
      setCompletedItems(finalized);
      setStrokes([]);
      setPlayTick(1);
      setReplaying(true);
      setReplayNonce((n) => n + 1);
      setPhase('results');
      if (!roundCompletedFiredRef.current) {
        roundCompletedFiredRef.current = true;
        const elapsedSec = roundStartRef.current ? Math.round((Date.now() - roundStartRef.current) / 1000) : 0;
        trackEvent('round_completed', { dim: originRef.current, val: elapsedSec, lang });
      }
      flushDrafts(finalized, 'fetch');
    } else {
      const nextIdx = currentIdx + 1;
      setCurrentIdx(nextIdx);
      setStrokes(nextDrafts[nextIdx]?.rawStrokes || []);
    }
  };

  const displayItems = phase === 'replay' ? initialReplay?.items || [] : completedItems;

  const syncOptionalNickname = () => {
    if (cleanNickname && onSaveContributorName) {
      onSaveContributorName(cleanNickname);
    }
    return cleanNickname;
  };

  const handleShareImage = async () => {
    if (sharingImage || displayItems.length === 0) return;
    const validName = syncOptionalNickname();
    setSharingImage(true);
    try {
      const blob = await renderSessionCardBlob({
        originId,
        nickname: validName,
        items: displayItems,
        lang,
      });
      if (!blob) return;
      const file = new File([blob], 'sinosphere-sans-10-hands.png', { type: 'image/png' });
      const shareUrl = buildReplayUrl({ originId, nickname: validName, items: displayItems });
      fetch('/api/metrics/event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"event":"replay_share"}' }).catch(() => {});

      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: `${validName ? t(lang, 'whoseTenHands', { name: validName }) : t(lang, 'myTenHands')} · ${t(lang, 'brand')}`,
          url: shareUrl,
          files: [file],
        });
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'sinosphere-sans-10-hands.png';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      }
    } catch {
      // User dismissed native share sheet
    } finally {
      setSharingImage(false);
    }
  };

  const allPreviewStrokes = activeStroke ? [...strokes, activeStroke] : strokes;

  const replayHeading = initialReplay?.nickname
    ? `${t(lang, 'whoseTenHands', { name: initialReplay.nickname })} · ${currentOrigin.flag} ${currentOriginLabel}`
    : `${currentOrigin.flag} ${currentOriginLabel} · ${t(lang, 'tenHandsReplay')}`;

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        handleCloseModal();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={t(lang, 'startDrawing')}
    >
      <div
        className={`modal-sheet ${phase === 'origin' || phase === 'draw' ? 'modal-sheet-compact' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* PHASE 1: "WHERE ARE YOU FROM?" (PURE 1-TAP START, POPULATION ORDER) */}
        {phase === 'origin' && (
          <>
            <div className="modal-header">
              <strong style={{ fontSize: '16px' }}>{t(lang, 'whereAreYouFrom')}</strong>
              <button
                type="button"
                className="menu-trigger"
                onClick={onClose}
                aria-label={t(lang, 'close')}
              >
                <X size={20} />
              </button>
            </div>

            <div className="modal-body" style={{ padding: '18px 20px 22px' }}>
              <div className="origin-picker-grid">
                {ORIGIN_CHOICES.map((opt) => {
                  const locLabel = t(lang, `region_${opt.id}`);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      className={`origin-choice-btn ${selectedOriginId === opt.id ? 'selected' : ''}`}
                      onClick={() => startRoundWithOrigin(opt.id)}
                    >
                      <span className="origin-choice-flag">{opt.flag}</span>
                      <span className="origin-choice-label">{locLabel}</span>
                      {opt.native !== locLabel && (
                        <span className="origin-choice-native">{opt.native}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}

        {/* PHASE 2: 10 CHARACTERS (7 OWN REGION + 3 OTHER REGIONS) */}
        {phase === 'draw' && currentGlyph && (
          <>
            <div className="session-progress-bar" aria-hidden="true">
              <div
                className="session-progress-fill"
                style={{ width: `${((currentIdx + 1) / roundGlyphs.length) * 100}%` }}
              />
            </div>

            <div className="modal-header" style={{ padding: '12px 16px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span className="session-step-badge">
                  {currentIdx + 1} / {roundGlyphs.length}
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '13px', letterSpacing: '0.5px' }}>{currentGlyph.flags}</span>
                <span
                  style={{
                    fontFamily: 'var(--font-cjk)',
                    fontSize: '26px',
                    fontWeight: 600,
                    lineHeight: 1,
                  }}
                >
                  {currentGlyph.char}
                </span>
              </div>

              <button
                type="button"
                className="menu-trigger"
                onClick={handleCloseModal}
                aria-label={t(lang, 'close')}
              >
                <X size={20} />
              </button>
            </div>

            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '16px', padding: '18px 16px 22px' }}>
              <div
                ref={canvasRef}
                className="canvas-frame"
                id="session-draw-canvas"
                style={{ maxWidth: '360px' }}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                onContextMenu={(e) => e.preventDefault()}
              >
                <GlyphSvg
                  strokes={allPreviewStrokes}
                  strokeWidth={STROKE_WIDTH.STANDARD}
                  colorByOrder
                  showGrid="tian"
                  ghostChar={currentGlyph.char}
                  className="canvas-ink-svg"
                />
              </div>

              <div style={{ display: 'flex', gap: '8px', width: 'min(360px, 100%)' }}>
                <button
                  type="button"
                  className="btn-ghost"
                  id="session-undo-btn"
                  style={{ flex: 1, padding: '8px 12px' }}
                  disabled={strokes.length === 0}
                  onClick={() => {
                    setStrokes((s) => {
                      const next = s.slice(0, -1);
                      if (latestDraftsRef.current[currentIdx]) {
                        const nextDrafts = [...latestDraftsRef.current];
                        nextDrafts[currentIdx] = next.length > 0 && currentGlyph ? buildDraftItem(currentGlyph, next) : null;
                        latestDraftsRef.current = nextDrafts;
                        setDraftItems(nextDrafts);
                      }
                      return next;
                    });
                  }}
                >
                  <Undo2 size={14} />
                  <span>{t(lang, 'undo')}</span>
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  id="session-clear-btn"
                  style={{ flex: 1, padding: '8px 12px' }}
                  disabled={strokes.length === 0}
                  onClick={() => {
                    activeStrokeRef.current = null;
                    setActiveStroke(null);
                    setStrokes([]);
                    if (latestDraftsRef.current[currentIdx]) {
                      const nextDrafts = [...latestDraftsRef.current];
                      nextDrafts[currentIdx] = null;
                      latestDraftsRef.current = nextDrafts;
                      setDraftItems(nextDrafts);
                    }
                  }}
                >
                  <Trash2 size={14} />
                  <span>{t(lang, 'clear')}</span>
                </button>
              </div>

              <div style={{ display: 'flex', gap: '8px', width: 'min(360px, 100%)' }}>
                {currentIdx > 0 && (
                  <button
                    type="button"
                    className="btn-ghost"
                    id="session-back-btn"
                    style={{ padding: '12px 16px', borderRadius: '999px', fontSize: '15px' }}
                    onClick={handleBackCharacter}
                  >
                    <ArrowLeft size={16} />
                    <span>{t(lang, 'back')}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn-start-drawing"
                  id="session-next-btn"
                  style={{ flex: 1, width: 'auto', padding: '13px 22px', fontSize: '16px' }}
                  disabled={strokes.length === 0}
                  onClick={handleAdvanceCharacter}
                >
                  <span>
                    {currentIdx + 1 >= roundGlyphs.length ? t(lang, 'seeMyResults') : t(lang, 'next')}
                  </span>
                  <ArrowRight size={17} />
                </button>
              </div>
            </div>
          </>
        )}

        {/* PHASE 3: SHAREABLE 10-HANDS STROKE-ORDER REPLAY CARD */}
        {(phase === 'results' || phase === 'replay') && (
          <>
            <div className="modal-header">
              <strong style={{ fontSize: '15px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 }}>
                {phase === 'replay'
                  ? replayHeading
                  : cleanNickname
                  ? `${t(lang, 'whoseTenHands', { name: cleanNickname })} · ${currentOrigin.flag} ${currentOriginLabel}`
                  : `${t(lang, 'myTenHands')} · ${currentOrigin.flag} ${currentOriginLabel}`}
              </strong>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                <button
                  type="button"
                  id="replay-strokes-btn"
                  className="btn-ghost"
                  style={{ padding: '5px 10px', fontSize: '12.5px' }}
                  onClick={handleReplayStrokes}
                >
                  <Play size={13} />
                  <span>{t(lang, 'replayRun')}</span>
                </button>
                <button
                  type="button"
                  className="menu-trigger"
                  onClick={onClose}
                  aria-label={t(lang, 'close')}
                >
                  <X size={20} />
                </button>
              </div>
            </div>

            <div className="modal-body results-modal-body">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                <span style={{ fontSize: '12.5px', color: 'var(--ink-soft)' }}>
                  {t(lang, 'replaySubtitle')}
                </span>
                {phase === 'results' && saveState === 'saving' && (
                  <span style={{ fontSize: '12px', color: 'var(--ink-muted)', fontWeight: 500 }}>
                    {t(lang, 'savingProgress', { saved: savedCount, total: completedItems.length })}
                  </span>
                )}
                {phase === 'results' && saveState === 'done' && failedItems.length === 0 && savedCount > 0 && (
                  <span style={{ fontSize: '12px', color: '#1f4f2b', fontWeight: 500 }}>
                    {cleanNickname
                      ? t(lang, 'addedCountAs', { saved: savedCount, total: completedItems.length, name: cleanNickname })
                      : t(lang, 'addedCount', { saved: savedCount, total: completedItems.length })}
                  </span>
                )}
                {phase === 'results' && saveState === 'done' && failedItems.length > 0 && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: 'var(--seal)', fontWeight: 500 }}>
                    <span>{t(lang, 'savedPartial', { saved: savedCount, total: completedItems.length })}</span>
                    <button type="button" className="btn-ghost" style={{ padding: '2px 8px', fontSize: '11.5px', borderRadius: '999px' }} onClick={() => {
                      const toRetry = [...failedItems];
                      setFailedItems([]);
                      submitItemsWithRetry(toRetry, (ORIGIN_BY_ID[originRef.current] || ORIGIN_BY_ID.other).backendRegion);
                    }}>{t(lang, 'retry')}</button>
                  </span>
                )}
              </div>

              <div className="results-ten-grid">
                {displayItems.map((item, idx) => {
                  const meta = item.meta;
                  const sCount = item.strokes.length;
                  const visibleCount = replaying ? Math.min(sCount, playTick) : sCount;
                  const activeStep = replaying && playTick <= sCount ? playTick - 1 : -1;
                  return (
                    <div key={`${item.glyphId}-${idx}-${replayNonce}`} className={`results-card-cell ${item.isCrossRegion ? 'is-cross' : ''}`}>
                      <div className="cell-flags-top"><span className="cell-flags">{meta?.flags || ''}</span></div>
                      <div className="results-glyph-box">
                        <GlyphSvg strokes={item.strokes} strokeWidth={STROKE_WIDTH.COMPACT} colorByOrder visibleCount={visibleCount} activeStep={activeStep} />
                      </div>
                      <div className="results-card-footer">
                        <span className="results-ref-char">{meta?.char || ''}</span>
                        <span className="results-ref-strokes">{sCount}</span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {phase === 'results' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <div className="share-nickname-box">
                    <label htmlFor="share-nickname-input" style={{ fontSize: '12.5px', fontWeight: 600, color: 'var(--ink)' }}>
                      {t(lang, 'nicknameLabel')}
                    </label>
                    <input
                      id="share-nickname-input"
                      type="text"
                      maxLength={32}
                      className="search-input"
                      style={{ width: '100%', padding: '9px 12px', background: 'var(--surface)' }}
                      placeholder={t(lang, 'nicknamePlaceholder')}
                      value={nickname}
                      onChange={(e) => setNickname(e.target.value)}
                    />
                  </div>

                  <div className="post-round-actions">
                    <button
                      type="button"
                      className="btn-primary post-round-action-btn"
                      id="share-image-card-btn"
                      disabled={sharingImage}
                      onClick={handleShareImage}
                    >
                      <Share2 size={15} />
                      <span>{sharingImage ? t(lang, 'creatingCard') : t(lang, 'shareImageCard')}</span>
                    </button>

                    <button
                      type="button"
                      className="btn-ghost post-round-action-btn"
                      id="start-another-ten-btn"
                      onClick={() => startRoundWithOrigin(originId)}
                    >
                      <RotateCcw size={15} />
                      <span>{t(lang, 'startAnotherTen')}</span>
                    </button>
                  </div>

                  {onDownloadFont && (
                    <button
                      type="button"
                      id="post-round-download-font-btn"
                      className="post-round-font-link"
                      disabled={downloadingFont}
                      onClick={onDownloadFont}
                    >
                      <Download size={13} aria-hidden="true" />
                      <span>{downloadingFont ? t(lang, 'buildingFont') : t(lang, 'downloadFont')}</span>
                    </button>
                  )}

                  {(() => {
                    const stripeUrl = getStripeDonationUrl();
                    if (!stripeUrl) return null;
                    return (
                      <div className="post-round-donation" id="post-round-donation-bar">
                        <div className="post-round-donation-row">
                          <span className="post-round-donation-note">{t(lang, 'postRoundDonationNote')}</span>
                          <a
                            id="post-round-donation-btn"
                            className="post-round-donation-btn"
                            href={stripeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => trackEvent('donate_click', { dim: 'post_round', lang })}
                          >
                            <Coffee size={15} /><span>{t(lang, 'postRoundDonationCta')}</span><ArrowUpRight size={14} />
                          </a>
                        </div>
                        {inAppWebView && (
                          <p className="webview-checkout-hint post-round-webview-hint" id="post-round-webview-hint">
                            {t(lang, 'webviewCheckoutHint')}
                          </p>
                        )}
                      </div>
                    );
                  })()}
                </div>
              ) : (
                <div style={{ display: 'flex', justifyContent: 'center', paddingTop: '4px' }}>
                  <button
                    type="button"
                    className="btn-start-drawing"
                    onClick={() => setPhase('origin')}
                  >
                    <span>{t(lang, 'drawYourOwnTen')}</span>
                    <ArrowRight size={17} />
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
