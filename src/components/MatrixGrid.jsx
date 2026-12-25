import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../../shared/i18n.js';
import { STROKE_WIDTH } from '../../shared/strokePath.js';
import { charHref, isPlainLeftClick } from '../utils/urlState.js';
import GlyphSvg from './GlyphSvg.jsx';

const PAGE_SIZE = 180;
const OVERSCAN_PX = 1200;
const EXPAND_MARGIN_PX = 1200;
const PREFETCH_AHEAD = 120;
const EMPTY_DELAYS = Object.freeze({});
const hasStrokesOf = (e) => Boolean(e && Array.isArray(e.s) && e.s.length > 0);

function computeGridLayout(vw, measuredW) {
  const width = measuredW > 0 ? measuredW : Math.max(240, Math.min(vw, 1140) - (vw >= 768 ? 56 : 32));
  const cardH = vw >= 768 ? 146 : 126;
  if (vw < 560) return { cols: 3, gap: 10, cardH };
  const gap = vw >= 1024 ? 14 : 12;
  const minW = vw >= 1024 ? 144 : 132;
  return { cols: Math.max(1, Math.floor((width + gap) / (minW + gap))), gap, cardH };
}

const MatrixGlyphCard = memo(function MatrixGlyphCard({
  glyph, idx, entry, liveTick, waveDelay, hideGhost, drawingsLabel, onOpen, onRegisterNode,
}) {
  const btnRef = useRef(null);
  useEffect(() => {
    const el = btnRef.current;
    if (!el) return undefined;
    onRegisterNode(glyph.id, el);
    return () => onRegisterNode(glyph.id, null, el);
  }, [glyph.id, onRegisterNode]);

  const count = entry?.n || 0;
  return (
    <a
      ref={btnRef} href={charHref(glyph.char)} data-glyph-id={glyph.id} data-grid-idx={idx}
      className={`m-card ${count > 0 ? 'is-drawn' : ''} ${glyph.id === 'U+611B' ? 'pinned-love' : ''} ${liveTick > 0 ? 'is-live-updated' : ''}`}
      title={`${glyph.char} ${glyph.flags}`}
      onClick={(e) => { if (isPlainLeftClick(e)) { e.preventDefault(); onOpen(glyph); } }}
    >
      <div className="cell-flags-top"><span className="cell-flags">{glyph.flags}</span></div>
      <div className="cell-glyph-wrap" style={hasStrokesOf(entry) && waveDelay === undefined && liveTick === 0 ? { opacity: 0 } : undefined}>
        {hasStrokesOf(entry) ? (
          <GlyphSvg key={`${glyph.id}-${liveTick}`} strokes={entry.s} order={entry.o} strokeWidth={STROKE_WIDTH.STANDARD} animateWave={waveDelay !== undefined} waveOffsetSec={liveTick > 0 ? 0 : waveDelay || 0} />
        ) : (
          <span className="cell-ghost-char" style={hideGhost ? { opacity: 0 } : undefined}>{glyph.char}</span>
        )}
      </div>
      <div className="cell-count-bottom" title={count > 0 ? `${count} ${drawingsLabel}` : undefined}>
        {count > 0 ? count.toLocaleString() : '\u00a0'}
      </div>
    </a>
  );
});

