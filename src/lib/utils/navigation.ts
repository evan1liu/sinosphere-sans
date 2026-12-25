const STORAGE_KEY = 'ss_nav_history_v1';
const SVELTEKIT_HISTORY_KEY = 'sveltekit:history';
const MAX_STACK_ENTRIES = 200;

export type NavigationKind = 'enter' | 'form' | 'goto' | 'leave' | 'link' | 'popstate';

export interface NavigationEventLike {
  type: NavigationKind;
  from?: { url: URL } | null;
  to?: { url: URL } | null;
  delta?: number;
}

export interface BackClickEventLike {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  preventDefault(): void;
}

export interface NavigationEnv {
  getHistoryState(): unknown;
  getHistoryLength(): number;
  getReferrer(): string;
  getCurrentHref(): string;
  historyBack(): void;
  readStorage(key: string): string | null;
  writeStorage(key: string, value: string): void;
}

interface PersistedNavState {
  base: number;
  stack: string[];
  entryReferrerPath: string | null;
}

export interface NavigationTracker {
  onAfterNavigate(nav: NavigationEventLike): void;
  recordShallowNavigation(kind: 'push' | 'replace', url: string | URL): void;
  syncFromHistory(emit?: boolean): void;
  getDepth(): number;
  canGoBackInApp(): boolean;
  getPreviousInternalUrl(): string | null;
  getStack(): readonly string[];
  handleBackClick(event: BackClickEventLike): boolean;
  subscribe(listener: () => void): () => void;
  reset(): void;
}

