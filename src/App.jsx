import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { ArrowLeft, Coffee, Download, X, PenTool } from 'lucide-react';
import {
  CATALOG,
  CATALOG_BY_ID,
  TOTAL_CATALOG_COUNT,
  getCatalogByGroup,
  lookupGlyphByChar,
  lookupGlyphById,
  rankCatalogForView,
} from '../shared/catalog.js';
import { detectInitialLanguage, t } from '../shared/i18n.js';
import { ORIGIN_BY_ID, decodeReplayPayload } from './utils/shareSession.js';
import { decodeLetterPayload } from './utils/letterShare.js';
import { adoptAnonId, getAnonIdSync, hydrateAnonId, ownerIdFromAnon } from './utils/identity.js';
import { VIEW_PATHS, charHref, extractCharTokenFromPath, isPlainLeftClick, parseUrlState, syncHistoryUrl } from './utils/urlState.js';
import { getStripeDonationUrl } from '../shared/donations.js';
import { classifyArrivalKind, classifyReferrerBucket } from '../shared/arrivalMetrics.js';
import { initTelemetryListeners, trackEvent } from './utils/telemetry.js';
import Header from './components/Header.jsx';
import MatrixGrid from './components/MatrixGrid.jsx';
import GlyphSvg from './components/GlyphSvg.jsx';
import { STROKE_WIDTH } from '../shared/strokePath.js';
import SpecimenHero from './components/SpecimenHero.jsx';
import DrawStudioModal from './components/DrawStudioModal.jsx';
import DrawingSessionModal from './components/DrawingSessionModal.jsx';
import HistoryViews from './components/HistoryViews.jsx';
import LetterView from './components/LetterView.jsx';
import DonationsView from './components/DonationsView.jsx';

const BOOTSTRAP_CACHE_KEY = 'sinosphere_bootstrap_v1';
const PINNED_SNAPSHOT_IDS = ['U+611B', 'U+6F22', 'U+5B57', 'U+5708', 'U+5171', 'U+66F8'];
const BOOTSTRAP_RETRY_DELAYS_MS = [800, 2000, 4000];
const TRACKED_VIEW_CHANGES = new Set(['donations', 'letter', 'history', 'contributors', 'notes']);

function loadBootstrapSnapshot() {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(BOOTSTRAP_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.stats || typeof parsed.stats !== 'object') return null;
    return {
      stats: parsed.stats,
      recentFeed: Array.isArray(parsed.recentFeed) ? parsed.recentFeed : [],
      atlas: parsed.atlas && typeof parsed.atlas === 'object' ? parsed.atlas : {},
    };
  } catch {
    return null;
  }
}

