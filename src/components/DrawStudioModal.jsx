import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { X, Play, Pause, RotateCcw } from 'lucide-react';
import { REGION_OPTIONS } from '../../shared/catalog.js';
import { parseOrderKey } from '../../shared/averaging.js';
import { getRegionalEntry } from '../../shared/regionalShowdown.js';
import { t } from '../../shared/i18n.js';
import { STROKE_WIDTH } from '../../shared/strokePath.js';
import GlyphSvg from './GlyphSvg.jsx';
import RegionalShowdownBar from './RegionalShowdownBar.jsx';

const ORDER_PALETTE = ['#b8372c', '#1f5a7a', '#3b6e4c', '#8c5a2b', '#6d4c7d'];
const REGION_FLAGS = {
  ...Object.fromEntries(REGION_OPTIONS.map((r) => [r.id, r.flags])),
  tw_hk: '🇹🇼🇭🇰',
};

let cachedReadingsMod = null;

function formatOrderReadable(orderKey) {
  return parseOrderKey(orderKey)
    .map((n) => n + 1)
    .join(' → ');
}

export default function DrawStudioModal({
  lang = 'en',
  glyphMeta,
  atlasEntry,
  selectedRegion: controlledRegion,
  onSelectRegion,
  onClose,
}) {
  const [fullGlyph, setFullGlyph] = useState(null);
  const [loadingFull, setLoadingFull] = useState(false);
  const [internalRegion, setInternalRegion] = useState(null);
  const selectedRegion = onSelectRegion ? (controlledRegion ?? null) : internalRegion;
  const setSelectedRegion = useCallback(
    (next) => {
      const clean = next && next !== 'all' ? next : null;
      if (onSelectRegion) onSelectRegion(clean);
      else setInternalRegion(clean);
    },
    [onSelectRegion]
  );
  const [selectedOrderKey, setSelectedOrderKey] = useState(null);
  const [playing, setPlaying] = useState(true);
  const [playStep, setPlayStep] = useState(1);
  const [regionalReadings, setRegionalReadings] = useState(() =>
    cachedReadingsMod ? cachedReadingsMod.getRegionalReadings(glyphMeta) : []
  );

  useEffect(() => {
    if (!glyphMeta) {
      setRegionalReadings([]);
      return undefined;
    }
    if (cachedReadingsMod) {
      setRegionalReadings(cachedReadingsMod.getRegionalReadings(glyphMeta));
      return undefined;
    }
    let cancelled = false;
    import('../../shared/regionalReadings.js')
      .then((mod) => {
        cachedReadingsMod = mod;
        if (!cancelled) setRegionalReadings(mod.getRegionalReadings(glyphMeta));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [glyphMeta]);

  const fetchFullGlyph = useCallback(async (id) => {
    setLoadingFull(true);
    try {
      const res = await fetch(`/api/glyphs/${encodeURIComponent(id)}`);
      const data = await res.json();
      if (data.ok) setFullGlyph(data.glyph);
    } catch (err) {
      console.error('Failed to fetch glyph detail:', err);
    } finally {
      setLoadingFull(false);
    }
  }, []);

  useEffect(() => {
    setFullGlyph(null);
    if (!onSelectRegion) setInternalRegion(null);
    setSelectedOrderKey(null);
    setPlayStep(1);
    setPlaying(true);
    if (glyphMeta?.id) {
      fetchFullGlyph(glyphMeta.id);
    }
  }, [glyphMeta?.id, fetchFullGlyph, onSelectRegion]);

  useEffect(() => {
    setSelectedOrderKey(null);
    setPlayStep(1);
    setPlaying(true);
  }, [selectedRegion]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const activeRegionEntry = useMemo(
    () => getRegionalEntry(fullGlyph?.regionalShowdown, selectedRegion),
    [fullGlyph, selectedRegion]
  );

  const crowdStrokes = activeRegionEntry?.meanStrokes?.length
    ? activeRegionEntry.meanStrokes
    : fullGlyph?.meanStrokes || atlasEntry?.s || [];
  const strokeCount = crowdStrokes.length;

  const sortedVariants = useMemo(() => {
    if (activeRegionEntry?.topOrders?.length) {
      return activeRegionEntry.topOrders.map((o, idx) => ({
        key: o.orderKey,
        count: o.count,
        share: o.share,
        regions: { [activeRegionEntry.region]: o.count },
        color: ORDER_PALETTE[idx % ORDER_PALETTE.length],
      }));
    }
    const vars = fullGlyph?.orderVariants || {};
    const entries = Object.entries(vars)
      .filter(([key]) => !strokeCount || parseOrderKey(key).length === strokeCount)
      .map(([key, v]) => ({ key, ...v }))
      .sort((a, b) => (b.weight || b.count || 0) - (a.weight || a.count || 0));
    const total = entries.reduce((s, e) => s + (e.count || 0), 0) || 1;
    return entries.map((e, idx) => ({
      ...e,
      share: Math.round(((e.count || 0) / total) * 100),
      color: ORDER_PALETTE[idx % ORDER_PALETTE.length],
    }));
  }, [fullGlyph, activeRegionEntry, strokeCount]);

  const activeOrderArray = useMemo(() => {
    if (selectedOrderKey) return parseOrderKey(selectedOrderKey);
    if (Array.isArray(activeRegionEntry?.consensusOrder) && activeRegionEntry.consensusOrder.length === strokeCount) {
      return activeRegionEntry.consensusOrder;
    }
    if (Array.isArray(fullGlyph?.consensusOrder) && fullGlyph.consensusOrder.length === strokeCount) {
      return fullGlyph.consensusOrder;
    }
    if (Array.isArray(atlasEntry?.o) && atlasEntry.o.length === strokeCount) {
      return atlasEntry.o;
    }
    return crowdStrokes.map((_, i) => i);
  }, [selectedOrderKey, activeRegionEntry, fullGlyph, atlasEntry, strokeCount, crowdStrokes]);

  const timeline = useMemo(() => {
    if (activeRegionEntry) {
      return Array.isArray(activeRegionEntry.orderTimeline) ? activeRegionEntry.orderTimeline : [];
    }
    return Array.isArray(fullGlyph?.orderTimeline) ? fullGlyph.orderTimeline : [];
  }, [activeRegionEntry, fullGlyph]);

  const orderColorMap = useMemo(() => {
    const map = {};
    sortedVariants.forEach((v, idx) => {
      map[v.key] = ORDER_PALETTE[idx % ORDER_PALETTE.length];
    });
    return map;
  }, [sortedVariants]);

  useEffect(() => {
    if (!playing || strokeCount === 0) return undefined;
    const timer = setInterval(() => {
      setPlayStep((prev) => (prev >= strokeCount ? 1 : prev + 1));
    }, 620);
    return () => clearInterval(timer);
  }, [playing, strokeCount]);

  if (!glyphMeta) return null;

  const totalDrawings = activeRegionEntry?.drawingCount || fullGlyph?.drawingCount || atlasEntry?.n || 0;

  const handleBackdropClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    onClose();
  };

  return (
    <div
      className="modal-backdrop"
      onClick={handleBackdropClick}
      role="dialog"
      aria-modal="true"
      aria-label={`Character ${glyphMeta.char}`}
    >
      <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flex: 1 }}>
            <span
              style={{
                fontFamily: 'var(--font-cjk)',
                fontSize: '30px',
                fontWeight: 600,
                lineHeight: 1,
              }}
            >
              {glyphMeta.char}
            </span>
            <span style={{ fontSize: '15px', letterSpacing: '1px' }}>{glyphMeta.flags}</span>
          </div>

          <button
            type="button"
            className="menu-trigger"
            style={{ flexShrink: 0 }}
            onClick={onClose}
            aria-label={t(lang, 'close')}
          >
            <X size={20} />
          </button>
        </div>

        <div className="modal-body">
          {regionalReadings.length > 0 && (
            <div className="regional-readings-bar" id="modal-regional-readings" aria-label="Pronunciation by region">
              {regionalReadings.map((item, idx) => (
                <span key={`${item.flags}-${idx}`} className="regional-reading-chip">
                  <span className="regional-reading-flags">{item.flags}</span>
                  <span className="regional-reading-text">{item.reading}</span>
                </span>
              ))}
            </div>
          )}

          <div className="studio-grid">
            {/* LEFT / TOP HERO: Pure Stroke Order Over Time animation */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <RegionalShowdownBar
                lang={lang}
                regionalShowdown={fullGlyph?.regionalShowdown}
                selectedRegion={selectedRegion}
                onSelectRegion={(r) => {
                  setSelectedRegion(r);
                  setSelectedOrderKey(null);
                  setPlayStep(1);
                  setPlaying(true);
                }}
              />
              <div className="inspect-hero-frame" id="stroke-order-hero">
                {loadingFull && strokeCount === 0 ? (
                  <div className="inspect-hero-empty">{t(lang, 'loading')}</div>
                ) : strokeCount > 0 ? (
                  <GlyphSvg
                    strokes={crowdStrokes}
                    order={activeOrderArray}
                    strokeWidth={STROKE_WIDTH.STANDARD}
                    colorByOrder
                    showNumbers
                    showGrid="tian"
                    visibleCount={playStep}
                    activeStep={playStep > 0 ? playStep - 1 : -1}
                    className="canvas-ink-svg"
                  />
                ) : (
                  <GlyphSvg
                    strokes={[]}
                    showGrid="tian"
                    ghostChar={glyphMeta.char}
                    className="canvas-ink-svg"
                  />
                )}
              </div>

              {strokeCount > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <button
                        type="button"
                        className="btn-ghost"
                        id="hero-play-toggle"
                        style={{ padding: '6px 11px', fontSize: '12.5px' }}
                        onClick={() => setPlaying((p) => !p)}
                      >
                        {playing ? <Pause size={13} /> : <Play size={13} />}
                        <span>{playing ? t(lang, 'pause') : t(lang, 'play')}</span>
                      </button>
                      <button
                        type="button"
                        className="btn-ghost"
                        id="hero-restart-btn"
                        style={{ padding: '6px 9px' }}
                        aria-label={t(lang, 'play')}
                        onClick={() => {
                          setPlayStep(1);
                          setPlaying(true);
                        }}
                      >
                        <RotateCcw size={13} />
                      </button>
                    </div>

                    <div style={{ fontSize: '12px', fontFamily: 'var(--font-mono)', color: 'var(--ink-muted)' }}>
                      {t(lang, 'strokeProgress', { cur: Math.min(playStep, strokeCount), total: strokeCount })} ·{' '}
                      {totalDrawings} {totalDrawings === 1 ? t(lang, 'drawingSingular') : t(lang, 'drawings')}
                    </div>
                  </div>

                  <input
                    type="range"
                    min={1}
                    max={strokeCount}
                    value={Math.min(playStep || 1, strokeCount)}
                    aria-label={t(lang, 'strokeOrderTitle')}
                    onChange={(e) => {
                      setPlaying(false);
                      setPlayStep(Number(e.target.value));
                    }}
                    style={{ width: '100%', accentColor: 'var(--seal)' }}
                  />
                </div>
              )}
            </div>

            {/* RIGHT / BOTTOM: Stroke Order Over Time breakdown & consensus timeline */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div className="lab-panel" style={{ padding: '16px' }}>
                <div style={{ marginBottom: '12px' }}>
                  <div style={{ fontSize: '14px', fontWeight: 600 }}>{t(lang, 'strokeOrderTitle')}</div>
                  <div style={{ fontSize: '12px', color: 'var(--ink-muted)', fontFamily: 'var(--font-mono)' }}>
                    {totalDrawings} {totalDrawings === 1 ? t(lang, 'drawingSingular') : t(lang, 'drawings')}
                  </div>
                </div>

                {loadingFull && strokeCount === 0 ? (
                  <div style={{ padding: '20px 12px', textAlign: 'center', color: 'var(--ink-muted)', fontSize: '13px' }}>
                    {t(lang, 'loading')}
                  </div>
                ) : strokeCount === 0 ? (
                  <div
                    style={{
                      padding: '20px 14px',
                      textAlign: 'center',
                      background: 'var(--paper)',
                      borderRadius: 'var(--radius-sm)',
                      border: '1px solid var(--hairline)',
                      color: 'var(--ink-muted)',
                      fontSize: '13px',
                    }}
                  >
                    {t(lang, 'noCrowdStrokesYet', { char: glyphMeta.char })}
                  </div>
                ) : (
                  <>
                    <div
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: '12px',
                        color: 'var(--ink)',
                        background: 'var(--paper)',
                        border: '1px solid var(--hairline)',
                        borderRadius: 'var(--radius-sm)',
                        padding: '8px 10px',
                        marginBottom: '12px',
                      }}
                    >
                      {activeOrderArray.map((n) => n + 1).join(' → ')}
                    </div>

                    {sortedVariants.length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: timeline.length >= 2 ? '14px' : 0 }}>
                        {sortedVariants.slice(0, 5).map((v) => {
                          const isSelected = selectedOrderKey === v.key || (!selectedOrderKey && v === sortedVariants[0]);
                          const regEntries = Object.entries(v.regions || {}).filter(([, c]) => c > 0);
                          return (
                            <button
                              key={v.key}
                              type="button"
                              className={`variant-row ${isSelected ? 'active' : ''}`}
                              onClick={() => {
                                setSelectedOrderKey(v.key);
                                setPlayStep(1);
                                setPlaying(true);
                              }}
                            >
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', fontSize: '12px', gap: '8px' }}>
                                <span style={{ fontFamily: 'var(--font-mono)' }}>{formatOrderReadable(v.key)}</span>
                                <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600, color: v.color, flexShrink: 0 }}>
                                  {v.share}% ({v.count})
                                </span>
                              </div>
                              <div className="progress-track">
                                <div className="progress-fill" style={{ width: `${Math.max(4, v.share)}%`, background: v.color }} />
                              </div>
                              {regEntries.length > 0 && (
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                  {regEntries.map(([rKey, cnt]) => (
                                    <span
                                      key={rKey}
                                      style={{
                                        fontSize: '11px',
                                        fontFamily: 'var(--font-mono)',
                                        background: 'var(--surface)',
                                        border: '1px solid var(--hairline)',
                                        borderRadius: '4px',
                                        padding: '1px 5px',
                                      }}
                                    >
                                      {REGION_FLAGS[rKey] || '🌐'} {cnt}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {timeline.length >= 2 && (
                      <div style={{ borderTop: '1px solid var(--hairline)', paddingTop: '12px' }}>
                        <div style={{ fontSize: '11.5px', color: 'var(--ink-muted)', marginBottom: '6px' }}>
                          {t(lang, 'consensusOverTime', { n: timeline[timeline.length - 1].drawingCount })}
                        </div>
                        <svg viewBox="0 0 320 76" style={{ width: '100%', height: '76px', display: 'block' }} aria-label={t(lang, 'strokeOrderTitle')}>
                          <line x1="8" y1="68" x2="312" y2="68" stroke="#e4dfd4" strokeWidth="1" />
                          <line x1="8" y1="38" x2="312" y2="38" stroke="#efece4" strokeDasharray="3 3" strokeWidth="1" />
                          {timeline.map((pt, idx) => {
                            if (idx === 0) return null;
                            const prev = timeline[idx - 1];
                            const x1 = 8 + ((idx - 1) / (timeline.length - 1)) * 304;
                            const y1 = 68 - ((prev.dominantShare || 0) / 100) * 58;
                            const x2 = 8 + (idx / (timeline.length - 1)) * 304;
                            const y2 = 68 - ((pt.dominantShare || 0) / 100) * 58;
                            const col = orderColorMap[pt.dominantOrder] || '#b8372c';
                            return (
                              <line key={idx} x1={x1} y1={y1} x2={x2} y2={y2} stroke={col} strokeWidth="2.5" strokeLinecap="round" />
                            );
                          })}
                          {timeline.map((pt, idx) => {
                            const x = 8 + (idx / (timeline.length - 1)) * 304;
                            const y = 68 - ((pt.dominantShare || 0) / 100) * 58;
                            const col = orderColorMap[pt.dominantOrder] || '#b8372c';
                            return <circle key={idx} cx={x} cy={y} r="3.2" fill={col} />;
                          })}
                        </svg>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
