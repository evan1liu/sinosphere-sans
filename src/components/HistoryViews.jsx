import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, Link2, Check, PenTool } from 'lucide-react';
import { t } from '../../shared/i18n.js';
import { ORIGIN_BY_ID } from '../utils/shareSession.js';
import { buildSyncUrl } from '../utils/identity.js';
import { isPlainLeftClick } from '../utils/urlState.js';
import RunCard, { REGION_FLAG_MAP, formatRelativeTime } from './RunCard.jsx';
import '../history.css';

function mergeRuns(prev, incoming) {
  if (!Array.isArray(incoming) || incoming.length === 0) return prev;
  const next = [...prev];
  const indexById = new Map(next.map((r, i) => [r.id, i]));
  for (const run of incoming) {
    if (!run?.id) continue;
    const idx = indexById.get(run.id);
    if (idx === undefined) {
      indexById.set(run.id, next.length);
      next.push(run);
    } else {
      const existing = next[idx];
      const seenItems = new Set((existing.items || []).map((it) => it.id));
      const extra = (run.items || []).filter((it) => it?.id && !seenItems.has(it.id));
      if (extra.length > 0 && (existing.items?.length || 0) < 10) {
        const merged = [...extra, ...(existing.items || [])].slice(0, 10);
        next[idx] = { ...existing, items: merged, charCount: merged.length };
      }
    }
  }
  return next;
}

function mergeContributors(prev, incoming) {
  if (!Array.isArray(incoming) || incoming.length === 0) return prev;
  const seen = new Set(prev.map((c) => c.id));
  const added = incoming.filter((c) => c?.id && !seen.has(c.id));
  return added.length > 0 ? [...prev, ...added] : prev;
}

function useCursorFeed({ enabled, feedKey, resetOnDisable = false, scrollOnReset = false, buildUrl, extractItems, mergeItems, onPage }) {
  const [items, setItems] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState(false);

  const cbRef = useRef({ buildUrl, extractItems, mergeItems, onPage });
  cbRef.current = { buildUrl, extractItems, mergeItems, onPage };
  const loadedKeyRef = useRef(null);
  const genRef = useRef(0);
  const inFlightRef = useRef(false);
  const abortRef = useRef(null);
  const cursorRef = useRef(null);
  cursorRef.current = cursor;

  const runFetch = useCallback((nextCursor, targetKey) => {
    const isInitial = !nextCursor;
    if (!isInitial && inFlightRef.current) return;
    if (isInitial) {
      abortRef.current?.abort();
      genRef.current += 1;
      loadedKeyRef.current = targetKey;
      setItems([]);
      setCursor(null);
      setHasMore(false);
      setError(false);
      setLoadMoreError(false);
      setLoadingMore(false);
      setLoading(true);
    } else {
      setLoadMoreError(false);
      setLoadingMore(true);
    }

    const reqGen = genRef.current;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    abortRef.current = controller;
    inFlightRef.current = true;

    fetch(cbRef.current.buildUrl(nextCursor, targetKey), controller ? { signal: controller.signal } : undefined)
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((data) => {
        if (reqGen !== genRef.current) return;
        const incoming = cbRef.current.extractItems(data);
        if (!data?.ok || !Array.isArray(incoming)) throw new Error('Invalid feed payload');
        setItems((prev) => (isInitial ? incoming : cbRef.current.mergeItems(prev, incoming)));
        setCursor(data.nextCursor || null);
        setHasMore(Boolean(data.hasMore && data.nextCursor));
        cbRef.current.onPage?.(data);
      })
      .catch((err) => {
        if (err?.name === 'AbortError' || reqGen !== genRef.current) return;
        if (isInitial) setError(true);
        else setLoadMoreError(true);
      })
      .finally(() => {
        if (reqGen === genRef.current) {
          inFlightRef.current = false;
          setLoading(false);
          setLoadingMore(false);
        }
      });
  }, []);

  useEffect(() => {
    if (!enabled || !feedKey) {
      if (resetOnDisable && loadedKeyRef.current !== null) {
        abortRef.current?.abort();
        genRef.current += 1;
        loadedKeyRef.current = null;
        inFlightRef.current = false;
        setItems([]);
        setCursor(null);
        setHasMore(false);
        setLoading(false);
        setLoadingMore(false);
        setError(false);
        setLoadMoreError(false);
      }
      return;
    }
    if (loadedKeyRef.current === feedKey) return;
    if (scrollOnReset && typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'instant' });
    runFetch(null, feedKey);
  }, [enabled, feedKey, resetOnDisable, scrollOnReset, runFetch]);

  useEffect(() => () => {
    abortRef.current?.abort();
    if (inFlightRef.current) {
      loadedKeyRef.current = null;
      inFlightRef.current = false;
    }
  }, []);

  const loadMore = useCallback(() => {
    const key = loadedKeyRef.current;
    if (!key || !cursorRef.current || inFlightRef.current) return;
    runFetch(cursorRef.current, key);
  }, [runFetch]);

  const retryInitial = useCallback(() => {
    if (!feedKey) return;
    loadedKeyRef.current = null;
    runFetch(null, feedKey);
  }, [feedKey, runFetch]);

  return { items, cursor, hasMore, loading, loadingMore, error, loadMoreError, loadMore, retryInitial };
}

