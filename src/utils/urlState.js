import { lookupGlyphByChar, lookupGlyphById } from '../../shared/catalog.js';

export const VALID_TABS = new Set(['all', 'cn', 'jp', 'kr', 'tw', 'hk']);
export const VALID_SHOWDOWN_REGIONS = new Set(['cn', 'jp', 'kr', 'tw', 'hk', 'tw_hk', 'other']);
const VALID_CONTRIBUTOR = /^[a-zA-Z0-9_-]{3,64}$/;
const VIEW_HASH = { letter: '#letter', history: '#history', contributors: '#contributors', notes: '#about', donations: '#donations', matrix: '' };
const setOrDel = (params, k, v) => (v ? params.set(k, v) : params.delete(k));

export function resolveGlyphToken(rawToken) {
  const token = String(rawToken || '').trim();
  if (!token) return null;
  if (/^U\+[0-9A-Fa-f]{4,6}$/i.test(token)) return lookupGlyphById(token.toUpperCase());
  const [first] = Array.from(token);
  return lookupGlyphByChar(first) || lookupGlyphById(token.toUpperCase()) || null;
}

export function parseUrlState(search = '') {
  const p = new URLSearchParams(String(search || ''));
  const glyph = resolveGlyphToken(p.get('char') ?? p.get('g') ?? '');
  const region = String(p.get('region') || '').trim().toLowerCase();
  const tab = String(p.get('tab') || '').trim().toLowerCase();
  const cid = String(p.get('contributor') || '').trim();
  const dailyRaw = String(p.get('daily') || '').trim().toLowerCase();
  return {
    glyph,
    region: glyph && VALID_SHOWDOWN_REGIONS.has(region) ? region : null,
    tab: VALID_TABS.has(tab) ? tab : 'all',
    q: String(p.get('q') || '').trim().slice(0, 64),
    contributor: VALID_CONTRIBUTOR.test(cid) ? cid : null,
    daily: dailyRaw === '1' || dailyRaw === 'true',
  };
}

export function buildUrlWithState(loc, patch = {}) {
  let pathname = String(loc?.pathname || '/') || '/';
  const p = new URLSearchParams(String(loc?.search || ''));
  let hash = String(loc?.hash || '');
  if ('view' in patch) {
    if (pathname.startsWith('/l/') && patch.view !== 'letter') pathname = '/';
    hash = VIEW_HASH[patch.view] ?? '';
  }
  if ('glyph' in patch || 'char' in patch) {
    const ch = typeof patch.char === 'string' ? patch.char.trim() : patch.glyph?.char || '';
    p.delete('g');
    setOrDel(p, 'char', ch);
    if (ch) p.delete('daily');
    else p.delete('region');
  }
  if ('daily' in patch) {
    const on = Boolean(patch.daily);
    setOrDel(p, 'daily', on ? '1' : '');
    if (on) { p.delete('char'); p.delete('g'); p.delete('region'); }
  }
  if ('region' in patch) {
    const r = String(patch.region || '').trim().toLowerCase();
    setOrDel(p, 'region', p.has('char') && VALID_SHOWDOWN_REGIONS.has(r) ? r : '');
  }
  if ('tab' in patch) {
    const tab = String(patch.tab || '').trim().toLowerCase();
    setOrDel(p, 'tab', VALID_TABS.has(tab) && tab !== 'all' ? tab : '');
  }
  if ('q' in patch) setOrDel(p, 'q', String(patch.q || '').trim().slice(0, 64));
  if ('contributor' in patch) {
    const cid = String(patch.contributor || '').trim();
    setOrDel(p, 'contributor', VALID_CONTRIBUTOR.test(cid) ? cid : '');
  }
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