export default function MatrixGrid({
  catalog, activeGroup, resetKey, atlas, liveUpdateNonce,
  bootstrapReady, bootstrapLoading, lang, onOpenGlyph, onEnsureGlyphs,
}) {
  const supportsIO = typeof IntersectionObserver !== 'undefined';
  const totalCount = catalog.length;
  const gridRef = useRef(null);
  const loadMoreRef = useRef(null);
  const [layout, setLayout] = useState(() =>
    typeof window !== 'undefined' ? computeGridLayout(window.innerWidth, 0) : { cols: 6, gap: 14, cardH: 146 }
  );
  const { cols, gap, cardH } = layout;
  const rowStride = cardH + gap;

  const [win, setWin] = useState(() => ({ key: resetKey, limit: PAGE_SIZE, start: 0, end: 24 }));
  const sameKey = win.key === resetKey;
  const visibleCount = Math.min(totalCount, sameKey ? win.limit : PAGE_SIZE);
  const hasMore = visibleCount < totalCount;
  const totalRows = Math.ceil(visibleCount / cols);
  const startRow = sameKey ? Math.min(win.start, Math.max(0, totalRows - 1)) : 0;
  const endRow = sameKey ? Math.min(totalRows, Math.max(win.end, startRow)) : Math.min(totalRows, 24);
  const stateRef = useRef({ totalRows, totalCount, visibleCount, rowStride, resetKey, cols });
  stateRef.current = { totalRows, totalCount, visibleCount, rowStride, resetKey, cols };

  const expandMore = useCallback(() => {
    setWin((p) => {
      const { resetKey: rk, totalCount: tc } = stateRef.current;
      const isSame = p.key === rk;
      const limit = Math.min(tc, (isSame ? p.limit : PAGE_SIZE) + PAGE_SIZE);
      return isSame && limit === p.limit ? p : { key: rk, limit, start: isSame ? p.start : 0, end: isSame ? p.end : 24 };
    });
  }, []);

  const syncWindow = useCallback(() => {
    const gridEl = gridRef.current;
    if (!gridEl || typeof window === 'undefined') return;
    const { totalRows: tr, totalCount: tc, visibleCount: vc, rowStride: rs, resetKey: rk } = stateRef.current;
    const rect = gridEl.getBoundingClientRect();
    const vh = window.innerHeight || 800;
    const relTop = -(rect.top + 16);
    const start = tr > 0 ? Math.max(0, Math.floor((relTop - OVERSCAN_PX) / rs)) : 0;
    const end = tr > 0 ? Math.min(tr, Math.ceil((relTop + vh + OVERSCAN_PX) / rs)) : 0;
    const grow = vc < tc && rect.bottom - vh <= EXPAND_MARGIN_PX;
    setWin((p) => {
      const isSame = p.key === rk;
      const baseLimit = isSame ? p.limit : PAGE_SIZE;
      const limit = grow ? Math.min(tc, baseLimit + PAGE_SIZE) : baseLimit;
      return isSame && p.limit === limit && p.start === start && p.end === end ? p : { key: rk, limit, start, end };
    });
  }, []);

  useEffect(() => {
    const gridEl = gridRef.current;
    if (!gridEl || typeof window === 'undefined') return undefined;
    const updateLayout = (w) => {
      const next = computeGridLayout(window.innerWidth, w);
      setLayout((p) => (p.cols === next.cols && p.gap === next.gap && p.cardH === next.cardH ? p : next));
    };
    updateLayout(gridEl.clientWidth);
    const ro = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver((es) => updateLayout(es[0]?.contentRect?.width || gridEl.clientWidth))
      : null;
    ro?.observe(gridEl);
    let rafId = 0;
    const onScroll = () => { if (!rafId) rafId = requestAnimationFrame(() => { rafId = 0; syncWindow(); }); };
    const onResize = () => { updateLayout(gridEl.clientWidth); onScroll(); };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize, { passive: true });
    return () => { if (rafId) cancelAnimationFrame(rafId); ro?.disconnect(); window.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onResize); };
  }, [syncWindow]);

  useEffect(() => {
    const rafId = requestAnimationFrame(syncWindow);
    return () => cancelAnimationFrame(rafId);
  }, [totalRows, rowStride, resetKey, syncWindow]);

  useEffect(() => {
    if (!hasMore || !supportsIO || !loadMoreRef.current) return undefined;
    let rafId = 0;
    const obs = new IntersectionObserver(
      (es) => { if (es.some((e) => e.isIntersecting) && !rafId) rafId = requestAnimationFrame(() => { rafId = 0; expandMore(); }); },
      { rootMargin: `${EXPAND_MARGIN_PX}px` }
    );
    obs.observe(loadMoreRef.current);
    return () => { if (rafId) cancelAnimationFrame(rafId); obs.disconnect(); };
  }, [hasMore, visibleCount, totalCount, resetKey, supportsIO, expandMore]);

  const startIdx = startRow * cols;
  const endIdx = Math.min(visibleCount, endRow * cols);
  const windowItems = useMemo(() => catalog.slice(startIdx, endIdx), [catalog, startIdx, endIdx]);

  useEffect(() => {
    if (!onEnsureGlyphs) return;
    const prefetchEnd = Math.min(totalCount, endIdx + PREFETCH_AHEAD);
    const missing = [];
    for (let i = startIdx; i < prefetchEnd; i++) {
      const entry = atlas[catalog[i].id];
      if (entry && entry.n > 0 && !hasStrokesOf(entry)) missing.push(catalog[i].id);
    }
    if (missing.length > 0) onEnsureGlyphs(missing);
  }, [catalog, totalCount, startIdx, endIdx, atlas, onEnsureGlyphs]);

  // Single shared viewport observer: starts 1x stroke animation fresh from stroke #1 on viewport entry.
  const [revealedState, setRevealedState] = useState(() => ({ group: activeGroup, delays: EMPTY_DELAYS }));
  const revealedDelays = revealedState.group === activeGroup ? revealedState.delays : EMPTY_DELAYS;
  const voRef = useRef({ obs: null, nodes: new Map(), inView: new Set(), revealed: new Set() });
  const atlasRef = useRef(atlas);
  atlasRef.current = atlas;

  const flushInView = useCallback(() => {
    const vo = voRef.current;
    if (vo.inView.size === 0) return;
    const curCols = stateRef.current.cols;
    const vh = typeof window !== 'undefined' ? window.innerHeight || 800 : 800;
    const additions = {};
    let added = 0;
    for (const id of vo.inView) {
      if (vo.revealed.has(id) || !hasStrokesOf(atlasRef.current[id])) continue;
      const el = vo.nodes.get(id);
      const r = el?.getBoundingClientRect?.();
      if (r && (r.bottom <= 0 || r.top >= vh)) { vo.inView.delete(id); continue; }
      vo.revealed.add(id);
      vo.inView.delete(id);
      additions[id] = Math.round(((Number(el?.dataset.gridIdx) || 0) % curCols) * 90) / 1000;
      if (el) vo.obs?.unobserve(el);
      added++;
    }
    if (added > 0) setRevealedState((p) => ({ group: activeGroup, delays: p.group === activeGroup ? { ...p.delays, ...additions } : additions }));
  }, [activeGroup]);

  const registerCardNode = useCallback((id, el, prevEl = null) => {
    const vo = voRef.current;
    if (el) {
      vo.nodes.set(id, el);
      if (vo.obs && !vo.revealed.has(id)) vo.obs.observe(el);
      return;
    }
    const existing = prevEl || vo.nodes.get(id);
    if (existing) vo.obs?.unobserve(existing);
    if (!prevEl || vo.nodes.get(id) === prevEl) vo.nodes.delete(id);
    vo.inView.delete(id);
  }, []);

  useEffect(() => {
    if (!supportsIO) return undefined;
    const vo = voRef.current;
    vo.revealed.clear();
    vo.inView.clear();
    setRevealedState((p) => (p.group === activeGroup && p.delays === EMPTY_DELAYS ? p : { group: activeGroup, delays: EMPTY_DELAYS }));
    const obs = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = e.target.dataset.glyphId;
          if (id) { if (e.isIntersecting) vo.inView.add(id); else vo.inView.delete(id); }
        }
        flushInView();
      },
      { rootMargin: '0px', threshold: 0.01 }
    );
    vo.obs = obs;
    for (const [id, el] of vo.nodes.entries()) if (!vo.revealed.has(id)) obs.observe(el);
    return () => { obs.disconnect(); if (vo.obs === obs) vo.obs = null; vo.inView.clear(); };
  }, [activeGroup, supportsIO, flushInView]);

  useEffect(() => { if (supportsIO) flushInView(); }, [atlas, supportsIO, flushInView]);

  const renderedRows = Math.max(0, endRow - startRow);
  const topSpacerPx = renderedRows > 0 ? startRow * rowStride : 0;
  const bottomSpacerPx = renderedRows > 0 ? Math.max(0, totalRows - endRow) * rowStride : 0;
  const hideGhost = !bootstrapReady && bootstrapLoading;
  const drawingsLabel = t(lang, 'drawings');

  return (
    <>
      <div className="ex-container">
        <div
          ref={gridRef} className="museum-grid" aria-label="Sinosphere character matrix"
          style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, paddingTop: `${16 + topSpacerPx}px`, paddingBottom: `${40 + bottomSpacerPx}px` }}
        >
          {windowItems.map((g, offset) => {
            const idx = startIdx + offset;
            return (
              <MatrixGlyphCard
                key={g.id} glyph={g} idx={idx} entry={atlas[g.id]} liveTick={liveUpdateNonce[g.id] || 0}
                waveDelay={supportsIO ? revealedDelays[g.id] : (idx % cols) * 0.09}
                hideGhost={hideGhost} drawingsLabel={drawingsLabel} onOpen={onOpenGlyph} onRegisterNode={registerCardNode}
              />
            );
          })}
        </div>
      </div>
      {hasMore && (
        <div ref={loadMoreRef} className="matrix-load-more feed-load-more">
          {supportsIO ? <span className="feed-load-more-status" role="status" aria-live="polite">{t(lang, 'loading')}</span> : <button type="button" className="btn-ghost" onClick={expandMore}>{t(lang, 'loadMore')}</button>}
        </div>
      )}
    </>
  );
}