function InfiniteSentinel({ hasMore, loading, error, onLoadMore, label, loadingLabel, retryLabel, depsKey }) {
  const sentinelRef = useRef(null);
  useEffect(() => {
    if (!hasMore || loading || error) return undefined;
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return undefined;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) onLoadMore();
      },
      { rootMargin: '600px' }
    );
    obs.observe(node);
    return () => obs.disconnect();
  }, [hasMore, loading, error, depsKey, onLoadMore]);

  if (!hasMore && !loading && !error) return null;
  return (
    <div ref={sentinelRef} className="feed-load-more">
      {loading ? (
        <span className="feed-load-more-status" role="status" aria-live="polite">{loadingLabel}</span>
      ) : error ? (
        <button type="button" className="btn-ghost" onClick={onLoadMore}>{retryLabel}</button>
      ) : (
        <button type="button" className="btn-ghost" onClick={onLoadMore}>{label}</button>
      )}
    </div>
  );
}

export default function HistoryViews({
  view, onNavigate, onBack, lang, stats, currentOwnerId, myDrawingNonce = 0,
  selectedContributorId = null, onSelectContributorId,
  onAdoptAnonId, onStartDrawing, onOpenGlyph, onReplayRun,
}) {
  const [contributorsTotal, setContributorsTotal] = useState(0);
  const [myRank, setMyRank] = useState(null);
  const [syncCopied, setSyncCopied] = useState(false);
  const [selectedContributor, setSelectedContributor] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const tick = setInterval(() => setNowMs(Date.now()), 60000);
    return () => clearInterval(tick);
  }, []);

  const historyFeed = useCursorFeed({
    enabled: view === 'history',
    feedKey: 'history',
    buildUrl: (c) => (c ? `/api/history?cursor=${encodeURIComponent(c)}` : '/api/history'),
    extractItems: (d) => d?.runs,
    mergeItems: mergeRuns,
    onPage: () => setNowMs(Date.now()),
  });

  const activeContributorId = view === 'contributors' ? selectedContributorId || selectedContributor?.id || null : null;

  const contributorsFeed = useCursorFeed({
    enabled: view === 'contributors' && !activeContributorId,
    feedKey: 'contributors',
    buildUrl: (c) => (c ? `/api/contributors?cursor=${encodeURIComponent(c)}` : '/api/contributors'),
    extractItems: (d) => d?.contributors,
    mergeItems: mergeContributors,
    onPage: (d) => {
      if (typeof d.totalContributors === 'number') setContributorsTotal(d.totalContributors);
      setNowMs(Date.now());
    },
  });

  useEffect(() => {
    if (view !== 'contributors') {
      setSelectedContributor(null);
      return;
    }
    if (!onSelectContributorId) return;
    if (!selectedContributorId) {
      setSelectedContributor(null);
      return;
    }
    setSelectedContributor((prev) =>
      prev?.id === selectedContributorId ? prev : { id: selectedContributorId, region: 'other', drawingCount: 0 }
    );
  }, [view, selectedContributorId, onSelectContributorId]);

  const contributorRunsFeed = useCursorFeed({
    enabled: view === 'contributors' && Boolean(activeContributorId),
    feedKey: activeContributorId,
    resetOnDisable: true,
    scrollOnReset: true,
    buildUrl: (c, id) => `/api/contributors/${encodeURIComponent(id)}/runs${c ? `?cursor=${encodeURIComponent(c)}` : ''}`,
    extractItems: (d) => d?.runs,
    mergeItems: mergeRuns,
    onPage: (d) => {
      if (d.contributor) setSelectedContributor((prev) => ({ ...prev, ...d.contributor }));
      setNowMs(Date.now());
    },
  });

  useEffect(() => {
    if (view !== 'contributors' || !currentOwnerId) return undefined;
    let cancelled = false;
    fetch(`/api/rank?ownerId=${encodeURIComponent(currentOwnerId)}`, { credentials: 'same-origin' })
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled && data?.ok) {
          setMyRank(data);
          if (data.resolvedAnonId && onAdoptAnonId) onAdoptAnonId(data.resolvedAnonId);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [view, currentOwnerId, myDrawingNonce, onAdoptAnonId]);

  const handleOpenContributor = useCallback((c) => {
    if (!c?.id) return;
    setSelectedContributor(c);
    if (onSelectContributorId) { onSelectContributorId(c.id); return; }
    if (view !== 'contributors') onNavigate('contributors');
  }, [view, onNavigate, onSelectContributorId]);

  const contributorLabel = (c) => {
    const rKey = ORIGIN_BY_ID[c.region] ? c.region : 'other';
    return c.displayName || t(lang, `region_${rKey}`);
  };

  const totalRankedDisplay = contributorsTotal || stats.totalContributors || 0;

  return (
    <main className="page-container" style={{ paddingBottom: '64px' }}>
      {onBack && !selectedContributor && (
        <button type="button" className="page-back-btn" onClick={onBack}>
          <ArrowLeft size={15} />
          <span>{t(lang, 'back')}</span>
        </button>
      )}
      <div className="lab-hero" style={{ marginBottom: '20px' }}>
        <h1>{view === 'contributors' ? t(lang, 'navContributors') : t(lang, 'navHistory')}</h1>
        <p>
          {t(lang, 'historySummary', {
            drawings: (stats.totalDrawings || 0).toLocaleString(),
            contributors: (stats.totalContributors || 0).toLocaleString(),
          })}
        </p>
      </div>

      {view === 'history' && (
        <>
          {stats.regionContributors && (
            <section className="region-stats-grid" aria-label="Participation by region">
              {['cn', 'jp', 'kr', 'tw', 'hk', 'other'].map((rid) => {
                const people = stats.regionContributors[rid] || 0;
                const draws = stats.regionDrawings?.[rid] || 0;
                if (rid === 'other' && people === 0) return null;
                return (
                  <div key={rid} className="region-stat-card">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span style={{ fontSize: '16px', lineHeight: 1 }}>{REGION_FLAG_MAP[rid] || '🌐'}</span>
                      <span style={{ fontSize: '13px', fontWeight: 600 }}>{t(lang, `region_${rid}`)}</span>
                    </div>
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: '12px', color: 'var(--ink-soft)' }}>
                      <strong style={{ color: 'var(--ink)' }}>{people.toLocaleString()}</strong> · {draws.toLocaleString()} {t(lang, 'drawings')}
                    </div>
                  </div>
                );
              })}
            </section>
          )}
          {historyFeed.loading && historyFeed.items.length === 0 ? (
            <div className="lab-panel" style={{ padding: '28px', textAlign: 'center', color: 'var(--ink-muted)' }}>
              {t(lang, 'loading')}
            </div>
          ) : historyFeed.items.length > 0 ? (
            <>
              <section className="runs-feed" aria-label={t(lang, 'recentDrawings')}>
                {historyFeed.items.map((run) => (
                  <RunCard
                    key={run.id}
                    run={run}
                    lang={lang}
                    nowMs={nowMs}
                    onOpenGlyph={onOpenGlyph}
                    onReplayRun={onReplayRun}
                    onOpenOwner={handleOpenContributor}
                  />
                ))}
              </section>
              <InfiniteSentinel
                hasMore={historyFeed.hasMore}
                loading={historyFeed.loadingMore}
                error={historyFeed.loadMoreError}
                onLoadMore={historyFeed.loadMore}
                label={t(lang, 'loadMore')}
                loadingLabel={t(lang, 'loading')}
                retryLabel={t(lang, 'retry')}
                depsKey={historyFeed.cursor || historyFeed.items.length}
              />
            </>
          ) : historyFeed.error ? (
            <div className="lab-panel" style={{ padding: '28px 20px', textAlign: 'center' }}>
              <button type="button" className="btn-ghost" onClick={historyFeed.retryInitial}>
                {t(lang, 'retry')}
              </button>
            </div>
          ) : (
            <div className="lab-panel" style={{ padding: '32px 20px', textAlign: 'center', color: 'var(--ink-muted)' }}>
              {t(lang, 'noDrawingsHistory')}
            </div>
          )}
        </>
      )}

      {view === 'contributors' && !selectedContributor && (
        <>
          {myRank && (
            myRank.ranked && myRank.contributor ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <button
                  type="button"
                  id="my-ranking-card"
                  className="my-rank-card is-ranked"
                  onClick={() => handleOpenContributor(myRank.contributor)}
                >
                  <div className="my-rank-left">
                    <span className="my-rank-eyebrow">{t(lang, 'yourRanking')}</span>
                    <div className="my-rank-headline">
                      <span className="my-rank-pos">
                        {t(lang, 'rankOf', {
                          rank: myRank.rank.toLocaleString(),
                          total: (myRank.totalRanked || totalRankedDisplay || myRank.rank).toLocaleString(),
                        })}
                      </span>
                      <span className="you-badge">{t(lang, 'youBadge')}</span>
                    </div>
                  </div>
                  <div className="my-rank-right">
                    <div className="my-rank-count">
                      <strong>{myRank.drawingCount.toLocaleString()}</strong>{' '}
                      <span>{myRank.drawingCount === 1 ? t(lang, 'drawingSingular') : t(lang, 'drawings')}</span>
                    </div>
                    <div className="my-rank-delta">
                      {myRank.rank === 1
                        ? t(lang, 'topRankBadge')
                        : myRank.drawingsToNextRank
                        ? t(lang, 'toNextRank', { n: myRank.drawingsToNextRank.toLocaleString(), next: (myRank.rank - 1).toLocaleString() })
                        : null}
                    </div>
                  </div>
                  <ChevronRight size={16} style={{ color: 'var(--seal)', flexShrink: 0 }} />
                </button>
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    id="copy-sync-link-btn"
                    className="btn-ghost"
                    style={{ fontSize: '12px', padding: '5px 10px', borderRadius: '999px' }}
                    onClick={() => {
                      const rawId = String(myRank.resolvedAnonId || currentOwnerId || '').replace(/^anon_/, '');
                      const url = buildSyncUrl(rawId);
                      navigator.clipboard?.writeText?.(url).catch(() => {});
                      setSyncCopied(true);
                      setTimeout(() => setSyncCopied(false), 2200);
                    }}
                  >
                    {syncCopied ? <Check size={13} /> : <Link2 size={13} />}
                    <span>{syncCopied ? t(lang, 'syncCopied') : t(lang, 'syncBrowser')}</span>
                  </button>
                </div>
              </div>
            ) : (
              <div id="my-ranking-card" className="my-rank-card">
                <div className="my-rank-left">
                  <span className="my-rank-eyebrow">{t(lang, 'yourRanking')}</span>
                  <div className="my-rank-unranked">
                    {t(lang, 'unrankedPrompt', {
                      total: (myRank.totalRanked || totalRankedDisplay).toLocaleString(),
                    })}
                  </div>
                </div>
                {onStartDrawing && (
                  <button
                    type="button"
                    className="btn-primary"
                    style={{ flexShrink: 0, borderRadius: '999px', padding: '7px 14px' }}
                    onClick={onStartDrawing}
                  >
                    <PenTool size={13} />
                    <span>{t(lang, 'startDrawing')}</span>
                  </button>
                )}
              </div>
            )
          )}

          {contributorsFeed.loading && contributorsFeed.items.length === 0 ? (
            <div className="lab-panel" style={{ padding: '28px', textAlign: 'center', color: 'var(--ink-muted)' }}>
              {t(lang, 'loading')}
            </div>
          ) : contributorsFeed.error && contributorsFeed.items.length === 0 ? (
            <div className="lab-panel" style={{ padding: '28px 20px', textAlign: 'center' }}>
              <button type="button" className="btn-ghost" onClick={contributorsFeed.retryInitial}>
                {t(lang, 'retry')}
              </button>
            </div>
          ) : (
            <>
              <section className="contributor-rank-list" aria-label={t(lang, 'navContributors')}>
                {contributorsFeed.items.map((c) => {
                  const isMe = Boolean(currentOwnerId && c.id === currentOwnerId);
                  return (
                    <a
                      key={c.id}
                      href={`/contributors?contributor=${encodeURIComponent(c.id)}`}
                      className={`contributor-rank-row ${isMe ? 'is-me' : ''}`}
                      onClick={(e) => { if (isPlainLeftClick(e)) { e.preventDefault(); handleOpenContributor(c); } }}
                    >
                      <div className="contributor-rank-left">
                        <span className="contributor-rank-num">#{c.rank.toLocaleString()}</span>
                        <span className="contributor-rank-flag">{REGION_FLAG_MAP[c.region] || '🌐'}</span>
                        <span className="contributor-rank-name">{contributorLabel(c)}</span>
                        {isMe && <span className="you-badge">{t(lang, 'youBadge')}</span>}
                      </div>
                      <div className="contributor-rank-right">
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: '12.5px', color: 'var(--ink)' }}>
                          <strong>{c.drawingCount.toLocaleString()}</strong> {t(lang, 'drawings')}
                        </span>
                        {c.updatedAt && (
                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: '11.5px', color: 'var(--ink-muted)' }}>
                            {formatRelativeTime(c.updatedAt, lang, nowMs)}
                          </span>
                        )}
                        <ChevronRight size={15} style={{ color: 'var(--ink-muted)', flexShrink: 0 }} />
                      </div>
                    </a>
                  );
                })}
              </section>
              <InfiniteSentinel
                hasMore={contributorsFeed.hasMore}
                loading={contributorsFeed.loadingMore}
                error={contributorsFeed.loadMoreError}
                onLoadMore={contributorsFeed.loadMore}
                label={
                  totalRankedDisplay > contributorsFeed.items.length
                    ? `${t(lang, 'loadMore')} (${contributorsFeed.items.length.toLocaleString()} / ${totalRankedDisplay.toLocaleString()})`
                    : t(lang, 'loadMore')
                }
                loadingLabel={t(lang, 'loading')}
                retryLabel={t(lang, 'retry')}
                depsKey={contributorsFeed.cursor || contributorsFeed.items.length}
              />
            </>
          )}
        </>
      )}

      {view === 'contributors' && selectedContributor && (
        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', marginBottom: '16px' }}>
            <button type="button" className="btn-ghost" id="back-to-contributors-btn" onClick={() => { setSelectedContributor(null); onSelectContributorId?.(null); }}>
              <ArrowLeft size={14} />
              <span>{t(lang, 'backToContributors')}</span>
            </button>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, maxWidth: '100%' }}>
              {selectedContributor.rank && (
                <span className="contributor-rank-num" style={{ minWidth: 'auto' }}>#{selectedContributor.rank.toLocaleString()}</span>
              )}
              <span className="contributor-rank-flag">{REGION_FLAG_MAP[selectedContributor.region] || '🌐'}</span>
              <strong style={{ fontSize: '15px', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{contributorLabel(selectedContributor)}</strong>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: '12.5px', color: 'var(--ink-soft)', flexShrink: 0 }}>
                {(selectedContributor.drawingCount || 0).toLocaleString()} {t(lang, 'drawings')}
              </span>
            </div>
          </div>
          {contributorRunsFeed.loading ? (
            <div className="lab-panel" style={{ padding: '28px', textAlign: 'center', color: 'var(--ink-muted)' }}>
              {t(lang, 'loading')}
            </div>
          ) : contributorRunsFeed.error ? (
            <div className="lab-panel" style={{ padding: '28px 20px', textAlign: 'center', color: 'var(--ink-muted)', fontSize: '13px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px' }}>
              <button type="button" className="btn-ghost" onClick={contributorRunsFeed.retryInitial}>
                {t(lang, 'retry')}
              </button>
            </div>
          ) : contributorRunsFeed.items.length > 0 ? (
            <>
              <section className="runs-feed">
                {contributorRunsFeed.items.map((run) => (
                  <RunCard key={run.id} run={run} lang={lang} nowMs={nowMs} onOpenGlyph={onOpenGlyph} onReplayRun={onReplayRun} />
                ))}
              </section>
              <InfiniteSentinel
                hasMore={contributorRunsFeed.hasMore}
                loading={contributorRunsFeed.loadingMore}
                error={contributorRunsFeed.loadMoreError}
                onLoadMore={contributorRunsFeed.loadMore}
                label={t(lang, 'loadMore')}
                loadingLabel={t(lang, 'loading')}
                retryLabel={t(lang, 'retry')}
                depsKey={contributorRunsFeed.cursor || contributorRunsFeed.items.length}
              />
            </>
          ) : (
            <div className="lab-panel" style={{ padding: '28px 20px', textAlign: 'center', color: 'var(--ink-muted)', fontSize: '13px' }}>
              {t(lang, 'noSavedRunsForHand')}
            </div>
          )}
        </div>
      )}
    </main>
  );
}