function saveBootstrapSnapshot(data) {
  if (typeof window === 'undefined' || !data?.stats) return;
  try {
    const srcAtlas = data.atlas && typeof data.atlas === 'object' ? data.atlas : {};
    const pinnedSet = new Set(PINNED_SNAPSHOT_IDS);
    const ranked = Object.entries(srcAtlas)
      .filter(([id, entry]) => !pinnedSet.has(id) && entry && Array.isArray(entry.s) && entry.s.length > 0)
      .sort((a, b) => (b[1].n || 0) - (a[1].n || 0));
    const buildPayload = (limit) => {
      const compactAtlas = {};
      let count = 0;
      for (const id of PINNED_SNAPSHOT_IDS) {
        const entry = srcAtlas[id];
        if (entry && Array.isArray(entry.s) && entry.s.length > 0) {
          compactAtlas[id] = entry;
          count++;
        }
      }
      for (const [id, entry] of ranked) {
        if (count >= limit) break;
        compactAtlas[id] = entry;
        count++;
      }
      return JSON.stringify({
        stats: data.stats,
        recentFeed: Array.isArray(data.recentFeed) ? data.recentFeed.slice(0, 12) : [],
        atlas: compactAtlas,
      });
    };
    let payload = buildPayload(60);
    if (payload.length > 48000) payload = buildPayload(36);
    if (payload.length > 48000) payload = buildPayload(20);
    window.localStorage.setItem(BOOTSTRAP_CACHE_KEY, payload);
  } catch {
    // ignore storage quota or private-mode restrictions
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
  const initialUrlState = useMemo(
    () => (typeof window !== 'undefined' ? parseUrlState(window.location) : { view: 'matrix', letterId: null, legacyHashView: null, glyph: null, region: null, tab: 'all', q: '', contributor: null }),
    []
  );
  const [sharedLetter, setSharedLetter] = useState(() => {
    if (typeof window === 'undefined') return null;
    return window.location.hash.startsWith('#letter=')
      ? decodeLetterPayload(window.location.hash)
      : null;
  });
  const [shortLetterId, setShortLetterId] = useState(() => initialUrlState.letterId);
  const [loadingLetter, setLoadingLetter] = useState(() => Boolean(initialUrlState.letterId));
  const [view, setView] = useState(() => initialUrlState.view);
  const viewRef = useRef(view);
  viewRef.current = view;
  const navDepthRef = useRef(0);
  const modalPushedRef = useRef(false);
  const contributorPushedRef = useRef(false);
  const [lang, setLang] = useState(() => detectInitialLanguage());
  const langRef = useRef(lang);
  langRef.current = lang;
  const [activeGroup, setActiveGroup] = useState(() => initialUrlState.tab);
  const [searchQuery, setSearchQuery] = useState(() => initialUrlState.q);

  const [initialSnapshot] = useState(() => loadBootstrapSnapshot());
  const [atlas, setAtlas] = useState(() => initialSnapshot?.atlas || {});
  const atlasRef = useRef(atlas);
  atlasRef.current = atlas;
  const [rankEpoch, setRankEpoch] = useState(0);
  const [recentFeed, setRecentFeed] = useState(() => initialSnapshot?.recentFeed || []);
  const [liveUpdateNonce, setLiveUpdateNonce] = useState({});
  const [stats, setStats] = useState(() => initialSnapshot?.stats || { totalDrawings: 0, totalContributors: 0 });
  const [bootstrapReady, setBootstrapReady] = useState(() => Boolean(initialSnapshot));
  const [bootstrapLoading, setBootstrapLoading] = useState(() => !initialSnapshot);
  const [downloadingFont, setDownloadingFont] = useState(false);
  const [fontDownloadToast, setFontDownloadToast] = useState(false);
  const fetchingAtlasRef = useRef(new Set());
  const atlasNoStrokesRef = useRef(new Map());
  const prevCountsRef = useRef(null);
  const bootstrapSucceededRef = useRef(false);
  const bootstrapRetryAttemptRef = useRef(0);
  const bootstrapRetryTimerRef = useRef(null);
  const mountedRef = useRef(true);

  const [contributorName, setContributorName] = useState(() => loadStoredNickname());
  const [myDrawingNonce, setMyDrawingNonce] = useState(0);
  const [studioGlyph, setStudioGlyph] = useState(() => initialUrlState.glyph);
  const [studioRegion, setStudioRegion] = useState(() => initialUrlState.region);
  const [selectedContributorId, setSelectedContributorId] = useState(() => initialUrlState.contributor);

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
  const [priorVisit] = useState(() => {
    try { return typeof window !== 'undefined' && Boolean(window.localStorage.getItem('sinosphere_visited') || window.localStorage.getItem('sinosphere_anon_id') || /(?:^|;\s*)ss_uid=/.test(document.cookie || '')); } catch { return false; }
  });
  const [anonId, setAnonId] = useState(() => getAnonIdSync());
  const currentOwnerId = useMemo(() => ownerIdFromAnon(anonId), [anonId]);
  const handleAdoptAnonId = useCallback((nextId) => {
    const clean = adoptAnonId(nextId);
    setAnonId((prev) => (prev === clean ? prev : clean));
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      if (window.sessionStorage.getItem('sinosphere_arrival_logged') === '1') return;
      window.sessionStorage.setItem('sinosphere_arrival_logged', '1');
      window.localStorage.setItem('sinosphere_visited', '1');
      const arrival = classifyArrivalKind(window.location);
      const referrer = classifyReferrerBucket(document.referrer, window.location.hostname, window.location.search);
      fetch('/api/metrics/event', {
        method: 'POST',
        credentials: 'same-origin',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'arrival', arrival, referrer, returning: priorVisit }),
      }).catch(() => {});
    } catch {
      // ignore storage/network restrictions
    }
  }, [priorVisit]);

  useEffect(() => {
    let cancelled = false;
    hydrateAnonId().then((resolved) => {
      if (!cancelled && resolved) setAnonId((prev) => (prev === resolved ? prev : resolved));
    });
    return () => { cancelled = true; };
  }, []);

  const handleDismissQr = useCallback(() => {
    setQrDismissed(true);
    try {
      window.sessionStorage.setItem('sinosphere_qr_dismissed', '1');
    } catch {
      // ignore storage restrictions
    }
  }, []);

  // Seamlessly upgrade legacy #view hashes (and client-only ?char=) to real paths on mount
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (initialUrlState.legacyHashView && !initialUrlState.glyph) {
      syncHistoryUrl({ view: initialUrlState.legacyHashView }, { push: false, state: { view: initialUrlState.legacyHashView } });
    } else if (initialUrlState.glyph && !extractCharTokenFromPath(window.location.pathname)) {
      syncHistoryUrl({ glyph: initialUrlState.glyph, region: initialUrlState.region }, { push: false, state: { bgView: initialUrlState.view, glyphId: initialUrlState.glyph.id } });
    }
  }, [initialUrlState]);

  // Sync <html lang="..."> and <title> whenever language, view, or open character changes
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = lang;
      const base =
        lang === 'en'
          ? `${t(lang, 'brand')} · ${t(lang, 'brandNative')}`
          : `${t(lang, 'brandNative')} · ${t(lang, 'brand')}`;
      const viewKey = { letter: 'navLetter', history: 'navHistory', contributors: 'navContributors', notes: 'navNotes', donations: 'navDonations' }[view];
      document.title = studioGlyph?.char ? `${studioGlyph.char} · ${base}` : viewKey ? `${t(lang, viewKey)} · ${base}` : base;
    }
  }, [lang, studioGlyph, view]);

  const handleChangeLang = useCallback((nextLang) => {
    setLang(nextLang);
    try {
      window.localStorage.setItem('sinosphere_lang', nextLang);
    } catch {
      // ignore storage restrictions
    }
  }, []);

  const navigateView = useCallback((nextView) => {
    if (TRACKED_VIEW_CHANGES.has(nextView)) {
      trackEvent('view_change', { dim: nextView, lang: langRef.current });
    }
    setView(nextView);
    setStudioGlyph(null);
    setStudioRegion(null);
    modalPushedRef.current = false;
    setSelectedContributorId(null);
    contributorPushedRef.current = false;
    if (nextView !== 'letter') { setSharedLetter(null); setShortLetterId(null); }
    const patch = { view: nextView, glyph: null, region: null, contributor: null };
    if (syncHistoryUrl(patch, { push: true, state: { view: nextView } })) navDepthRef.current += 1;
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'instant' });
  }, []);

  const handleGoBack = useCallback(() => {
    if (typeof window !== 'undefined' && navDepthRef.current > 0) {
      navDepthRef.current = Math.max(0, navDepthRef.current - 1);
      window.history.back();
    } else {
      navigateView('matrix');
    }
  }, [navigateView]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const syncFromLocation = () => {
      const h = window.location.hash;
      const u = parseUrlState(window.location);
      setActiveGroup(u.tab);
      setSearchQuery(u.q);
      setStudioGlyph(u.glyph);
      setStudioRegion(u.region);
      if (!u.glyph) modalPushedRef.current = false;
      setSelectedContributorId(u.contributor);
      if (!u.contributor) contributorPushedRef.current = false;
      setSharedReplay(h.startsWith('#replay=') ? decodeReplayPayload(h) || null : null);
      if (u.letterId) { setShortLetterId(u.letterId); setView('letter'); }
      else if (h.startsWith('#letter=')) { setShortLetterId(null); setSharedLetter(decodeLetterPayload(h)); setView('letter'); }
      else {
        setShortLetterId(null);
        setSharedLetter(null);
        const bgView = window.history.state?.bgView;
        setView(u.glyph && bgView && Object.hasOwn(VIEW_PATHS, bgView) ? bgView : u.view);
      }
    };
    window.addEventListener('popstate', syncFromLocation);
    window.addEventListener('hashchange', syncFromLocation);
    return () => {
      window.removeEventListener('popstate', syncFromLocation);
      window.removeEventListener('hashchange', syncFromLocation);
    };
  }, []);

  useEffect(() => {
    if (!shortLetterId) {
      setLoadingLetter(false);
      return undefined;
    }
    let cancelled = false;
    setLoadingLetter(true);
    fetch(`/api/letters/${encodeURIComponent(shortLetterId)}`, { credentials: 'same-origin' })
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled && data?.ok && data.letter) setSharedLetter(data.letter);
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoadingLetter(false); });
    return () => { cancelled = true; };
  }, [shortLetterId]);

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
    if (bootstrapRetryTimerRef.current) {
      clearTimeout(bootstrapRetryTimerRef.current);
      bootstrapRetryTimerRef.current = null;
    }
    fetch('/api/bootstrap')
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data) => {
        if (!data?.ok) throw new Error(data?.error || 'Bootstrap response not ok');
        if (!mountedRef.current) return;
        bootstrapSucceededRef.current = true;
        bootstrapRetryAttemptRef.current = 0;
        setBootstrapReady(true);
        setBootstrapLoading(false);

        const prevCounts = prevCountsRef.current;
        let countsChanged = !prevCounts;
        const bumped = [];
        if (data.counts) {
          if (prevCounts) {
            if (Object.keys(data.counts).length !== Object.keys(prevCounts).length) {
              countsChanged = true;
            }
            for (const [id, n] of Object.entries(data.counts)) {
              const oldN = prevCounts[id] || 0;
              if (n !== oldN) {
                countsChanged = true;
                if (n > oldN) bumped.push(id);
              }
            }
          }
          prevCountsRef.current = { ...data.counts };
        }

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
        if (countsChanged) setRankEpoch((v) => v + 1);
        if (bumped.length > 0) {
          setLiveUpdateNonce((prev) => {
            const next = { ...prev };
            for (const id of bumped) next[id] = (next[id] || 0) + 1;
            return next;
          });
        }
        if (Array.isArray(data.recentFeed)) setRecentFeed(data.recentFeed);
        if (data.stats) setStats(data.stats);
        saveBootstrapSnapshot(data);
      })
      .catch((err) => {
        console.error('Bootstrap fetch error:', err);
        if (!mountedRef.current || bootstrapSucceededRef.current) return;
        if (bootstrapRetryAttemptRef.current < BOOTSTRAP_RETRY_DELAYS_MS.length) {
          const delay = BOOTSTRAP_RETRY_DELAYS_MS[bootstrapRetryAttemptRef.current++];
          bootstrapRetryTimerRef.current = setTimeout(() => {
            bootstrapRetryTimerRef.current = null;
            if (mountedRef.current && !bootstrapSucceededRef.current) refreshBootstrap();
          }, delay);
        } else {
          setBootstrapLoading(false);
        }
      });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const stopTel = initTelemetryListeners();
    refreshBootstrap();
    const poll = setInterval(() => {
      if (document.visibilityState === 'visible') refreshBootstrap();
    }, 15000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshBootstrap();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      mountedRef.current = false;
      stopTel?.();
      clearInterval(poll);
      if (bootstrapRetryTimerRef.current) {
        clearTimeout(bootstrapRetryTimerRef.current);
        bootstrapRetryTimerRef.current = null;
      }
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refreshBootstrap]);

  const handleDownloadFont = useCallback(async () => {
    if (downloadingFont) return;
    setDownloadingFont(true);
    const t0 = Date.now();
    trackEvent('font_download_start', { lang });
    try {
      const [res, { buildFontBundle }] = await Promise.all([
        fetch('/api/font-pack?download=1').then((r) => r.json()),
        import('../shared/fontBuilder.js'),
      ]);
      if (!res?.ok || !Array.isArray(res.glyphs) || res.glyphs.length === 0) return;
      const entries = res.glyphs.map((g) => ({
        char: g.c,
        codepoint: g.c.codePointAt(0),
        strokes: g.s,
      }));
      const bundle = buildFontBundle(entries, {
        familyName: 'Sinosphere Sans',
        version: `Version 1.${res.glyphs.length}`,
      });
      for (let i = 0; i < bundle.length; i++) {
        const { filename, bytes } = bundle[i];
        const blob = new Blob([bytes], { type: 'font/ttf' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        if (i + 1 < bundle.length) {
          await new Promise((r) => setTimeout(r, 250));
        }
      }
      setFontDownloadToast(true);
      trackEvent('font_download_done', { val: Date.now() - t0, lang });
    } catch (err) {
      console.error('Font export error:', err);
    } finally {
      setDownloadingFont(false);
    }
  }, [downloadingFont, lang]);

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
          body: JSON.stringify({ anonId: getAnonIdSync(), displayName: clean }),
        });
        setMyDrawingNonce((n) => n + 1);
        refreshBootstrap();
      } catch {
        // non-blocking
      }
    },
    [refreshBootstrap]
  );

  const handleSubmitDrawing = useCallback(
    async ({ glyphId, strokes, region, sessionId }) => {
      try {
        const response = await fetch('/api/drawings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            glyphId,
            strokes,
            region,
            sessionId: sessionId || undefined,
            anonId: getAnonIdSync(),
            displayName: contributorName.trim() || undefined,
          }),
        });
        const data = await response.json().catch(() => null);
        if (!response.ok || !data?.ok) {
          return {
            ok: false,
            status: response.status,
            retryable: response.status >= 500 || response.status === 429,
            error: data?.error || 'Drawing could not be saved.',
          };
        }
        if (data.anonId) handleAdoptAnonId(data.anonId);

        if (data.atlasEntry) {
          setAtlas((prev) => ({ ...prev, [glyphId]: data.atlasEntry }));
          setRankEpoch((v) => v + 1);
        }
        if (data.stats) {
          setStats((prev) => ({ ...prev, ...data.stats }));
        }
        setMyDrawingNonce((n) => n + 1);
        return data;
      } catch {
        return { ok: false, status: 0, retryable: true, error: 'Network error.' };
      }
    },
    [contributorName]
  );

  const filteredCatalog = useMemo(() => {
    const rankAtlas = atlasRef.current;
    const base = getCatalogByGroup(activeGroup);
    const rawQ = searchQuery.trim();
    if (!rawQ) {
      let list = base;
      if (activeGroup === 'all' && rankAtlas && typeof rankAtlas === 'object') {
        const drawnExt = [];
        for (const [id, entry] of Object.entries(rankAtlas)) {
          const n = typeof entry === 'number' ? entry : entry?.n || 0;
          if (n <= 0) continue;
          const meta = lookupGlyphById(id);
          if (meta && meta.tier === 3) drawnExt.push(meta);
        }
        if (drawnExt.length > 0) list = [...base, ...drawnExt];
      }
      return rankCatalogForView(list, activeGroup, rankAtlas);
    }
    const q = rawQ.toLowerCase();
    const matched = base.filter(
      (g) =>
        g.char.includes(rawQ) ||
        (g.reading && g.reading.toLowerCase().includes(q)) ||
        (g.meaning && g.meaning.toLowerCase().includes(q))
    );
    const seenIds = new Set(matched.map((g) => g.id));
    const extras = [];
    const byId = lookupGlyphById(rawQ.toUpperCase());
    if (byId && !seenIds.has(byId.id) && (activeGroup === 'all' || byId.groups.includes(activeGroup))) {
      seenIds.add(byId.id);
      extras.push(byId);
    }
    for (const ch of rawQ) {
      const meta = lookupGlyphByChar(ch);
      if (meta && !seenIds.has(meta.id) && (activeGroup === 'all' || meta.groups.includes(activeGroup))) {
        seenIds.add(meta.id);
        extras.push(meta);
      }
    }
    const combined = extras.length > 0 ? [...extras, ...matched] : matched;
    return rankCatalogForView(combined, activeGroup, rankAtlas);
  }, [activeGroup, searchQuery, rankEpoch]);

  const ensureGlyphsLoaded = useCallback((glyphIds) => {
    const currentAtlas = atlasRef.current;
    const missing = [];
    for (const id of glyphIds || []) {
      const entry = currentAtlas[id];
      const count = entry?.n || 0;
      if (entry?.s?.length > 0 || fetchingAtlasRef.current.has(id)) continue;
      if (atlasNoStrokesRef.current.has(id) && atlasNoStrokesRef.current.get(id) === count) continue;
      missing.push(id);
      if (missing.length >= 180) break;
    }
    if (missing.length === 0) return;
    for (const id of missing) fetchingAtlasRef.current.add(id);
    fetch(`/api/atlas?ids=${encodeURIComponent(missing.join(','))}`)
      .then((r) => r.json())
      .then((data) => {
        if (!data?.ok || !data.atlas) return;
        for (const id of missing) {
          if (data.atlas[id]?.s?.length > 0) {
            atlasNoStrokesRef.current.delete(id);
          } else {
            atlasNoStrokesRef.current.set(id, atlasRef.current[id]?.n || 0);
          }
        }
        if (Object.keys(data.atlas).length > 0) {
          setAtlas((prev) => ({ ...prev, ...data.atlas }));
        }
      })
      .catch(() => {})
      .finally(() => {
        for (const id of missing) fetchingAtlasRef.current.delete(id);
      });
  }, []);

  const handleStartDrawing = useCallback(() => {
    trackEvent('start_drawing', { dim: view, lang });
    setSharedReplay(null);
    setSessionOpen(true);
  }, [view, lang]);

  const handleOpenGlyph = useCallback((meta) => {
    if (!meta) return;
    trackEvent('modal_open', { dim: 'glyph_studio', lang });
    setStudioGlyph(meta);
    setStudioRegion(null);
    if (syncHistoryUrl({ glyph: meta, region: null }, { push: true, state: { ...(window.history.state || {}), bgView: view, glyphId: meta.id } })) {
      modalPushedRef.current = true;
    }
  }, [lang, view]);

  const handleSelectStudioRegion = useCallback((nextRegion) => {
    const clean = nextRegion && nextRegion !== 'all' ? nextRegion : null;
    setStudioRegion(clean);
    syncHistoryUrl({ region: clean });
  }, []);

  const handleGlyphLoaded = useCallback((glyph) => {
    const id = glyph?.glyphId || glyph?.id;
    if (!id || !Array.isArray(glyph.meanStrokes) || glyph.meanStrokes.length === 0) return;
    const compactStrokes = glyph.meanStrokes.map((st) =>
      st.map(([x, y]) => [Math.round(x), Math.round(y)])
    );
    const nextN = Number(glyph.drawingCount) || 0;
    const nextOrder =
      Array.isArray(glyph.consensusOrder) && glyph.consensusOrder.length === compactStrokes.length
        ? glyph.consensusOrder
        : compactStrokes.map((_, i) => i);
    const prevN = atlasRef.current[id]?.n || 0;
    atlasNoStrokesRef.current.delete(id);
    setAtlas((prev) => ({
      ...prev,
      [id]: {
        ...(prev[id] || {}),
        n: Math.max(nextN, prev[id]?.n || 0),
        s: compactStrokes,
        o: nextOrder,
        sh: typeof glyph.dominantShare === 'number' ? glyph.dominantShare : prev[id]?.sh,
        u: glyph.updatedAt || prev[id]?.u,
      },
    }));
    if (nextN > prevN) setRankEpoch((v) => v + 1);
  }, []);

  const handleCloseGlyph = useCallback(() => {
    setStudioGlyph(null);
    setStudioRegion(null);
    if (typeof window !== 'undefined' && modalPushedRef.current) {
      modalPushedRef.current = false;
      window.history.back();
    } else if (syncHistoryUrl({ glyph: null, region: null }, { push: true, state: { view } })) {
      navDepthRef.current += 1;
    }
  }, [view]);

  const handleSelectGroup = useCallback((nextGroup) => {
    setActiveGroup(nextGroup);
    if (syncHistoryUrl({ tab: nextGroup }, { push: true, state: { ...(window.history.state || {}), tab: nextGroup } })) {
      navDepthRef.current += 1;
    }
  }, []);

  const handleSearchChange = useCallback((nextQ) => {
    setSearchQuery(nextQ);
    syncHistoryUrl({ q: nextQ });
  }, []);

  const handleSelectContributorId = useCallback((nextId) => {
    const clean = nextId || null;
    setSelectedContributorId(clean);
    if (clean) {
      if (viewRef.current !== 'contributors') {
        trackEvent('view_change', { dim: 'contributors', lang: langRef.current });
      }
      setView('contributors');
      if (syncHistoryUrl({ view: 'contributors', contributor: clean }, { push: true, state: { view: 'contributors', contributor: clean } })) {
        contributorPushedRef.current = true;
        navDepthRef.current += 1;
      }
    } else if (typeof window !== 'undefined' && contributorPushedRef.current) {
      contributorPushedRef.current = false;
      navDepthRef.current = Math.max(0, navDepthRef.current - 1);
      window.history.back();
    } else {
      syncHistoryUrl({ contributor: null });
    }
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

  const hideZeroCounts = !bootstrapReady && stats.totalDrawings === 0;
  const heroStats = useMemo(
    () => (hideZeroCounts ? { ...stats, totalDrawings: '—', totalContributors: '—' } : stats),
    [hideZeroCounts, stats]
  );

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <Header
        view={view}
        onNavigate={navigateView}
        lang={lang}
        onChangeLang={handleChangeLang}
        atlas={atlas}
        totalDrawings={hideZeroCounts ? '—' : stats.totalDrawings}
        uniqueDrawn={hideZeroCounts ? '—' : stats.uniqueDrawn || Object.keys(atlas).length}
        totalCatalog={TOTAL_CATALOG_COUNT}
        onDownloadFont={handleDownloadFont}
        downloadingFont={downloadingFont}
      />

      {/* VIEW 1: HOMEPAGE (LIVE ATELIER FEED + MUSEUM GRID) */}
      {view === 'matrix' && (
        <main style={{ flex: 1 }}>
          <SpecimenHero
            lang={lang}
            stats={heroStats}
            recentFeed={recentFeed}
            activeGroup={activeGroup}
            onSelectGroup={handleSelectGroup}
            searchQuery={searchQuery}
            onSearchChange={handleSearchChange}
            onStartDrawing={handleStartDrawing}
            onOpenLetter={() => navigateView('letter')}
            onOpenHistory={() => navigateView('history')}
            onOpenGlyph={handleOpenGlyph}
            onDownloadFont={handleDownloadFont}
            downloadingFont={downloadingFont}
          />

          <MatrixGrid
            catalog={filteredCatalog}
            activeGroup={activeGroup}
            resetKey={`${activeGroup}\0${searchQuery}`}
            atlas={atlas}
            liveUpdateNonce={liveUpdateNonce}
            bootstrapReady={bootstrapReady}
            bootstrapLoading={bootstrapLoading}
            lang={lang}
            onOpenGlyph={handleOpenGlyph}
            onEnsureGlyphs={ensureGlyphsLoaded}
          />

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
                <h2 className="qr-center-title">{t(lang, 'qrHeading')}</h2>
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
          loadingLetter={loadingLetter}
          selectedOriginId={selectedOrigin?.id || null}
          onSelectOrigin={(choice) => setSelectedOrigin(choice)}
          onSubmitDrawing={handleSubmitDrawing}
          onBack={handleGoBack}
          onEnsureGlyphs={ensureGlyphsLoaded}
          onOpenGlyph={handleOpenGlyph}
          onStartDrawing={handleStartDrawing}
          onClearInitialLetter={() => {
            setSharedLetter(null);
            setShortLetterId(null);
            if (typeof window !== 'undefined' && (window.location.hash.startsWith('#letter=') || window.location.pathname.startsWith('/l/'))) {
              window.history.replaceState({ view: 'letter' }, '', `/letter${window.location.search}`);
            }
          }}
        />
      )}

      {/* VIEW 3: HISTORY (RECENT RUNS) & TOP CONTRIBUTORS + DRILL-DOWN */}
      {(view === 'history' || view === 'contributors') && (
        <HistoryViews
          view={view}
          onNavigate={navigateView}
          onBack={handleGoBack}
          lang={lang}
          stats={stats}
          currentOwnerId={currentOwnerId}
          myDrawingNonce={myDrawingNonce}
          selectedContributorId={selectedContributorId}
          onSelectContributorId={handleSelectContributorId}
          onAdoptAnonId={handleAdoptAnonId}
          onStartDrawing={handleStartDrawing}
          onOpenGlyph={handleOpenGlyph}
          onReplayRun={handleReplayRun}
        />
      )}

      {/* VIEW 3: ABOUT & METHOD */}
      {view === 'notes' && (
        <main className="page-container">
          <button type="button" className="page-back-btn" onClick={handleGoBack}>
            <ArrowLeft size={15} />
            <span>{t(lang, 'back')}</span>
          </button>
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
                <a
                  href={charHref((CATALOG_BY_ID['U+611B'] || CATALOG[0]).char)}
                  className="btn-ghost"
                  onClick={(e) => {
                    if (isPlainLeftClick(e)) {
                      e.preventDefault();
                      handleOpenGlyph(CATALOG_BY_ID['U+611B'] || CATALOG[0]);
                    }
                  }}
                >
                  <span>{t(lang, 'inspectAi')}</span>
                </a>
                <button
                  type="button"
                  id="about-download-font-btn"
                  className="btn-ghost"
                  disabled={downloadingFont}
                  onClick={handleDownloadFont}
                >
                  <Download size={14} />
                  <span>{downloadingFont ? t(lang, 'buildingFont') : t(lang, 'downloadFont')}</span>
                </button>
                {Boolean(getStripeDonationUrl()) && (
                  <a
                    href="/donations"
                    id="about-donations-btn"
                    className="btn-ghost"
                    onClick={(e) => {
                      if (isPlainLeftClick(e)) {
                        e.preventDefault();
                        navigateView('donations');
                      }
                    }}
                  >
                    <Coffee size={14} />
                    <span>{t(lang, 'navDonations')}</span>
                  </a>
                )}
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
                    <a
                      href={charHref((CATALOG_BY_ID['U+611B'] || CATALOG[0]).char)}
                      onClick={(e) => {
                        if (isPlainLeftClick(e)) {
                          e.preventDefault();
                          handleOpenGlyph(CATALOG_BY_ID['U+611B'] || CATALOG[0]);
                        }
                      }}
                      style={{ display: 'block', width: '100%', aspectRatio: '1 / 1', background: '#fdfcf9', border: '1px solid var(--hairline)', borderRadius: '8px', padding: '12px', cursor: 'pointer', textDecoration: 'none', color: 'inherit' }}
                    >
                      {liveStrokes.length > 0 ? (
                        <GlyphSvg
                          strokes={liveStrokes}
                          order={liveOrder}
                          strokeWidth={STROKE_WIDTH.STANDARD}
                          showGrid="tian"
                          colorByOrder
                          animateWave
                        />
                      ) : (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', fontSize: '120px', color: 'var(--ink-ghost)' }}>
                          愛
                        </div>
                      )}
                    </a>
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

      {/* VIEW 4: DONATIONS */}
      {view === 'donations' && (
        <DonationsView
          lang={lang}
          stats={stats}
          onBack={handleGoBack}
          onStartDrawing={handleStartDrawing}
          onDownloadFont={handleDownloadFont}
          downloadingFont={downloadingFont}
        />
      )}

      {studioGlyph && (
        <DrawStudioModal
          lang={lang}
          glyphMeta={studioGlyph}
          atlasEntry={atlas[studioGlyph.id]}
          selectedRegion={studioRegion}
          onSelectRegion={handleSelectStudioRegion}
          selectedOriginId={selectedOrigin?.id || null}
          onSelectOrigin={(choice) => setSelectedOrigin(choice)}
          onSubmitDrawing={handleSubmitDrawing}
          onGlyphLoaded={handleGlyphLoaded}
          onClose={handleCloseGlyph}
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
          onOpenDonations={() => {
            setSessionOpen(false);
            setSharedReplay(null);
            navigateView('donations');
          }}
          onDownloadFont={handleDownloadFont}
          downloadingFont={downloadingFont}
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
      {fontDownloadToast && Boolean(getStripeDonationUrl()) && (
        <aside className="font-donation-toast" id="font-donation-toast" role="status" aria-live="polite">
          <span className="font-donation-toast-copy">{t(lang, 'fontDownloadedTitle')}</span>
          <div className="font-donation-toast-actions">
            <a className="font-donation-toast-cta" href={getStripeDonationUrl()} target="_blank" rel="noopener noreferrer" onClick={() => { trackEvent('donate_click', { dim: 'font_toast', lang }); setFontDownloadToast(false); }}>
              <Coffee size={13} /><span>{t(lang, 'navDonations')}</span>
            </a>
            <button type="button" className="icon-btn" aria-label={t(lang, 'close')} onClick={() => setFontDownloadToast(false)}>
              <X size={15} />
            </button>
          </div>
        </aside>
      )}
    </div>
  );
}
