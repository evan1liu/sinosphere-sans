import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, Check, Share2, PenTool, RotateCcw } from 'lucide-react';
import { buildDailyShareText, scoreDailyAttempt } from '../../shared/dailyShowdown.js';
import { getRegionalEntry } from '../../shared/regionalShowdown.js';
import { t } from '../../shared/i18n.js';
import { ORIGIN_BY_ID } from '../utils/shareSession.js';
import { recordDailyCompletion } from '../utils/dailyStreak.js';
import { GlyphDrawPad, compactStrokes, resolveRegion, saveRegion } from './QuickDrawGlyphModal.jsx';
import GlyphSvg from './GlyphSvg.jsx';
import RegionalShowdownBar from './RegionalShowdownBar.jsx';
import '../quickDraw.css';
import '../dailyShowdown.css';

async function copyText(text) {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  if (typeof document === 'undefined') return false;
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
  document.body.appendChild(ta); ta.select();
  const ok = document.execCommand?.('copy'); ta.remove();
  return Boolean(ok);
}

export default function DailyShowdownModal({
  lang = 'en', challenge, dailyState, atlasEntry = null, initialRegion = null,
  onSelectRegion, onSubmitDrawing, onCompleted, onStartTenMore, onClose,
}) {
  const alreadyDone = Boolean(dailyState?.todayDate === challenge?.dateKey && dailyState?.todayResult);
  const [phase, setPhase] = useState(alreadyDone ? 'reveal' : 'draw');
  const [region, setRegion] = useState(() => resolveRegion(initialRegion, lang));
  const [userStrokes, setUserStrokes] = useState(() => (alreadyDone && Array.isArray(dailyState?.todayResult?.userStrokes) ? dailyState.todayResult.userStrokes : []));
  const [scoreResult, setScoreResult] = useState(() => (alreadyDone ? dailyState?.todayResult?.scoreResult || null : null));
  const [glyphDetail, setGlyphDetail] = useState(null);
  const [inspectRegion, setInspectRegion] = useState(null);
  const [replayNonce, setReplayNonce] = useState(0);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const prefetchRef = useRef(null);
  const stRef = useRef({ inside: false, mounted: true });

  useEffect(() => { stRef.current.mounted = true; return () => { stRef.current.mounted = false; }; }, []);
  useEffect(() => {
    if (!challenge?.glyphId) return undefined;
    let cancelled = false;
    const req = fetch(`/api/glyphs/${encodeURIComponent(challenge.glyphId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.ok && data.glyph) {
          setGlyphDetail((prev) => ({ ...(prev || {}), ...data.glyph, regionalShowdown: data.glyph.regionalShowdown || prev?.regionalShowdown || null }));
          return data.glyph;
        }
        return null;
      })
      .catch(() => null);
    prefetchRef.current = req;
    return () => { cancelled = true; };
  }, [challenge?.glyphId]);

  useEffect(() => {
    if (phase !== 'reveal' || !glyphDetail?.regionalShowdown || userStrokes.length === 0) return;
    const fresh = scoreDailyAttempt(userStrokes, glyphDetail.regionalShowdown);
    if (scoreResult && scoreResult.totalScored >= fresh.totalScored && scoreResult.matchCount === fresh.matchCount) return;
    setScoreResult(fresh);
    const updated = recordDailyCompletion({ dayNumber: challenge.dayNumber, dateKey: challenge.dateKey, char: challenge.char, glyphId: challenge.glyphId, region, scoreResult: fresh, userStrokes });
    onCompleted?.(updated);
  }, [phase, glyphDetail?.regionalShowdown, userStrokes, scoreResult, challenge, region, onCompleted]);

  useEffect(() => {
    if (!challenge) return undefined;
    const onKey = (e) => { if (e.key === 'Escape' && !submitting) { e.preventDefault(); onClose?.(); } };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, [challenge, submitting, onClose]);

  const regionalShowdown = glyphDetail?.regionalShowdown || null;
  const activeRegionEntry = useMemo(() => getRegionalEntry(regionalShowdown, inspectRegion), [regionalShowdown, inspectRegion]);
  if (!challenge) return null;

  const effectiveScore = scoreResult || scoreDailyAttempt(userStrokes, regionalShowdown);
  const crowdStrokes = activeRegionEntry?.meanStrokes?.length ? activeRegionEntry.meanStrokes : glyphDetail?.meanStrokes || atlasEntry?.s || [];
  const crowdOrder = activeRegionEntry?.consensusOrder?.length === crowdStrokes.length ? activeRegionEntry.consensusOrder
    : glyphDetail?.consensusOrder?.length === crowdStrokes.length ? glyphDetail.consensusOrder : atlasEntry?.o || null;
  const crowdCount = activeRegionEntry?.drawingCount || glyphDetail?.drawingCount || atlasEntry?.n || 0;
  const matchedFlags = effectiveScore.matchedRegions.map((r) => r.flag).join('');
  const headline = effectiveScore.matchCount > 0 ? `${matchedFlags} ${t(lang, 'dailyMatch')}`
    : effectiveScore.totalScored > 0 ? `${challenge.char} · #${challenge.dayNumber}` : t(lang, 'dailyEarlyHand');
  const reading = challenge.glyphMeta?.reading ? String(challenge.glyphMeta.reading).split('/')[0].trim() : '';
  const streak = dailyState?.streak || 0;

  const handleSubmit = async (strokes) => {
    setError(''); setSubmitting(true); saveRegion(region);
    try {
      const res = onSubmitDrawing ? await onSubmitDrawing({ glyphId: challenge.glyphId, strokes, region, sessionId: `daily_${challenge.dateKey}` }) : { ok: true };
      if (!stRef.current.mounted) return;
      if (res && res.ok === false) { setError(res.error || res.reason || 'Drawing could not be saved.'); setSubmitting(false); return; }
      const prefetched = glyphDetail || (await Promise.race([prefetchRef.current || Promise.resolve(null), new Promise((r) => setTimeout(() => r(null), 120))]));
      const showdown = prefetched?.regionalShowdown || res?.glyph?.regionalShowdown || null;
      if (res?.glyph) setGlyphDetail((prev) => ({ ...(prev || {}), ...res.glyph, regionalShowdown: res.glyph.regionalShowdown || showdown || prev?.regionalShowdown || null }));
      const compactUser = compactStrokes(strokes);
      const scored = scoreDailyAttempt(strokes, showdown);
      const saved = recordDailyCompletion({ dayNumber: challenge.dayNumber, dateKey: challenge.dateKey, char: challenge.char, glyphId: challenge.glyphId, region, scoreResult: scored, userStrokes: compactUser });
      setUserStrokes(compactUser); setScoreResult(scored); setSubmitting(false); setPhase('reveal'); setReplayNonce((n) => n + 1);
      onCompleted?.(saved);
    } catch (err) { if (stRef.current.mounted) { setError(err?.message || 'Drawing could not be saved.'); setSubmitting(false); } }
  };

  const handleShare = async () => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://sinosphere-sans.com';
    const text = buildDailyShareText({ dayNumber: challenge.dayNumber, char: challenge.char, scoreResult: effectiveScore, streak, origin });
    fetch('/api/metrics/event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"event":"daily_share"}' }).catch(() => {});
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try { await navigator.share({ text }); return; } catch (err) { if (err?.name === 'AbortError') return; }
    }
    try { if (await copyText(text)) { setCopied(true); setTimeout(() => setCopied(false), 2200); } } catch { /* ignore */ }
  };

  return (
    <div className="modal-backdrop quick-draw-backdrop" id="daily-showdown-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) stRef.current.inside = false; }} onMouseDown={(e) => { if (e.target === e.currentTarget) e.preventDefault(); }} onClick={(e) => { e.preventDefault(); e.stopPropagation(); if (stRef.current.inside) { stRef.current.inside = false; return; } if (e.target === e.currentTarget && !submitting) onClose?.(); }} role="dialog" aria-modal="true" aria-label={`${t(lang, 'dailyTitle')} #${challenge.dayNumber}: ${challenge.char}`}>
      <div className="modal-sheet modal-sheet-compact daily-modal" id="daily-showdown-modal" onPointerDown={() => { stRef.current.inside = true; }} onClick={(e) => { stRef.current.inside = false; e.stopPropagation(); }}>
        <div className="modal-header">
          <div className="quick-draw-target">
            <span className="daily-day-tag">#{challenge.dayNumber}</span>
            <span className="quick-draw-char">{challenge.char}</span>
            {challenge.glyphMeta?.flags && <span className="quick-draw-flags">{challenge.glyphMeta.flags}</span>}
            {reading && <span className="quick-draw-reading">{reading}</span>}
            {streak >= 2 && <span className="daily-streak-pill">🔥{streak}</span>}
          </div>
          <button type="button" className="menu-trigger" disabled={submitting} onClick={() => onClose?.()} aria-label={t(lang, 'close')}><X size={20} /></button>
        </div>

        {phase === 'draw' ? (
          <GlyphDrawPad lang={lang} glyphId={challenge.glyphId} char={challenge.char} region={region} onChangeRegion={(id) => { setRegion(id); saveRegion(id); onSelectRegion?.(id); }} ctaLabel={t(lang, 'dailyReveal')} submitId="daily-submit-btn" submitting={submitting} error={error} onClearError={() => setError('')} onSubmit={handleSubmit} />
        ) : (
          <div className="modal-body daily-reveal-body" id="daily-reveal-view">
            <div className="daily-headline-row">
              <span className="daily-headline">{headline}</span>
              <button type="button" className="icon-btn" aria-label={t(lang, 'play')} onClick={() => setReplayNonce((n) => n + 1)}><RotateCcw size={14} /></button>
            </div>
            <div className="daily-compare-grid">
              <div className="daily-compare-card">
                <div className="daily-compare-label"><span>{t(lang, 'dailyYourHand')}</span>{userStrokes.length > 0 && <span className="daily-compare-count">{t(lang, 'strokesUnit', { n: userStrokes.length })}</span>}</div>
                <div className="daily-glyph-frame">
                  {userStrokes.length > 0 ? <GlyphSvg key={`u-${replayNonce}`} strokes={userStrokes} strokeWidth={36} colorByOrder showNumbers showGrid="tian" animateWave /> : <GlyphSvg strokes={[]} showGrid="tian" ghostChar={challenge.char} />}
                </div>
              </div>
              <div className="daily-compare-card">
                <div className="daily-compare-label"><span>{activeRegionEntry ? `${ORIGIN_BY_ID[activeRegionEntry.region]?.flag || ''} ${t(lang, `region_${activeRegionEntry.region}`)}` : t(lang, 'dailyCrowdHand')}</span>{crowdCount > 0 && <span className="daily-compare-count">{crowdCount.toLocaleString()}</span>}</div>
                <div className="daily-glyph-frame">
                  {crowdStrokes.length > 0 ? <GlyphSvg key={`c-${inspectRegion || 'all'}-${replayNonce}`} strokes={crowdStrokes} order={crowdOrder} strokeWidth={36} colorByOrder showNumbers showGrid="tian" animateWave /> : <GlyphSvg strokes={[]} showGrid="tian" ghostChar={challenge.char} />}
                </div>
              </div>
            </div>
            <RegionalShowdownBar lang={lang} regionalShowdown={regionalShowdown} selectedRegion={inspectRegion} onSelectRegion={(r) => { setInspectRegion(r); setReplayNonce((n) => n + 1); }} />
            <div className="daily-match-section">
              <div className="daily-match-grid">
                {effectiveScore.regions.map((item) => {
                  const canInspect = item.status !== 'pending' && Boolean(getRegionalEntry(regionalShowdown, item.region));
                  return (
                    <button key={item.region} type="button" disabled={!canInspect} className={`daily-match-pill is-${item.status} ${inspectRegion === item.region ? 'is-selected' : ''}`} title={t(lang, `region_${item.region}`)} onClick={() => { setInspectRegion((p) => (p === item.region ? null : item.region)); setReplayNonce((n) => n + 1); }}>
                      <span className="daily-match-top"><span>{item.flag}</span><span>{item.emoji}</span></span>
                      <span className="daily-match-sub">{item.status === 'pending' ? '—' : `${item.share || 0}%`}</span>
                    </button>
                  );
                })}
              </div>
              <div className="daily-legend">{t(lang, 'dailyLegend')}</div>
            </div>
            <div className="daily-actions-col">
              <button type="button" id="daily-share-btn" className="cta-pill daily-share-btn" onClick={handleShare}>{copied ? <Check size={16} /> : <Share2 size={15} />}<span>{copied ? t(lang, 'dailyCopied') : t(lang, 'dailyShareResult')}</span></button>
              <button type="button" id="daily-draw-ten-btn" className="btn-ghost daily-ten-btn" onClick={() => onStartTenMore?.(region)}><PenTool size={15} /><span>{t(lang, 'dailyDrawTenMore')}</span></button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
