import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, Play, Pause, PenTool } from 'lucide-react';
import { REGION_OPTIONS } from '../../shared/catalog.js';
import { parseOrderKey } from '../../shared/averaging.js';
import { getRegionalEntry } from '../../shared/regionalShowdown.js';
import { t } from '../../shared/i18n.js';
import { STROKE_WIDTH } from '../../shared/strokePath.js';
import GlyphSvg from './GlyphSvg.jsx';
import RegionalShowdownBar from './RegionalShowdownBar.jsx';
import QuickDrawGlyphModal from './QuickDrawGlyphModal.jsx';

const ORDER_PALETTE = ['#b8372c', '#1f5a7a', '#3b6e4c', '#8c5a2b', '#6d4c7d'];
const REGION_FLAGS = {
  ...Object.fromEntries(REGION_OPTIONS.map((r) => [r.id, r.flags])),
  tw_hk: '🇹🇼🇭🇰',
};
const DRAW_LABEL = {
  en: 'Draw',
  'zh-TW': '書寫',
  'zh-CN': '书写',
  ja: '書く',
  ko: '쓰기',
};
const OTHER_ORDERS_LABEL = {
  en: 'Other orders',
  'zh-TW': '其他筆順',
  'zh-CN': '其他笔顺',
  ja: 'その他の書き順',
  ko: '기타 획순',
};
const ORDER_ROW_PREFIX = {
  en: 'Order',
  'zh-TW': '筆順',
  'zh-CN': '笔顺',
  ja: '書き順',
  ko: '획순',
};

function formatVariantScope(lang, variantTotal, totalDrawings, strokeCount) {
  switch (lang) {
    case 'zh-TW':
      return `${variantTotal} / ${totalDrawings} 份 · ${strokeCount} 畫`;
    case 'zh-CN':
      return `${variantTotal} / ${totalDrawings} 份 · ${strokeCount} 画`;
    case 'ja':
      return `${variantTotal} / ${totalDrawings} 件 · ${strokeCount} 画`;
    case 'ko':
      return `${variantTotal} / ${totalDrawings}건 · ${strokeCount}획`;
    default:
      return `${variantTotal} of ${totalDrawings} drawings · ${strokeCount} ${strokeCount === 1 ? 'stroke' : 'strokes'}`;
  }
}

function syncFallbackReadings(glyphMeta) {
  const fallback = String(glyphMeta?.reading || '').split('/')[0].trim();
  return fallback ? [{ flags: glyphMeta.flags || '', reading: fallback }] : [];
}

function sameGlyphId(a, b) {
  const idA = a?.glyphId || a?.id;
  const idB = b?.glyphId || b?.id;
  return Boolean(idA && idA === idB);
}

let cachedReadingsMod = null;

