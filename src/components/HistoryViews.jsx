import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, ChevronRight, Link2, Check, PenTool } from 'lucide-react';
import { t } from '../../shared/i18n.js';
import { ORIGIN_BY_ID } from '../utils/shareSession.js';
import { buildSyncUrl } from '../utils/identity.js';
import RunCard, { REGION_FLAG_MAP, formatRelativeTime } from './RunCard.jsx';
import '../history.css';

export default function HistoryViews({
  view, onNavigate, onBack, lang, stats, currentOwnerId,
  selectedContributorId = null, onSelectContributorId,
  onAdoptAnonId, onStartDrawing, onOpenGlyph, onReplayRun,
}) {
  const [recentRuns, setRecentRuns] = useState([]);
  const [topContributors, setTopContributors] = useState([]);
  const [myRank, setMyRank] = useState(null);
  const [syncCopied, setSyncCopied] = useState(false);
  const [selectedContributor, setSelectedContributor] = useState(null);
  const [contributorRuns, setContributorRuns] = useState([]);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [runsFailed, setRunsFailed] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const tick = setInterval(() => setNowMs(Date.now()), 15000);
    return () => clearInterval(tick);
  }, []);

  const loadContributorRuns = useCallback((ownerId, initialMeta = null) => {
    if (!ownerId) return;
    setSelectedContributor((prev) => initialMeta ? { ...initialMeta } : prev?.id === ownerId ? prev : { id: ownerId, region: 'other', drawingCount: 0 });
    setContributorRuns([]);
    setRunsFailed(false);
    setLoadingRuns(true);
    fetch(`/api/contributors/${encodeURIComponent(ownerId)}`)
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((data) => {
        if (data.ok) {
          if (data.contributor) setSelectedContributor((prev) => ({ ...prev, ...data.contributor }));
          setContributorRuns(Array.isArray(data.runs) ? data.runs : []);
          setNowMs(Date.now());
        } else setRunsFailed(true);
      })
      .catch(() => setRunsFailed(true))
      .finally(() => setLoadingRuns(false));
  }, []);

  useEffect(() => {
    if (view !== 'contributors' || !selectedContributorId) { setSelectedContributor(null); return; }
    loadContributorRuns(selectedContributorId);
  }, [view, selectedContributorId, loadContributorRuns]);

  useEffect(() => {
    if (view !== 'history') return undefined;
    let cancelled = false;
    fetch('/api/history')
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled && data.ok && Array.isArray(data.runs)) {
          setRecentRuns(data.runs);
          setNowMs(Date.now());
        }
      })
      .catch((err) => console.error(err));
    return () => { cancelled = true; };
  }, [view]);

  useEffect(() => {
    if (view !== 'contributors') return undefined;
    let cancelled = false;
    fetch('/api/contributors')
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled && data.ok && Array.isArray(data.contributors)) {
          setTopContributors(data.contributors);
          setNowMs(Date.now());
        }
      })
      .catch((err) => console.error(err));
    if (currentOwnerId) {
      fetch(`/api/rank?ownerId=${encodeURIComponent(currentOwnerId)}`, { credentials: 'same-origin' })
        .then((r) => r.json())
        .then((data) => {
          if (!cancelled && data.ok) {
            setMyRank(data);
            if (data.resolvedAnonId && onAdoptAnonId) onAdoptAnonId(data.resolvedAnonId);
          }
        })
        .catch(() => {});
    }
    return () => { cancelled = true; };
  }, [view, currentOwnerId, stats.totalDrawings, onAdoptAnonId]);

  const handleOpenContributor = useCallback((c) => {
    if (!c?.id) return;
    if (onSelectContributorId) { setSelectedContributor(c); onSelectContributorId(c.id); return; }
    if (view !== 'contributors') onNavigate('contributors');
    loadContributorRuns(c.id, c);
  }, [view, onNavigate, onSelectContributorId, loadContributorRuns]);

  const contributorLabel = (c) => {
    const rKey = ORIGIN_BY_ID[c.region] ? c.region : 'other';
    return c.displayName || t(lang, `region_${rKey}`);
  };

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
          {recentRuns.length > 0 ? (
            <section className="runs-feed" aria-label={t(lang, 'recentDrawings')}>
              {recentRuns.map((run) => (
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
                          total: (myRank.totalRanked || stats.totalContributors || myRank.rank).toLocaleString(),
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
                      total: (myRank.totalRanked || stats.totalContributors || 0).toLocaleString(),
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

          <section className="contributor-rank-list" aria-label={t(lang, 'navContributors')}>
            {topContributors.map((c) => {
              const isMe = Boolean(currentOwnerId && c.id === currentOwnerId);
              return (
                <button
                  key={c.id}
                  type="button"
                  className={`contributor-rank-row ${isMe ? 'is-me' : ''}`}
                  onClick={() => handleOpenContributor(c)}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                    <span className="contributor-rank-num">#{c.rank}</span>
                    <span style={{ fontSize: '18px', lineHeight: 1 }}>{REGION_FLAG_MAP[c.region] || '🌐'}</span>
                    <span style={{ fontWeight: 600, fontSize: '14px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {contributorLabel(c)}
                    </span>
                    {isMe && <span className="you-badge">{t(lang, 'youBadge')}</span>}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexShrink: 0 }}>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: '12.5px', color: 'var(--ink)' }}>
                      <strong>{c.drawingCount.toLocaleString()}</strong> {t(lang, 'drawings')}
                    </span>
                    {c.updatedAt && (
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: '11.5px', color: 'var(--ink-muted)' }}>
                        {formatRelativeTime(c.updatedAt, lang, nowMs)}
                      </span>
                    )}
                    <ChevronRight size={15} style={{ color: 'var(--ink-muted)' }} />
                  </div>
                </button>
              );
            })}
          </section>
        </>
      )}

      {view === 'contributors' && selectedContributor && (
        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', marginBottom: '16px' }}>
            <button type="button" className="btn-ghost" id="back-to-contributors-btn" onClick={() => { setSelectedContributor(null); onSelectContributorId?.(null); }}>
              <ArrowLeft size={14} />
              <span>{t(lang, 'backToContributors')}</span>
            </button>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              {selectedContributor.rank && (
                <span className="contributor-rank-num" style={{ minWidth: 'auto' }}>#{selectedContributor.rank}</span>
              )}
              <span style={{ fontSize: '18px', lineHeight: 1 }}>{REGION_FLAG_MAP[selectedContributor.region] || '🌐'}</span>
              <strong style={{ fontSize: '15px' }}>{contributorLabel(selectedContributor)}</strong>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: '12.5px', color: 'var(--ink-soft)' }}>
                {(selectedContributor.drawingCount || 0).toLocaleString()} {t(lang, 'drawings')}
              </span>
            </div>
          </div>
          {loadingRuns ? (
            <div className="lab-panel" style={{ padding: '28px', textAlign: 'center', color: 'var(--ink-muted)' }}>
              {t(lang, 'loading')}
            </div>
          ) : runsFailed ? (
            <div className="lab-panel" style={{ padding: '28px 20px', textAlign: 'center', color: 'var(--ink-muted)', fontSize: '13px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px' }}>
              <button type="button" className="btn-ghost" onClick={() => loadContributorRuns(selectedContributor.id, selectedContributor)}>
                {t(lang, 'retry')}
              </button>
            </div>
          ) : contributorRuns.length > 0 ? (
            <section className="runs-feed">
              {contributorRuns.map((run) => (
                <RunCard key={run.id} run={run} lang={lang} nowMs={nowMs} onOpenGlyph={onOpenGlyph} onReplayRun={onReplayRun} />
              ))}
            </section>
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
