import React, { useEffect, useRef, useState } from 'react';
import { PenTool, Search, X, ChevronDown } from 'lucide-react';
import { CATALOG_BY_ID, GROUPS, REGION_OPTIONS } from '../../shared/catalog.js';
import { t } from '../../shared/i18n.js';
import GlyphSvg from './GlyphSvg.jsx';

const SPECIMEN_IDS = ['U+611B', 'U+5FC5', 'U+6C34', 'U+6C38'];
const SHORT_TAB_EN = { cn: 'CN', jp: 'JP', kr: 'KR', tw: 'TW', hk: 'HK' };
const REGION_FLAG_MAP = Object.fromEntries(REGION_OPTIONS.map((r) => [r.id, r.flags]));

export default function SpecimenHero({
  lang,
  atlas,
  stats,
  activeGroup,
  onSelectGroup,
  searchQuery,
  onSearchChange,
  onStartDrawing,
  onOpenLetter,
  onOpenHistory,
  onOpenGlyph,
}) {
  const [specimenId, setSpecimenId] = useState('U+611B');
  const [replayNonce, setReplayNonce] = useState(0);
  const [regionsOpen, setRegionsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(Boolean(searchQuery));
  const searchInputRef = useRef(null);

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  const specMeta = CATALOG_BY_ID[specimenId] || CATALOG_BY_ID['U+611B'];
  const specEntry = atlas[specimenId];
  const specStrokes = specEntry?.s || [];
  const specCount = specEntry?.n || 0;

  return (
    <>
      <section className="specimen-section" aria-label={t(lang, 'brand')}>
        <div className="ex-container">
          <article className="specimen-card">
            <div className="specimen-plate">
              <button
                type="button"
                className="plate-canvas"
                onClick={() => setReplayNonce((n) => n + 1)}
                title={t(lang, 'replayRun')}
                aria-label={`${specMeta?.char || '愛'} ${t(lang, 'replayRun')}`}
              >
                {specStrokes.length > 0 ? (
                  <GlyphSvg
                    key={`${specimenId}-${replayNonce}`}
                    strokes={specStrokes}
                    order={specEntry?.o}
                    strokeWidth={36}
                    colorByOrder
                    animateWave
                    showGrid="tian"
                  />
                ) : (
                  <span className="plate-ghost-char">{specMeta?.char || '愛'}</span>
                )}
              </button>

              <div className="plate-side-meta">
                <button
                  type="button"
                  className="plate-tag-btn"
                  onClick={() => specMeta && onOpenGlyph(specMeta)}
                >
                  <span>{specimenId}</span>
                  {specStrokes.length > 0 && <span>{t(lang, 'strokesUnit', { n: specStrokes.length })}</span>}
                  {specCount > 0 && <span>{specCount.toLocaleString()}</span>}
                </button>
                <h1 className="plate-mobile-title">{t(lang, 'brandNative')}</h1>
                <div className="specimen-switcher" role="group" aria-label="Specimen selector">
                  {SPECIMEN_IDS.map((id) => {
                    const m = CATALOG_BY_ID[id];
                    if (!m) return null;
                    return (
                      <button
                        key={id}
                        type="button"
                        className={`spec-char-btn ${id === specimenId ? 'active' : ''}`}
                        onClick={() => {
                          setSpecimenId(id);
                          setReplayNonce((n) => n + 1);
                        }}
                      >
                        {m.char}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="specimen-copy">
              <div className="specimen-headline-block">
                <div className="copy-eyebrow">{t(lang, 'eyebrowLiving')}</div>
                <h1 className="copy-h1">{t(lang, 'brandNative')}</h1>
                <div className="copy-brand-pair">{t(lang, 'brand')}</div>
              </div>

              <div className="copy-actions">
                <button
                  type="button"
                  className="cta-pill ex-cta"
                  id="start-drawing-cta"
                  onClick={onStartDrawing}
                >
                  <PenTool size={16} />
                  <span>{t(lang, 'startDrawing')}</span>
                </button>
                <button
                  type="button"
                  className="ex-link-secondary"
                  id="hero-letter-cta"
                  onClick={onOpenLetter}
                >
                  <span>{t(lang, 'navLetter')}</span>
                  <span aria-hidden="true">→</span>
                </button>
              </div>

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
          </article>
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
                onClick={() => setSearchOpen(true)}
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