export default function DrawStudioModal({
  lang = 'en',
  glyphMeta,
  atlasEntry,
  selectedRegion: controlledRegion,
  onSelectRegion,
  selectedOriginId = null,
  onSelectOrigin,
  onSubmitDrawing,
  onGlyphLoaded,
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
  const [quickDrawOpen, setQuickDrawOpen] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const onGlyphLoadedRef = useRef(onGlyphLoaded);
  onGlyphLoadedRef.current = onGlyphLoaded;
  const [regionalReadings, setRegionalReadings] = useState(() =>
    cachedReadingsMod ? cachedReadingsMod.getRegionalReadings(glyphMeta) : syncFallbackReadings(glyphMeta)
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
    setRegionalReadings(syncFallbackReadings(glyphMeta));
    let cancelled = false;
    import('../../shared/regionalReadings.js')
      .then((mod) => {
        cachedReadingsMod = mod;
        if (!cancelled) setRegionalReadings(mod.getRegionalReadings(glyphMeta));
      })
      .catch((err) => {
        cachedReadingsMod = null;
        console.warn('Failed to load regional readings chunk:', err);
      });
    return () => { cancelled = true; };
  }, [glyphMeta]);

  useEffect(() => {
    setFullGlyph(null);
    if (!onSelectRegion) setInternalRegion(null);
    setSelectedOrderKey(null);
    setQuickDrawOpen(false);
    setPlayStep(1);
    setPlaying(true);
  }, [glyphMeta?.id, onSelectRegion]);

  useEffect(() => {
    if (!glyphMeta?.id) return undefined;
    let cancelled = false;
    setLoadingFull(true);
    fetch(
      `/api/glyphs/${encodeURIComponent(glyphMeta.id)}`,
      reloadNonce > 0 ? { cache: 'no-store' } : undefined
    )
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled && data?.ok && data.glyph) {
          setFullGlyph((prev) =>
            sameGlyphId(prev, data.glyph) && prev.regionalShowdown && !data.glyph.regionalShowdown
              ? { ...data.glyph, regionalShowdown: prev.regionalShowdown }
              : data.glyph
          );
          if (Array.isArray(data.glyph.meanStrokes) && data.glyph.meanStrokes.length > 0) {
            onGlyphLoadedRef.current?.(data.glyph);
          }
        }
      })
      .catch((err) => {
        console.error('Failed to fetch glyph detail:', err);
      })
      .finally(() => {
        if (!cancelled) setLoadingFull(false);
      });
    return () => { cancelled = true; };
  }, [glyphMeta?.id, reloadNonce]);

  useEffect(() => {
    setSelectedOrderKey(null);
    setPlayStep(1);
    setPlaying(true);
  }, [selectedRegion]);

  useEffect(() => {
    if (quickDrawOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, quickDrawOpen]);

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
    if (!playing || strokeCount === 0 || quickDrawOpen) return undefined;
    const timer = setInterval(() => {
      setPlayStep((prev) => (prev >= strokeCount ? 1 : prev + 1));
    }, 620);
    return () => clearInterval(timer);
  }, [playing, strokeCount, quickDrawOpen]);

  if (!glyphMeta) return null;

  const totalDrawings = activeRegionEntry?.drawingCount || fullGlyph?.drawingCount || atlasEntry?.n || 0;
  const clampedStep = strokeCount > 0 ? Math.min(Math.max(playStep, 1), strokeCount) : 0;
  const rawVariantSum = sortedVariants.reduce((s, v) => s + (v.count || 0), 0);
  const variantTotal =
    activeRegionEntry && typeof activeRegionEntry.inlierCount === 'number' && activeRegionEntry.inlierCount >= rawVariantSum
      ? activeRegionEntry.inlierCount
      : rawVariantSum;
  const visibleVariants = sortedVariants.slice(0, 5);
  const visibleVariantSum = visibleVariants.reduce((s, v) => s + (v.count || 0), 0);
  const otherCount = Math.max(0, variantTotal - visibleVariantSum);
  const otherShare = otherCount > 0 && variantTotal > 0 ? Math.max(1, Math.round((otherCount / variantTotal) * 100)) : 0;
  const variantSubtitle =
    variantTotal > 0 && variantTotal < totalDrawings && strokeCount > 0
      ? formatVariantScope(lang, variantTotal, totalDrawings, strokeCount)
      : `${totalDrawings} ${totalDrawings === 1 ? t(lang, 'drawingSingular') : t(lang, 'drawings')}`;
  const isSingleVariant = visibleVariants.length === 1 && otherCount === 0;
  const showTimelineChart =
    timeline.length >= 2 &&
    (sortedVariants.length >= 2 || timeline.some((pt) => (pt.dominantShare || 0) < 100));
  const orderPrefix = ORDER_ROW_PREFIX[lang] || ORDER_ROW_PREFIX.en;

  const handleBackdropClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    onClose();
  };

  return (
    <>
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
              <span style={{ fontSize: '15px', letterSpacing: '1px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {glyphMeta.flags}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
              {onSubmitDrawing && (
                <button
                  type="button"
                  className="btn-ghost"
                  id="modal-draw-glyph-btn"
                  style={{ padding: '6px 12px', fontSize: '13px', borderRadius: '999px', whiteSpace: 'nowrap' }}
                  onClick={() => setQuickDrawOpen(true)}
                >
                  <PenTool size={14} />
                  <span>{DRAW_LABEL[lang] || DRAW_LABEL.en}</span>
                </button>
              )}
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
                      visibleCount={clampedStep}
                      activeStep={clampedStep > 0 ? clampedStep - 1 : -1}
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
                      <button
                        type="button"
                        className="btn-ghost"
                        id="hero-play-toggle"
                        style={{ padding: '6px 11px', fontSize: '12.5px' }}
                        onClick={() => {
                          if (playing) {
                            setPlaying(false);
                          } else {
                            if (playStep >= strokeCount) setPlayStep(1);
                            setPlaying(true);
                          }
                        }}
                      >
                        {playing ? <Pause size={13} /> : <Play size={13} />}
                        <span>{playing ? t(lang, 'pause') : t(lang, 'play')}</span>
                      </button>

                      <div style={{ fontSize: '12px', fontFamily: 'var(--font-mono)', color: 'var(--ink-muted)' }}>
                        {t(lang, 'strokeProgress', { cur: clampedStep, total: strokeCount })} ·{' '}
                        {totalDrawings} {totalDrawings === 1 ? t(lang, 'drawingSingular') : t(lang, 'drawings')}
                      </div>
                    </div>

                    <input
                      type="range"
                      min={1}
                      max={strokeCount}
                      value={clampedStep}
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
                      {variantSubtitle}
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
                      {loadingFull && sortedVariants.length === 0 && (
                        <div style={{ padding: '14px 8px', textAlign: 'center', color: 'var(--ink-muted)', fontSize: '12.5px' }}>
                          {t(lang, 'loading')}
                        </div>
                      )}

                      {visibleVariants.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: showTimelineChart ? '14px' : 0 }}>
                          {visibleVariants.map((v, idx) => {
                            const isSelected = selectedOrderKey === v.key || (!selectedOrderKey && idx === 0);
                            const regEntries = Object.entries(v.regions || {})
                              .filter(([, c]) => c > 0)
                              .sort((a, b) => b[1] - a[1]);
                            const rowContent = (
                              <>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: '8px' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', minWidth: 0, flex: 1 }}>
                                    <span
                                      aria-hidden="true"
                                      style={{
                                        width: '8px',
                                        height: '8px',
                                        borderRadius: '999px',
                                        background: v.color,
                                        flexShrink: 0,
                                      }}
                                    />
                                    <span
                                      style={{
                                        fontSize: '12px',
                                        fontWeight: 600,
                                        color: 'var(--ink)',
                                        whiteSpace: 'nowrap',
                                      }}
                                    >
                                      {`${orderPrefix} ${idx + 1}`}
                                    </span>
                                    {regEntries.map(([rKey, cnt]) => (
                                      <span
                                        key={rKey}
                                        style={{
                                          fontSize: '11.5px',
                                          fontFamily: 'var(--font-mono)',
                                          color: 'var(--ink-soft)',
                                          background: isSelected ? 'var(--paper)' : 'var(--surface)',
                                          border: '1px solid var(--hairline)',
                                          borderRadius: '4px',
                                          padding: '1px 6px',
                                          lineHeight: 1.35,
                                          whiteSpace: 'nowrap',
                                        }}
                                      >
                                        {REGION_FLAGS[rKey] || '🌐'} {cnt}
                                      </span>
                                    ))}
                                  </div>
                                  <span
                                    style={{
                                      fontFamily: 'var(--font-mono)',
                                      fontSize: '12px',
                                      fontWeight: 600,
                                      color: v.color,
                                      flexShrink: 0,
                                      fontVariantNumeric: 'tabular-nums',
                                    }}
                                  >
                                    {v.share}% ({v.count})
                                  </span>
                                </div>
                                <div className="progress-track">
                                  <div className="progress-fill" style={{ width: `${Math.max(4, v.share)}%`, background: v.color }} />
                                </div>
                              </>
                            );
                            if (isSingleVariant) {
                              return (
                                <div key={v.key} className="variant-row active variant-row-static">
                                  {rowContent}
                                </div>
                              );
                            }
                            return (
                              <button
                                key={v.key}
                                type="button"
                                className={`variant-row ${isSelected ? 'active' : ''}`}
                                aria-pressed={isSelected}
                                onClick={() => {
                                  setSelectedOrderKey(v.key);
                                  setPlayStep(1);
                                  setPlaying(true);
                                }}
                              >
                                {rowContent}
                              </button>
                            );
                          })}
                          {otherCount > 0 && (
                            <div
                              style={{
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '6px',
                                padding: '8px 12px',
                                borderRadius: 'var(--radius-sm)',
                                border: '1px dashed var(--hairline)',
                                color: 'var(--ink-muted)',
                              }}
                            >
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: '8px' }}>
                                <span style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>
                                  {OTHER_ORDERS_LABEL[lang] || OTHER_ORDERS_LABEL.en}
                                </span>
                                <span
                                  style={{
                                    fontFamily: 'var(--font-mono)',
                                    fontSize: '12px',
                                    fontWeight: 500,
                                    color: 'var(--ink-muted)',
                                    flexShrink: 0,
                                    fontVariantNumeric: 'tabular-nums',
                                  }}
                                >
                                  {otherShare}% ({otherCount})
                                </span>
                              </div>
                              <div className="progress-track">
                                <div className="progress-fill" style={{ width: `${Math.max(4, otherShare)}%`, background: 'var(--ink-ghost)' }} />
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      {showTimelineChart && (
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

      {quickDrawOpen && onSubmitDrawing && (
        <QuickDrawGlyphModal
          lang={lang}
          glyphMeta={glyphMeta}
          initialRegion={selectedOriginId}
          onSelectRegion={(rid) => onSelectOrigin?.({ id: rid, backendRegion: rid })}
          onSubmitDrawing={onSubmitDrawing}
          submitLabel={t(lang, 'addToTypeface')}
          onClose={(result) => {
            setQuickDrawOpen(false);
            if (result?.ok) {
              if (result.glyph) {
                setFullGlyph((prev) =>
                  sameGlyphId(prev, result.glyph) && prev.regionalShowdown && !result.glyph.regionalShowdown
                    ? { ...result.glyph, regionalShowdown: prev.regionalShowdown }
                    : result.glyph
                );
              }
              setSelectedOrderKey(null);
              setPlayStep(1);
              setPlaying(true);
              setReloadNonce((n) => n + 1);
            }
          }}
        />
      )}
    </>
  );
}
