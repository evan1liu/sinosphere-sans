import { lookupGlyphByChar, lookupGlyphById } from './catalog';
import type { GlyphMeta } from '$lib/types';

export const VALID_TABS = new Set<string>(['all', 'cn', 'jp', 'kr', 'tw', 'hk', 'historical']);
export const VALID_SHOWDOWN_REGIONS = new Set<string>(['cn', 'jp', 'kr', 'tw', 'hk', 'tw_hk', 'other']);
const VALID_CONTRIBUTOR = /^[a-zA-Z0-9_-]{3,64}$/;

export type ViewId = 'matrix' | 'letter' | 'history' | 'contributors' | 'notes' | 'donations';

export const VIEW_PATHS: Readonly<Record<ViewId, string>> = Object.freeze({
  matrix: '/',
  letter: '/letter',
  history: '/history',
  contributors: '/contributors',
  notes: '/about',
  donations: '/donations',
});

const PATH_TO_VIEW: Readonly<Record<string, ViewId>> = Object.freeze({
  '/': 'matrix',
  '/letter': 'letter',
  '/history': 'history',
  '/contributors': 'contributors',
  '/about': 'notes',
  '/donations': 'donations',
});

const LEGACY_HASH_TO_VIEW: Readonly<Record<string, ViewId>> = Object.freeze({
  '#letter': 'letter',
  '#history': 'history',
  '#contributors': 'contributors',
  '#about': 'notes',
  '#donations': 'donations',
});

const setOrDel = (params: URLSearchParams, k: string, v: string): void => {
  if (v) params.set(k, v);
  else params.delete(k);
};

const clampQuery = (raw: string | null | undefined): string => {
  const t = String(raw || '').trim();
  return t.length <= 64 ? t : Array.from(t).slice(0, 64).join('');
};

const normPath = (raw: string | null | undefined): string => {
  const p = String(raw || '/') || '/';
  return p.length > 1 ? p.replace(/\/+$/, '') || '/' : '/';
};

export const charHref = (c: string | { char?: string } | null | undefined): string => {
  const ch = typeof c === 'string' ? c.trim() : c?.char || '';
  return ch ? `/char/${encodeURIComponent(ch)}` : '/';
};

export const viewHref = (view: string): string =>
  Object.hasOwn(VIEW_PATHS, view) ? VIEW_PATHS[view as ViewId] : '/';

export const isPlainLeftClick = (e: { button?: number; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean } | null | undefined): boolean =>
  Boolean(e && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey);

export const parseLetterIdFromPath = (p: string | null | undefined): string | null => {
  const m = String(p || '').match(/^\/l\/([a-z0-9]{6,16})\/?$/i);
  return m ? m[1].toLowerCase() : null;
};

export const extractCharTokenFromPath = (p: string | null | undefined): string => {
  const m = String(p || '').match(/^\/char\/([^/]+)\/?$/);
  if (!m) return '';
  try { return decodeURIComponent(m[1]).trim(); } catch { return ''; }
};

export function resolveGlyphToken(rawToken: string | null | undefined): GlyphMeta | null {
  const token = String(rawToken || '').trim();
  if (!token) return null;
  if (/^U\+[0-9A-Fa-f]{4,6}$/i.test(token)) return lookupGlyphById(token.toUpperCase()) ?? null;
  const chars = Array.from(token);
  return chars.length === 1 ? (lookupGlyphByChar(chars[0]) ?? null) : (lookupGlyphById(token.toUpperCase()) ?? null);
}

export interface ParsedUrlState {
  view: ViewId;
  letterId: string | null;
  legacyHashView: ViewId | null;
  glyph: GlyphMeta | null;
  region: string | null;
  tab: string;
  q: string;
  contributor: string | null;
}

export function parseUrlState(
  locOrSearch: string | { pathname?: string; search?: string; hash?: string } = '',
  searchArg?: string,
  hashArg?: string
): ParsedUrlState {
  let pathname = '/', search = '', hash = '';
  if (locOrSearch && typeof locOrSearch === 'object') {
    pathname = String(locOrSearch.pathname || '/') || '/';
    search = String(locOrSearch.search || '');
    hash = String(locOrSearch.hash || '');
  } else if (searchArg !== undefined || hashArg !== undefined) {
    pathname = String(locOrSearch || '/') || '/';
    search = String(searchArg || '');
    hash = String(hashArg || '');
  } else {
    const raw = String(locOrSearch || '');
    if (raw.startsWith('/')) {
      const hIdx = raw.indexOf('#');
      const beforeH = hIdx >= 0 ? raw.slice(0, hIdx) : raw;
      const qIdx = beforeH.indexOf('?');
      hash = hIdx >= 0 ? raw.slice(hIdx) : '';
      pathname = (qIdx >= 0 ? beforeH.slice(0, qIdx) : beforeH) || '/';
      search = qIdx >= 0 ? beforeH.slice(qIdx) : '';
    } else search = raw;
  }
  const np = normPath(pathname);
  const p = new URLSearchParams(search);
  const glyph = resolveGlyphToken(extractCharTokenFromPath(np)) || resolveGlyphToken(p.get('char') ?? p.get('g') ?? '');
  const region = String(p.get('region') || '').trim().toLowerCase();
  const tab = String(p.get('group') ?? p.get('tab') ?? '').trim().toLowerCase();
  const cid = String(p.get('contributor') || '').trim();
  const letterId = parseLetterIdFromPath(np);
  let view: ViewId = 'matrix';
  let legacyHashView: ViewId | null = null;
  if (letterId) view = 'letter';
  else if (np !== '/' && Object.hasOwn(PATH_TO_VIEW, np)) view = PATH_TO_VIEW[np];
  else if (hash.startsWith('#letter=')) view = 'letter';
  else if (Object.hasOwn(LEGACY_HASH_TO_VIEW, hash)) { view = LEGACY_HASH_TO_VIEW[hash]; legacyHashView = view; }
  return {
    view, letterId, legacyHashView, glyph,
    region: glyph && VALID_SHOWDOWN_REGIONS.has(region) ? region : null,
    tab: VALID_TABS.has(tab) ? tab : 'all',
    q: clampQuery(p.get('q')),
    contributor: VALID_CONTRIBUTOR.test(cid) ? cid : null,
  };
}

export function buildUrlWithState(
  loc: { pathname?: string; search?: string; hash?: string } | null | undefined,
  patch: { view?: ViewId; glyph?: GlyphMeta | null; char?: string | null; region?: string | null; tab?: string | null; q?: string | null; contributor?: string | null } = {}
): string {
  let pathname = String(loc?.pathname || '/') || '/';
  const p = new URLSearchParams(String(loc?.search || ''));
  let hash = String(loc?.hash || '');
  if ('view' in patch && patch.view) {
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
  if ('q' in patch) setOrDel(p, 'q', clampQuery(patch.q));
  if ('contributor' in patch) { const cid = String(patch.contributor || '').trim(); setOrDel(p, 'contributor', VALID_CONTRIBUTOR.test(cid) ? cid : ''); }
  const qs = p.toString();
  return `${pathname}${qs ? `?${qs}` : ''}${hash}`;
}
