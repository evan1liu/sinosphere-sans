import { lookupGlyphByChar, lookupGlyphById } from '../../shared/catalog.js';

export const VALID_TABS = new Set(['all', 'cn', 'jp', 'kr', 'tw', 'hk']);
export const VALID_SHOWDOWN_REGIONS = new Set(['cn', 'jp', 'kr', 'tw', 'hk', 'tw_hk', 'other']);
const VALID_CONTRIBUTOR = /^[a-zA-Z0-9_-]{3,64}$/;
export const VIEW_PATHS = Object.freeze({ matrix: '/', letter: '/letter', history: '/history', contributors: '/contributors', notes: '/about', donations: '/donations' });
const PATH_TO_VIEW = Object.freeze({ '/': 'matrix', '/letter': 'letter', '/history': 'history', '/contributors': 'contributors', '/about': 'notes', '/donations': 'donations' });
const LEGACY_HASH_TO_VIEW = Object.freeze({ '#letter': 'letter', '#history': 'history', '#contributors': 'contributors', '#about': 'notes', '#donations': 'donations' });
const setOrDel = (params, k, v) => (v ? params.set(k, v) : params.delete(k));
const normPath = (raw) => { const p = String(raw || '/') || '/'; return p.length > 1 ? p.replace(/\/+$/, '') || '/' : '/'; };

export const charHref = (c) => { const ch = typeof c === 'string' ? c.trim() : c?.char || ''; return ch ? `/char/${encodeURIComponent(ch)}` : '/'; };
export const viewHref = (view) => VIEW_PATHS[view] || '/';
export const isPlainLeftClick = (e) => Boolean(e && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey);
export const parseLetterIdFromPath = (p) => { const m = String(p || '').match(/^\/l\/([a-z0-9]{6,16})\/?$/i); return m ? m[1].toLowerCase() : null; };
export const extractCharTokenFromPath = (p) => { const m = String(p || '').match(/^\/char\/([^/]+)\/?$/); if (!m) return ''; try { return decodeURIComponent(m[1]).trim(); } catch { return ''; } };

export function resolveGlyphToken(rawToken) {
  const token = String(rawToken || '').trim();
  if (!token) return null;
  if (/^U\+[0-9A-Fa-f]{4,6}$/i.test(token)) return lookupGlyphById(token.toUpperCase());
  const chars = Array.from(token);
  return chars.length === 1 ? lookupGlyphByChar(chars[0]) || null : lookupGlyphById(token.toUpperCase()) || null;
}

export function parseUrlState(locOrSearch = '', searchArg, hashArg) {
  let pathname = '/', search = '', hash = '';
  if (locOrSearch && typeof locOrSearch === 'object') {
    pathname = String(locOrSearch.pathname || '/') || '/'; search = String(locOrSearch.search || ''); hash = String(locOrSearch.hash || '');
  } else if (searchArg !== undefined || hashArg !== undefined) {
    pathname = String(locOrSearch || '/') || '/'; search = String(searchArg || ''); hash = String(hashArg || '');
  } else {
    const raw = String(locOrSearch || '');
    if (raw.startsWith('/')) {
      const hIdx = raw.indexOf('#'), beforeH = hIdx >= 0 ? raw.slice(0, hIdx) : raw, qIdx = beforeH.indexOf('?');
      hash = hIdx >= 0 ? raw.slice(hIdx) : '';
      pathname = (qIdx >= 0 ? beforeH.slice(0, qIdx) : beforeH) || '/';
      search = qIdx >= 0 ? beforeH.slice(qIdx) : '';
    } else search = raw;
  }
  const np = normPath(pathname), p = new URLSearchParams(search);
  const glyph = resolveGlyphToken(extractCharTokenFromPath(np)) || resolveGlyphToken(p.get('char') ?? p.get('g') ?? '');
  const region = String(p.get('region') || '').trim().toLowerCase();
  const tab = String(p.get('tab') || '').trim().toLowerCase();
  const cid = String(p.get('contributor') || '').trim();
  const letterId = parseLetterIdFromPath(np);
  let view = 'matrix', legacyHashView = null;
  if (letterId) view = 'letter';
  else if (np !== '/' && Object.hasOwn(PATH_TO_VIEW, np)) view = PATH_TO_VIEW[np];
  else if (hash.startsWith('#letter=')) view = 'letter';
  else if (Object.hasOwn(LEGACY_HASH_TO_VIEW, hash)) { view = LEGACY_HASH_TO_VIEW[hash]; legacyHashView = view; }
  return {
    view, letterId, legacyHashView, glyph,
    region: glyph && VALID_SHOWDOWN_REGIONS.has(region) ? region : null,
    tab: VALID_TABS.has(tab) ? tab : 'all',
    q: String(p.get('q') || '').trim().slice(0, 64),
    contributor: VALID_CONTRIBUTOR.test(cid) ? cid : null,
  };
}

export function buildUrlWithState(loc, patch = {}) {
  let pathname = String(loc?.pathname || '/') || '/';
  const p = new URLSearchParams(String(loc?.search || ''));
  let hash = String(loc?.hash || '');
  if ('view' in patch) {
    if (!(patch.view === 'letter' && parseLetterIdFromPath(pathname))) pathname = VIEW_PATHS[patch.view] || '/';
    if (Object.hasOwn(LEGACY_HASH_TO_VIEW, hash) || (patch.view !== 'letter' && hash.startsWith('#letter='))) hash = '';
  }
  if ('glyph' in patch || 'char' in patch) {
    const ch = typeof patch.char === 'string' ? patch.char.trim() : patch.glyph?.char || '';
    p.delete('char'); p.delete('g');
    if (ch) pathname = `/char/${encodeURIComponent(ch)}`;
    else {
      if (extractCharTokenFromPath(pathname) && !('view' in patch)) {
        pathname = Object.hasOwn(LEGACY_HASH_TO_VIEW, hash) ? VIEW_PATHS[LEGACY_HASH_TO_VIEW[hash]] : '/';
        if (Object.hasOwn(LEGACY_HASH_TO_VIEW, hash)) hash = '';
      }
      p.delete('region');
    }
  }
  const hasChar = Boolean(extractCharTokenFromPath(pathname) || p.has('char') || p.has('g'));
  if ('region' in patch) { const r = String(patch.region || '').trim().toLowerCase(); setOrDel(p, 'region', hasChar && VALID_SHOWDOWN_REGIONS.has(r) ? r : ''); }
  if ('tab' in patch) { const tab = String(patch.tab || '').trim().toLowerCase(); setOrDel(p, 'tab', VALID_TABS.has(tab) && tab !== 'all' ? tab : ''); }
  if ('q' in patch) setOrDel(p, 'q', String(patch.q || '').trim().slice(0, 64));
  if ('contributor' in patch) { const cid = String(patch.contributor || '').trim(); setOrDel(p, 'contributor', VALID_CONTRIBUTOR.test(cid) ? cid : ''); }
  const qs = p.toString();
  return `${pathname}${qs ? `?${qs}` : ''}${hash}`;
}

export function syncHistoryUrl(patch, { push = false, state } = {}) {
  if (typeof window === 'undefined') return false;
  const target = buildUrlWithState(window.location, patch);
  if (window.location.pathname + window.location.search + window.location.hash === target) return false;
  window.history[push ? 'pushState' : 'replaceState'](state !== undefined ? state : window.history.state, '', target);
  return true;
}
