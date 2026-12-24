import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { X, PenTool, Search } from 'lucide-react';
import {
  CATALOG,
  CATALOG_BY_ID,
  GROUPS,
  REGION_OPTIONS,
  getCatalogByGroup,
  rankCatalogForView,
} from '../shared/catalog.js';
import { detectInitialLanguage, t } from '../shared/i18n.js';
import { ORIGIN_BY_ID, decodeReplayPayload } from './utils/shareSession.js';
import { decodeLetterPayload } from './utils/letterShare.js';
import Header from './components/Header.jsx';
import GlyphSvg from './components/GlyphSvg.jsx';
import DrawStudioModal from './components/DrawStudioModal.jsx';
import DrawingSessionModal from './components/DrawingSessionModal.jsx';
import HistoryViews from './components/HistoryViews.jsx';
import LetterView from './components/LetterView.jsx';

const REGION_FLAG_MAP = {
  ...Object.fromEntries(REGION_OPTIONS.map((r) => [r.id, r.flags])),
  tw_hk: '🇹🇼',
};

function shortRomanization(reading) {
  if (!reading) return '';
  return reading.split('/')[0].trim();
}

function getOrCreateAnonId() {
  if (typeof window === 'undefined') return 'guest_ssr';
  try {
    let id = window.localStorage.getItem('sinosphere_anon_id');
    if (!id || id.length < 6) {
      id = `g_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      window.localStorage.setItem('sinosphere_anon_id', id);
    }
    return id;
  } catch {
    return `g_${Math.random().toString(36).slice(2, 12)}`;
  }
}

function loadStoredNickname() {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem('sinosphere_nickname') || '';
  } catch {
    return '';
  }
}

export default function App() {
  const [sharedLetter, setSharedLetter] = useState(() => {
    if (typeof window === 'undefined') return null;
    return window.location.hash.startsWith('#letter=')
      ? decodeLetterPayload(window.location.hash)
      : null;
  });
  const [view, setView] = useState(() =>
    typeof window !== 'undefined' && window.location.hash.startsWith('#letter=') ? 'letter' : 'matrix'
  );
  const [lang, setLang] = useState(() => detectInitialLanguage());
  const [activeGroup, setActiveGroup] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(180);
  const loadMoreRef = useRef(null);

  const [atlas, setAtlas] = useState({});
  const [stats, setStats] = useState({ totalDrawings: 0, totalContributors: 0 });
  const fetchingAtlasRef = useRef(new Set());

  const [contributorName, setContributorName] = useState(() => loadStoredNickname());
  const [studioGlyph, setStudioGlyph] = useState(null);

  const [sessionOpen, setSessionOpen] = useState(false);
  const [selectedOrigin, setSelectedOrigin] = useState(null);
  const [sharedReplay, setSharedReplay] = useState(() => {
    if (typeof window === 'undefined') return null;
    return window.location.hash.startsWith('#replay=')
      ? decodeReplayPayload(window.location.hash)
      : null;
  });

  const [notesGlyphData, setNotesGlyphData] = useState(null);

  const [qrUrl, setQrUrl] = useState('');
  const [qrDismissed, setQrDismissed] = useState(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.sessionStorage.getItem('sinosphere_qr_dismissed') === '1';
    } catch {
      return false;
    }
  });
  const currentOwnerId = useMemo(() => `anon_${getOrCreateAnonId()}`, []);

  const handleDismissQr = useCallback(() => {
    setQrDismissed(true);
    try {
      window.sessionStorage.setItem('sinosphere_qr_dismissed', '1');
    } catch {
      // ignore storage restrictions
    }
  }, []);

  // Sync <html lang="..."> and <title> whenever language changes
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = lang;
      document.title =
        lang === 'en'
          ? `${t(lang, 'brand')} · ${t(lang, 'brandNative')}`
          : `${t(lang, 'brandNative')} · ${t(lang, 'brand')}`;
    }
  }, [lang]);

  const handleChangeLang = useCallback((nextLang) => {
    setLang(nextLang);
    try {
      window.localStorage.setItem('sinosphere_lang', nextLang);
    } catch {
      // ignore storage restrictions
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onHashChange = () => {
      if (window.location.hash.startsWith('#replay=')) {
        const parsed = decodeReplayPayload(window.location.hash);
        if (parsed) setSharedReplay(parsed);
      } else if (window.location.hash.startsWith('#letter=')) {
        const parsed = decodeLetterPayload(window.location.hash);
        if (parsed) {
          setSharedLetter(parsed);
          setView('letter');
        }
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    QRCode.toDataURL(window.location.origin, {
      margin: 2,
      width: 240,
      color: { dark: '#161614', light: '#ffffff' },
    })
      .then(setQrUrl)
      .catch(() => {});
  }, []);

  const showDesktopQr = Boolean(
    qrUrl && !qrDismissed && view === 'matrix' && !studioGlyph && !sessionOpen && !sharedReplay
  );

  useEffect(() => {
    if (!showDesktopQr) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') handleDismissQr();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showDesktopQr, handleDismissQr]);

  const refreshBootstrap = useCallback(() => {
    fetch('/api/bootstrap')
      .then((r) => r.json())
      .then((data) => {
        if (!data.ok) return;
        setAtlas((prev) => {
          const next = { ...prev };
          if (data.counts && typeof data.counts === 'object') {
            for (const [id, n] of Object.entries(data.counts)) {
              next[id] = next[id] ? { ...next[id], n } : { n };
            }
          }
          if (data.atlas && typeof data.atlas === 'object') {
            for (const [id, entry] of Object.entries(data.atlas)) {
              next[id] = entry;
            }
          }
          return next;
        });
        if (data.stats) setStats(data.stats);
      })
      .catch((err) => console.error('Bootstrap fetch error:', err));
  }, []);

  useEffect(() => {
    let lastFetchedAt = Date.now();
    refreshBootstrap();
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetchedAt > 90000) {
        lastFetchedAt = Date.now();
        refreshBootstrap();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refreshBootstrap]);

  useEffect(() => {
    if (view !== 'notes') return;
    let cancelled = false;
    fetch(`/api/glyphs/${encodeURIComponent('U+611B')}`)
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled && data.ok) setNotesGlyphData(data.glyph);
      })
      .catch((err) => console.error(err));
    return () => {
      cancelled = true;
    };
  }, [view]);

  const handleSaveContributorName = useCallback(
    async (newName) => {
      const clean = String(newName || '').trim().slice(0, 32);
      setContributorName(clean);
      try {
        window.localStorage.setItem('sinosphere_nickname', clean);
      } catch {
        // ignore storage restrictions
      }
      if (!clean) return;
      try {
        await fetch('/api/contributor-name', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ anonId: getOrCreateAnonId(), displayName: clean }),
        });
        refreshBootstrap();
      } catch {
        // non-blocking
      }
    },
    [refreshBootstrap]
  );

  const handleSubmitDrawing = useCallback(
    async ({ glyphId, strokes, region, sessionId }) => {
      const response = await fetch('/api/drawings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          glyphId,
          strokes,
          region,
          sessionId: sessionId || undefined,
          anonId: getOrCreateAnonId(),
          displayName: contributorName.trim() || undefined,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        return { ok: false, error: data.error || 'Drawing could not be saved.' };
      }

      if (data.atlasEntry) {
        setAtlas((prev) => ({ ...prev, [glyphId]: data.atlasEntry }));
      }
      if (data.stats) {
        setStats((prev) => ({ ...prev, ...data.stats }));
      }
      return data;
    },
    [contributorName]
  );

  const filteredCatalog = useMemo(() => {
    const base = getCatalogByGroup(activeGroup);
    const q = searchQuery.trim().toLowerCase();
    const matched = !q
      ? base
      : base.filter(
          (g) =>
            g.char.includes(q) ||
            (g.reading && g.reading.toLowerCase().includes(q)) ||
            (g.meaning && g.meaning.toLowerCase().includes(q))
        );
    return rankCatalogForView(matched, activeGroup, atlas);
  }, [activeGroup, searchQuery, atlas]);

  useEffect(() => {
    setVisibleLimit(180);
  }, [activeGroup, searchQuery]);

  useEffect(() => {
    if (view !== 'matrix') return undefined;
    const node = loadMoreRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return undefined;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisibleLimit((prev) => Math.min(filteredCatalog.length, prev + 180));
        }
      },
      { rootMargin: '600px' }
    );
    obs.observe(node);
    return () => obs.disconnect();
  }, [view, filteredCatalog.length]);

  const visibleCatalog = useMemo(
    () => filteredCatalog.slice(0, visibleLimit),
    [filteredCatalog, visibleLimit]
  );

  const ensureGlyphsLoaded = useCallback(
    (glyphIds) => {
      const missing = [];
      for (const id of glyphIds || []) {
        const entry = atlas[id];
        if ((!entry || !entry.s) && !fetchingAtlasRef.current.has(id)) {
          missing.push(id);
          if (missing.length >= 180) break;
        }
      }
      if (missing.length === 0) return;
      for (const id of missing) fetchingAtlasRef.current.add(id);
      fetch(`/api/atlas?ids=${encodeURIComponent(missing.join(','))}`)
        .then((r) => r.json())
        .then((data) => {
          if (!data.ok || !data.atlas) return;
          setAtlas((prev) => ({ ...prev, ...data.atlas }));
        })
        .catch(() => {})
        .finally(() => {
          for (const id of missing) fetchingAtlasRef.current.delete(id);
        });
    },
    [atlas]
  );

  useEffect(() => {
    if (view !== 'matrix') return undefined;
    const missing = [];
    for (const g of visibleCatalog) {
      const entry = atlas[g.id];
      if (entry && entry.n > 0 && !entry.s && !fetchingAtlasRef.current.has(g.id)) {
        missing.push(g.id);
        if (missing.length >= 180) break;
      }
    }
    if (missing.length > 0) ensureGlyphsLoaded(missing);
    return undefined;
  }, [view, visibleCatalog, atlas, ensureGlyphsLoaded]);

  const handleStartDrawing = useCallback(() => {
    setSharedReplay(null);
    setSessionOpen(true);
  }, []);

  const handleOpenGlyph = useCallback((meta) => {
    setStudioGlyph(meta);
  }, []);

  const handleReplayRun = useCallback((run) => {
    const replayItems = (run.items || [])
      .filter((it) => Array.isArray(it.strokes) && it.strokes.length > 0 && CATALOG_BY_ID[it.glyphId])
      .map((it) => ({
        glyphId: it.glyphId,
        meta: CATALOG_BY_ID[it.glyphId],
        strokes: it.strokes,
      }));
    if (replayItems.length === 0) return;
    const originKey = ORIGIN_BY_ID[run.region] ? run.region : 'other';
    setSharedReplay({
      originId: originKey,
      origin: ORIGIN_BY_ID[originKey],
      nickname: run.contributorName || '',
      items: replayItems,
    });
  }, []);

  const renderGlyphGrid = (list, atlasMap, isAnimatedWave = false) => (
    <div className="matrix-grid" aria-label="Sinosphere character matrix">
      {list.map((g, idx) => {
        const entry = atlasMap[g.id];
        const count = entry?.n || 0;
        const hasStrokes = Boolean(entry && entry.s && entry.s.length > 0);
        return (
          <button
            key={g.id}
            type="button"
            className={`matrix-cell ${count > 0 ? 'is-drawn' : ''}`}
            title={`${g.char} ${g.flags}`}
            onClick={() => handleOpenGlyph(g)}
          >
            <div className="cell-flags-top">
              <span className="cell-flags">{g.flags}</span>
            </div>

            <div className="cell-glyph-wrap">
              {hasStrokes ? (
                <GlyphSvg
                  strokes={entry.s}
                  order={entry.o}
                  strokeWidth={36}
                  animateWave={isAnimatedWave && idx < 42}
                  waveOffsetSec={(idx % 12) * 0.08}
                />
              ) : (
                <span className="cell-ghost-char">{g.char}</span>
              )}
            </div>

            <div className="cell-count-bottom" title={count > 0 ? `${count} ${t(lang, 'drawings')}` : undefined}>
              {count > 0 ? count.toLocaleString() : '\u00a0'}
            </div>
          </button>
        );
      })}
    </div>
  );

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <Header
        view={view}
        onNavigate={setView}
        lang={lang}
        onChangeLang={handleChangeLang}
        totalDrawings={stats.totalDrawings}
      />

      {/* VIEW 1: HOMEPAGE (MATRIX) */}
      {view === 'matrix' && (
        <main style={{ flex: 1 }}>
          <section className="home-hero" aria-label={t(lang, 'startDrawing')}>
            <button
              type="button"
              className="btn-start-drawing"
              id="start-drawing-cta"
              onClick={handleStartDrawing}
            >
              <PenTool size={18} />
              <span>{t(lang, 'startDrawing')}</span>
            </button>

            {(stats.totalContributors > 0 || stats.regionContributors) && (
              <button
                type="button"
                className="engagement-strip"
                id="homepage-engagement-strip"
                onClick={() => setView('history')}
              >
                <span className="engagement-total">
                  {t(lang, 'peopleUnit', { n: (stats.totalContributors || 0).toLocaleString() })}
                </span>
                {stats.onlineNow > 0 && (
                  <span className="online-now-pill" id="homepage-online-now">
                    <span className="online-dot" aria-hidden="true" />
                    <span>{t(lang, 'onlineNow', { n: stats.onlineNow.toLocaleString() })}</span>
                  </span>
                )}
                <span className="engagement-total" id="homepage-char-progress" style={{ fontWeight: 500, color: 'var(--ink-soft)' }}>
                  {t(lang, 'charsProgress', {
                    drawn: (stats.uniqueDrawn || Object.keys(atlas).length).toLocaleString(),
                    total: CATALOG.length.toLocaleString(),
                  })}
                </span>
                {stats.regionContributors && (
                  <span className="engagement-regions">
                    {['cn', 'jp', 'kr', 'tw', 'hk', 'other'].map((rid) => {
                      const cnt = stats.regionContributors[rid] || 0;
                      if (cnt <= 0) return null;
                      return (
                        <span key={rid} className="engagement-region-item" title={t(lang, `region_${rid}`)}>
                          <span>{REGION_FLAG_MAP[rid] || '🌐'}</span>
                          <span>{cnt.toLocaleString()}</span>
                        </span>
                      );
                    })}
                  </span>
                )}
              </button>
            )}

            <div className="group-tabs" role="tablist" aria-label="Filter by region">
              {GROUPS.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  role="tab"
                  aria-selected={activeGroup === g.id}
                  className={`group-tab ${activeGroup === g.id ? 'active' : ''}`}
                  onClick={() => setActiveGroup(g.id)}
                >
                  <span className="tab-flags">{g.flags}</span>
                  <span>{g.id === 'all' ? t(lang, 'allGroups') : t(lang, `region_${g.id}`)}</span>
                </button>
              ))}
              <div className="matrix-search-wrap">
                <Search size={13} className="matrix-search-icon" aria-hidden="true" />
                <input
                  type="search"
                  className="matrix-search-input"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={`${CATALOG.length.toLocaleString()}…`}
                  aria-label="Search characters"
                />
              </div>
            </div>
          </section>

          {renderGlyphGrid(visibleCatalog, atlas, true)}

          {visibleLimit < filteredCatalog.length && (
            <div ref={loadMoreRef} className="matrix-load-more">
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setVisibleLimit((prev) => Math.min(filteredCatalog.length, prev + 240))}
              >
                + {Math.min(240, filteredCatalog.length - visibleLimit).toLocaleString()} / {filteredCatalog.length.toLocaleString()}
              </button>
            </div>
          )}

          {showDesktopQr && (
            <div
              className="qr-center-backdrop"
              id="desktop-qr-banner"
              onClick={handleDismissQr}
              role="dialog"
              aria-modal="false"
              aria-label={t(lang, 'qrHeading')}
            >
              <aside className="qr-center-card" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  id="qr-dismiss-x"
                  className="qr-center-close"
                  aria-label={t(lang, 'close')}
                  onClick={handleDismissQr}
                >
                  <X size={18} />
                </button>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span className="seal-mark" aria-hidden="true">共</span>
                  <h2 className="qr-center-title">{t(lang, 'qrHeading')}</h2>
                </div>
                <div className="qr-code-box">
                  <img src={qrUrl} alt="QR code" />
                </div>
                <p className="qr-center-sub">{t(lang, 'qrSub')}</p>
                <button
                  type="button"
                  id="qr-continue-desktop-btn"
                  className="btn-ghost"
                  style={{ width: '100%', padding: '10px 16px', borderRadius: '999px' }}
                  onClick={handleDismissQr}
                >
                  {t(lang, 'qrContinueDesktop')}
                </button>
              </aside>
            </div>
          )}
        </main>
      )}

      {/* VIEW 2: WRITE A LETTER */}
      {view === 'letter' && (
        <LetterView
          lang={lang}
          atlas={atlas}
          defaultFrom={contributorName}
          initialLetter={sharedLetter}
          onEnsureGlyphs={ensureGlyphsLoaded}
          onOpenGlyph={handleOpenGlyph}
          onStartDrawing={handleStartDrawing}
          onClearInitialLetter={() => {
            setSharedLetter(null);
            if (typeof window !== 'undefined' && window.location.hash.startsWith('#letter=')) {
              window.history.replaceState(null, '', window.location.pathname + window.location.search);
            }
          }}
        />
      )}

      {/* VIEW 3: HISTORY (RECENT RUNS) & TOP CONTRIBUTORS + DRILL-DOWN */}
      {(view === 'history' || view === 'contributors') && (
        <HistoryViews
          view={view}
          onNavigate={setView}
          lang={lang}
          stats={stats}
          currentOwnerId={currentOwnerId}
          onStartDrawing={handleStartDrawing}
          onOpenGlyph={handleOpenGlyph}
          onReplayRun={handleReplayRun}
        />
      )}

      {/* VIEW 3: ABOUT & METHOD */}
      {view === 'notes' && (
        <main className="page-container">
          <div className="manifesto-grid">
            <article className="manifesto-prose">
              <h1 style={{ fontSize: '28px', letterSpacing: '-0.025em', margin: '0 0 12px' }}>
                {t(lang, 'aboutTitle')}
              </h1>
              <p>{t(lang, 'aboutP1')}</p>

              <h2>{t(lang, 'aboutH2Origin')}</h2>
              <p>{t(lang, 'aboutP2')}</p>

              <h2>{t(lang, 'aboutH2Method')}</h2>
              <p>{t(lang, 'aboutP3')}</p>

              <h2>{t(lang, 'aboutH2License')}</h2>
              <p>{t(lang, 'aboutP4')}</p>

              <div style={{ marginTop: '20px', display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={handleStartDrawing}
                >
                  <PenTool size={14} />
                  <span>{t(lang, 'startDrawing')}</span>
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => handleOpenGlyph(CATALOG_BY_ID['U+611B'] || CATALOG[0])}
                >
                  <span>{t(lang, 'inspectAi')}</span>
                </button>
                <a
                  className="btn-ghost"
                  href="https://github.com/evan1liu/sinosphere-sans"
                  target="_blank"
                  rel="noreferrer"
                  style={{ textDecoration: 'none' }}
                >
                  <span>{t(lang, 'viewOnGitHub')}</span>
                </a>
              </div>
            </article>

            <aside className="lab-panel" style={{ position: 'sticky', top: '76px' }}>
              {(() => {
                const aiEntry = atlas['U+611B'];
                const liveStrokes = notesGlyphData?.meanStrokes?.length ? notesGlyphData.meanStrokes : aiEntry?.s || [];
                const liveOrder = notesGlyphData?.consensusOrder?.length ? notesGlyphData.consensusOrder : aiEntry?.o || null;
                const liveCount = notesGlyphData?.drawingCount || aiEntry?.n || 0;
                const liveShare = notesGlyphData?.dominantShare || aiEntry?.sh || 0;
                return (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--ink-muted)', marginBottom: '8px' }}>
                      <span>{t(lang, 'liveSpecimen')}</span>
                      <span style={{ fontSize: '13px', color: 'var(--ink)', letterSpacing: 0 }}>愛 🇯🇵🇹🇼🇭🇰</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleOpenGlyph(CATALOG_BY_ID['U+611B'] || CATALOG[0])}
                      style={{ display: 'block', width: '100%', aspectRatio: '1 / 1', background: '#fdfcf9', border: '1px solid var(--hairline)', borderRadius: '8px', padding: '12px', cursor: 'pointer' }}
                    >
                      {liveStrokes.length > 0 ? (
                        <GlyphSvg
                          strokes={liveStrokes}
                          order={liveOrder}
                          strokeWidth={34}
                          showGrid="tian"
                          colorByOrder
                          showNumbers
                          animateWave
                        />
                      ) : (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', fontSize: '120px', color: 'var(--ink-ghost)' }}>
                          愛
                        </div>
                      )}
                    </button>
                    <p style={{ fontSize: '12.5px', color: 'var(--ink-soft)', marginTop: '10px', lineHeight: 1.5 }}>
                      {liveCount > 0
                        ? t(lang, 'specimenLive', { n: liveCount.toLocaleString(), share: liveShare })
                        : t(lang, 'specimenEmpty')}
                    </p>
                  </>
                );
              })()}
            </aside>
          </div>
        </main>
      )}

      {studioGlyph && (
        <DrawStudioModal
          lang={lang}
          glyphMeta={studioGlyph}
          atlasEntry={atlas[studioGlyph.id]}
          onClose={() => setStudioGlyph(null)}
        />
      )}

      {(sessionOpen || sharedReplay) && (
        <DrawingSessionModal
          lang={lang}
          atlas={atlas}
          contributorName={contributorName}
          onSaveContributorName={handleSaveContributorName}
          selectedOriginId={selectedOrigin?.id || null}
          initialReplay={sharedReplay}
          onSelectOrigin={(choice) => setSelectedOrigin(choice)}
          onSubmitDrawing={handleSubmitDrawing}
          onClose={() => {
            setSessionOpen(false);
            if (sharedReplay) {
              setSharedReplay(null);
              if (typeof window !== 'undefined' && window.location.hash.startsWith('#replay=')) {
                window.history.replaceState(null, '', window.location.pathname + window.location.search);
              }
            }
          }}
        />
      )}
    </div>
  );
}
