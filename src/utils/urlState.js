import { lookupGlyphByChar, lookupGlyphById } from '../../shared/catalog.js';

export const VALID_TABS = new Set(['all', 'cn', 'jp', 'kr', 'tw', 'hk']);
export const VALID_SHOWDOWN_REGIONS = new Set(['cn', 'jp', 'kr', 'tw', 'hk', 'tw_hk', 'other']);
const VALID_CONTRIBUTOR = /^[a-zA-Z0-9_-]{3,64}$/;
const VIEW_HASH = { letter: '#letter', history: '#history', contributors: '#contributors', notes: '#about', matrix: '' };

export function resolveGlyphToken(rawToken) {
  const token = String(rawToken || '').trim();
  if (!token) return null;
  if (/^U\+[0-9A-Fa-f]{4,6}$/i.test(token)) return lookupGlyphById(token.toUpperCase());
  const chars = Array.from(token);
  return (chars.length === 1 ? lookupGlyphByChar(chars[0]) : lookupGlyphById(token.toUpperCase()) || lookupGlyphByChar(chars[0])) || null;
}

export function parseUrlState(search = '') {
  const params = new URLSearchParams(String(search || ''));
  const glyph = resolveGlyphToken(params.get('char') ?? params.get('g') ?? '');
  const rawRegion = String(params.get('region') || '').trim().toLowerCase();
  const rawTab = String(params.get('tab') || '').trim().toLowerCase();
  const rawContributor = String(params.get('contributor') || '').trim();
  return {
    glyph,
    region: glyph && VALID_SHOWDOWN_REGIONS.has(rawRegion) ? rawRegion : null,
    tab: VALID_TABS.has(rawTab) ? rawTab : 'all',
    q: String(params.get('q') || '').trim().slice(0, 64),
    contributor: VALID_CONTRIBUTOR.test(rawContributor) ? rawContributor : null,
  };
}

export function buildUrlWithState(locationLike, patch = {}) {
  let pathname = String(locationLike?.pathname || '/') || '/';
  const params = new URLSearchParams(String(locationLike?.search || ''));
  let hash = String(locationLike?.hash || '');

  if ('view' in patch) {
    if (pathname.startsWith('/l/') && patch.view !== 'letter') pathname = '/';
    hash = VIEW_HASH[patch.view] ?? '';
  }
  if ('glyph' in patch || 'char' in patch) {
    const ch = typeof patch.char === 'string' ? patch.char.trim() : patch.glyph?.char || '';
    params.delete('g');
    if (ch) params.set('char', ch);
    else { params.delete('char'); params.delete('region'); }
  }
  if ('region' in patch) {
    const r = String(patch.region || '').trim().toLowerCase();
    if (params.has('char') && VALID_SHOWDOWN_REGIONS.has(r)) params.set('region', r);
    else params.delete('region');
  }
  if ('tab' in patch) {
    const tab = String(patch.tab || '').trim().toLowerCase();
    if (VALID_TABS.has(tab) && tab !== 'all') params.set('tab', tab);
    else params.delete('tab');
  }
  if ('q' in patch) {
    const q = String(patch.q || '').trim().slice(0, 64);
    if (q) params.set('q', q);
    else params.delete('q');
  }
  if ('contributor' in patch) {
    const cid = String(patch.contributor || '').trim();
    if (VALID_CONTRIBUTOR.test(cid)) params.set('contributor', cid);
    else params.delete('contributor');
  }
  const qs = params.toString();
  return `${pathname}${qs ? `?${qs}` : ''}${hash}`;
}

export function syncHistoryUrl(patch, { push = false, state } = {}) {
  if (typeof window === 'undefined') return false;
  const target = buildUrlWithState(window.location, patch);
  const current = window.location.pathname + window.location.search + window.location.hash;
  if (current === target) return false;
  const nextState = state !== undefined ? state : window.history.state;
  window.history[push ? 'pushState' : 'replaceState'](nextState, '', target);
  return true;
}