function readHistoryIndex(state: unknown): number | null {
  if (!state || typeof state !== 'object') return null;
  const raw = (state as Record<string, unknown>)[SVELTEKIT_HISTORY_KEY];
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

export function normalizeInternalUrl(url: URL | string, baseOrigin = 'https://sinosphere-sans.local'): string {
  try {
    const parsed = url instanceof URL ? url : new URL(url, baseOrigin);
    return `${parsed.pathname || '/'}${parsed.search || ''}`;
  } catch {
    return '/';
  }
}

export function parseSafeSameOriginReferrer(referrer: string, currentHref: string): string | null {
  if (!referrer || !currentHref) return null;
  try {
    const refUrl = new URL(referrer);
    const curUrl = new URL(currentHref);
    if (refUrl.origin !== curUrl.origin) return null;
    const refPath = `${refUrl.pathname || '/'}${refUrl.search || ''}`;
    return refPath === `${curUrl.pathname || '/'}${curUrl.search || ''}` ? null : refPath;
  } catch {
    return null;
  }
}

const BROWSER_ENV: NavigationEnv = {
  getHistoryState: () => (typeof window !== 'undefined' ? window.history.state : null),
  getHistoryLength: () => (typeof window !== 'undefined' ? window.history.length : 0),
  getReferrer: () => (typeof document !== 'undefined' ? document.referrer || '' : ''),
  getCurrentHref: () => (typeof window !== 'undefined' ? window.location.href : ''),
  historyBack: () => { if (typeof window !== 'undefined') window.history.back(); },
  readStorage: (k) => { try { return typeof window !== 'undefined' ? window.sessionStorage.getItem(k) : null; } catch { return null; } },
  writeStorage: (k, v) => { try { if (typeof window !== 'undefined') window.sessionStorage.setItem(k, v); } catch { /* ignore */ } },
};

export function createNavigationTracker(env: NavigationEnv = BROWSER_ENV): NavigationTracker {
  let stack: string[] = [];
  let cursor = -1;
  let baseHistoryIndex: number | null = null;
  let entryReferrerPath: string | null = null;
  let initialized = false;
  const listeners = new Set<() => void>();

  function place(index: number, path: string, truncateForward: boolean): void {
    const idx = Math.max(0, index);
    if (truncateForward) stack = stack.slice(0, idx);
    while (stack.length <= idx) stack.push('');
    stack[idx] = path;
    cursor = idx;
  }

  function commit(emit = true): void {
    if (stack.length > MAX_STACK_ENTRIES) {
      const drop = stack.length - MAX_STACK_ENTRIES;
      stack = stack.slice(drop);
      cursor = Math.max(0, cursor - drop);
      if (baseHistoryIndex !== null) baseHistoryIndex += drop;
    }
    if (baseHistoryIndex !== null) {
      env.writeStorage(STORAGE_KEY, JSON.stringify({ base: baseHistoryIndex, stack, entryReferrerPath } satisfies PersistedNavState));
    }
    if (emit) for (const fn of listeners) { try { fn(); } catch { /* ignore */ } }
  }

  function tryRestorePersisted(liveIdx: number, toPath: string, toPathname: string): boolean {
    const raw = env.readStorage(STORAGE_KEY);
    if (!raw) return false;
    try {
      const p = JSON.parse(raw) as Partial<PersistedNavState>;
      if (typeof p.base !== 'number' || !Number.isFinite(p.base) || !Array.isArray(p.stack)) return false;
      const offset = liveIdx - p.base;
      if (!Number.isInteger(offset) || offset < 0 || offset >= p.stack.length) return false;
      const saved = p.stack[offset];
      if (typeof saved !== 'string' || (saved !== toPath && (saved.split('?')[0] || '/') !== toPathname)) return false;
      baseHistoryIndex = p.base;
      stack = p.stack.map((s) => (typeof s === 'string' ? s : ''));
      stack[offset] = toPath;
      cursor = offset;
      entryReferrerPath = typeof p.entryReferrerPath === 'string' && p.entryReferrerPath.startsWith('/') ? p.entryReferrerPath : null;
      return true;
    } catch { return false; }
  }

  function syncFromHistory(emit = true): void {
    if (!initialized || baseHistoryIndex === null) return;
    const liveIdx = readHistoryIndex(env.getHistoryState());
    if (liveIdx === null) return;
    const nextCursor = liveIdx - baseHistoryIndex;
    if (nextCursor < 0 || nextCursor === cursor) return;
    const curHref = env.getCurrentHref();
    place(nextCursor, curHref ? normalizeInternalUrl(curHref) : stack[nextCursor] || '', false);
    commit(emit);
  }

  function onAfterNavigate(nav: NavigationEventLike): void {
    if (nav.type === 'leave' || !nav.to?.url) return;
    const toPath = normalizeInternalUrl(nav.to.url);
    const liveIdx = readHistoryIndex(env.getHistoryState());

    if (nav.type === 'enter' || !initialized) {
      initialized = true;
      if (liveIdx === null || !tryRestorePersisted(liveIdx, toPath, nav.to.url.pathname || '/')) {
        baseHistoryIndex = liveIdx;
        stack = [toPath];
        cursor = 0;
        entryReferrerPath = env.getHistoryLength() > 1 ? parseSafeSameOriginReferrer(env.getReferrer(), nav.to.url.href) : null;
      }
      return commit();
    }

    if (nav.type === 'popstate') {
      if (liveIdx !== null && baseHistoryIndex !== null) {
        const nextCursor = liveIdx - baseHistoryIndex;
        if (nextCursor >= 0) place(nextCursor, toPath, false);
        else {
          baseHistoryIndex = liveIdx;
          stack = [toPath, ...new Array<string>(Math.max(0, -nextCursor - 1)).fill(''), ...stack];
          cursor = 0;
          entryReferrerPath = null;
        }
      } else {
        const delta = typeof nav.delta === 'number' && Number.isFinite(nav.delta) ? Math.trunc(nav.delta) : -1;
        place(cursor + delta, toPath, false);
      }
      return commit();
    }

    if (liveIdx !== null && baseHistoryIndex !== null && liveIdx - baseHistoryIndex >= cursor) {
      const nextCursor = liveIdx - baseHistoryIndex;
      place(nextCursor, toPath, nextCursor > cursor);
      return commit();
    }
    place(nav.from?.url ? cursor + 1 : 0, toPath, true);
    commit();
  }

  function recordShallowNavigation(kind: 'push' | 'replace', url: string | URL): void {
    const toPath = normalizeInternalUrl(url);
    const liveIdx = readHistoryIndex(env.getHistoryState());
    if (!initialized) {
      initialized = true;
      const curHref = env.getCurrentHref();
      baseHistoryIndex = liveIdx !== null ? liveIdx - (kind === 'push' ? 1 : 0) : null;
      stack = kind === 'push' ? [curHref ? normalizeInternalUrl(curHref) : '/', toPath] : [toPath];
      cursor = kind === 'push' ? 1 : 0;
    } else if (liveIdx !== null && baseHistoryIndex !== null) {
      place(liveIdx - baseHistoryIndex, toPath, kind === 'push');
    } else {
      place(kind === 'push' ? cursor + 1 : Math.max(0, cursor), toPath, kind === 'push');
    }
    commit();
  }

  const canGoBackInApp = (): boolean => {
    syncFromHistory(false);
    return initialized && (cursor > 0 || (cursor === 0 && entryReferrerPath !== null));
  };

  return {
    onAfterNavigate,
    recordShallowNavigation,
    syncFromHistory,
    getDepth: () => { syncFromHistory(false); return Math.max(0, cursor); },
    canGoBackInApp,
    getPreviousInternalUrl: () => {
      syncFromHistory(false);
      if (!initialized) return null;
      if (cursor > 0) return stack[cursor - 1]?.startsWith('/') ? stack[cursor - 1] : null;
      return cursor === 0 ? entryReferrerPath : null;
    },
    getStack: () => stack.slice(),
    handleBackClick: (ev) => {
      if (ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || !canGoBackInApp()) return false;
      ev.preventDefault();
      env.historyBack();
      return true;
    },
    subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    reset: () => { stack = []; cursor = -1; baseHistoryIndex = null; entryReferrerPath = null; initialized = false; },
  };
}

const defaultTracker = createNavigationTracker();
export const recordAfterNavigate = (nav: NavigationEventLike): void => defaultTracker.onAfterNavigate(nav);
export const recordShallowNavigation = (kind: 'push' | 'replace', url: string | URL): void => defaultTracker.recordShallowNavigation(kind, url);
export const syncNavigationHistory = (): void => defaultTracker.syncFromHistory(true);
export const getInAppDepth = (): number => defaultTracker.getDepth();
export const canGoBackInApp = (): boolean => defaultTracker.canGoBackInApp();
export const getPreviousInternalUrl = (): string | null => defaultTracker.getPreviousInternalUrl();
export const handleBackClick = (event: BackClickEventLike): boolean => defaultTracker.handleBackClick(event);
export const subscribeNavigation = (listener: () => void): (() => void) => defaultTracker.subscribe(listener);
export const resetNavigationHistoryForTest = (): void => defaultTracker.reset();
