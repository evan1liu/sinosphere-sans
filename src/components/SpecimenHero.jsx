import React, { useEffect, useRef, useState } from 'react';
import { PenTool, Search, X, ChevronDown, Check } from 'lucide-react';
import { CATALOG_BY_ID, GROUPS, REGION_OPTIONS } from '../../shared/catalog.js';
import { t } from '../../shared/i18n.js';
import '../dailyShowdown.css';

const SHORT_TAB_EN = { cn: 'CN', jp: 'JP', kr: 'KR', tw: 'TW', hk: 'HK' };
const REGION_FLAG_MAP = Object.fromEntries(REGION_OPTIONS.map((r) => [r.id, r.flags]));

export default function SpecimenHero({
  lang,
  stats,
  recentFeed = [],
  activeGroup,
  onSelectGroup,
  searchQuery,
  onSearchChange,
  onStartDrawing,
  onOpenLetter,
  onOpenHistory,
  onOpenGlyph,
  dailyChallenge = null,
  dailyState = null,
  onOpenDaily,
}) {
  const [regionsOpen, setRegionsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(Boolean(searchQuery));
  const searchInputRef = useRef(null);
  const focusNextOpenRef = useRef(false);

  useEffect(() => {
    if (searchQuery) setSearchOpen(true);
  }, [searchQuery]);

  useEffect(() => {
    if (searchOpen && focusNextOpenRef.current) {
      focusNextOpenRef.current = false;
      searchInputRef.current?.focus();
    }
  }, [searchOpen]);

  return (
    <>
      <section className="atelier-wrap" aria-label={t(lang, 'startDrawing')}>
        <div className="ex-container">
          <div className="studio-card">
            <div className="studio-actions">
              <button
                type="button"
                className="cta-pill p2-cta-draw"
                id="start-drawing-cta"
                onClick={onStartDrawing}
              >
                <PenTool size={16} />
                <span>{t(lang, 'startDrawing')}</span>
              </button>
              <button
                type="button"
                className="ex-link-secondary p2-cta-letter"
                id="hero-letter-cta"
                onClick={onOpenLetter}
              >
                <span>{t(lang, 'navLetter')}</span>
                <span aria-hidden="true">→</span>
              </button>
            </div>

            {dailyChallenge && onOpenDaily && (() => {
              const done = Boolean(dailyState?.todayDate === dailyChallenge.dateKey && dailyState?.todayResult);
              const streak = dailyState?.streak || 0;
              const matchedFlags = (dailyState?.todayResult?.scoreResult?.matchedRegions || []).map((r) => r.flag).join('');
              return (
                <button type="button" id="daily-entry-strip" className={`daily-entry-strip ${done ? 'is-done' : ''}`} onClick={onOpenDaily}>
                  <span className="daily-entry-left">
                    <span className={`daily-char-chip ${done ? 'is-done' : ''}`}>
                      {done && <Check size={12} className="daily-char-check" />}
                      <span>{dailyChallenge.char}</span>
                    </span>
                    <span className="daily-entry-meta">
                      {done ? (
                        <span className="daily-entry-text">{matchedFlags ? `${matchedFlags} ${t(lang, 'dailyMatch')}` : `#${dailyChallenge.dayNumber} · ${t(lang, 'dailyDone')}`}</span>
                      ) : (
                        <>
                          <span className="daily-entry-day">#{dailyChallenge.dayNumber}</span>
                          <span className="daily-entry-sep" aria-hidden="true">·</span>
                          <span className="daily-entry-text">{t(lang, 'dailyTitle')}</span>
                        </>
                      )}
                      {streak >= 2 && (
                        <>
                          <span className="daily-entry-sep" aria-hidden="true">·</span>
                          <span className="daily-streak-pill">🔥{streak}</span>
                        </>
                      )}
                    </span>
                  </span>
                  <span className={`daily-entry-cta ${done ? 'is-share' : ''}`}>
                    {done ? t(lang, 'dailyShare') : `${t(lang, 'dailyDraw')} →`}
                  </span>
                </button>
              );
            })()}

            {recentFeed.length > 0 && (
              <div className="live-feed-strip" id="live-atelier-strip" aria-label={t(lang, 'writingNow')}>
                <span className="live-feed-label">
                  <span className="online-dot" aria-hidden="true" />
                  <span>{t(lang, 'writingNow')}</span>
                </span>
                <div className="live-feed-rail">
                  {recentFeed.map((item, idx) => {
                    const meta = CATALOG_BY_ID[item.glyphId];
                    const flag = REGION_FLAG_MAP[item.region] || '🌐';
                    return (
                      <button
                        key={item.id || `${item.glyphId}-${idx}`}
                        type="button"
                        className={`live-hand-pill ${idx === 0 ? 'is-fresh' : ''}`}
                        onClick={() => meta && onOpenGlyph(meta)}
                      >
                        <span>{flag}</span>
                        <span>{t(lang, 'justDrew', { char: item.char || meta?.char || '' })}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div>
              <div
                className="hairline-stats"
                id="homepage-engagement-strip"
                role="button"
                tabIndex={0}
                aria-expanded={regionsOpen}
                onClick={() => setRegionsOpen((o) => !o)}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && setRegionsOpen((o) => !o)}
              >
                <div className="hs-group">
                  <span className="hs-item">
                    <strong>{(stats.totalDrawings || 0).toLocaleString()}</strong>
                    <span>{t(lang, 'drawings')}</span>
                  </span>
                  <span className="hs-item">
                    <strong>{(stats.totalContributors || 0).toLocaleString()}</strong>
                    <span>{t(lang, 'peopleUnit', { n: '' }).trim()}</span>
                  </span>
                  {stats.onlineNow > 0 && (
                    <span className="hs-item hs-live" id="homepage-online-now" title={t(lang, 'onlineNow', { n: stats.onlineNow })}>
                      <span className="online-dot" aria-hidden="true" />
                      <strong>{stats.onlineNow.toLocaleString()}</strong>
                    </span>
                  )}
                </div>
                <span className={`hs-regions-toggle ${regionsOpen ? 'open' : ''}`}>
                  <span>{t(lang, 'regionsToggle')}</span>
                  <ChevronDown size={13} />
                </span>
              </div>

              {regionsOpen && stats.regionContributors && (
                <div className="region-legend-strip">
                  {['cn', 'jp', 'kr', 'tw', 'hk', 'other'].map((rid) => {
                    const cnt = stats.regionContributors[rid] || 0;
                    if (cnt <= 0) return null;
                    return (
                      <button
                        key={rid}
                        type="button"
                        className="region-legend-item"
                        onClick={onOpenHistory}
                      >
                        <span>{REGION_FLAG_MAP[rid] || '🌐'}</span>
                        <span>{t(lang, `region_${rid}`)}</span>
                        <strong>{cnt.toLocaleString()}</strong>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      <div className="ex-tabs-bar">
        <div className="ex-container ex-tabs-inner">
          <div className="ex-tab-list" role="tablist" aria-label="Filter by region">
            {GROUPS.map((g) => (
              <button
                key={g.id}
                type="button"
                role="tab"
                aria-selected={activeGroup === g.id}
                className={`ex-tab ${activeGroup === g.id ? 'active' : ''}`}
                onClick={() => onSelectGroup(g.id)}
              >
                {g.id === 'all' ? (
                  <span>{t(lang, 'allGroups')}</span>
                ) : (
                  <>
                    <span className="ex-tab-flag">{g.flags}</span>
                    <span>{lang === 'en' ? SHORT_TAB_EN[g.id] || g.id : t(lang, `region_${g.id}`)}</span>
                  </>
                )}
              </button>
            ))}
          </div>

          <div className="ex-search-slot">
            {searchOpen ? (
              <div className="ex-search-inline">
                <Search size={14} className="ex-search-ic" aria-hidden="true" />
                <input
                  ref={searchInputRef}
                  type="search"
                  value={searchQuery}
                  onChange={(e) => onSearchChange(e.target.value)}
                  placeholder={`${t(lang, 'allGroups')}…`}
                  aria-label="Search characters"
                />
                <button
                  type="button"
                  className="ex-search-clear"
                  aria-label={t(lang, 'close')}
                  onClick={() => {
                    onSearchChange('');
                    setSearchOpen(false);
                  }}
                >
                  <X size={14} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="icon-btn"
                id="ex-search-trigger"
                aria-label="Search characters"
                onClick={() => {
                  focusNextOpenRef.current = true;
                  setSearchOpen(true);
                }}
              >
                <Search size={16} />
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
