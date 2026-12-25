const KEY = 'sinosphere_anon_id';
const COOKIE = 'ss_uid';
const VALID = /^[a-zA-Z0-9_-]{6,48}$/;
let cached: string | null = null;
let pendingSync: string | null = null;

export const isValidAnonId = (id: unknown): id is string => typeof id === 'string' && VALID.test(id);
export const ownerIdFromAnon = (id: string): string => `anon_${isValidAnonId(id) ? id : getAnonIdSync()}`;

function readCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const hit = String(document.cookie || '')
    .split(';')
    .map((s) => s.trim())
    .find((s) => s.startsWith(`${COOKIE}=`));
  if (!hit) return null;
  try {
    const v = decodeURIComponent(hit.slice(COOKIE.length + 1));
    return isValidAnonId(v) ? v : null;
  } catch {
    return null;
  }
}

function idbOp<T>(
  mode: IDBTransactionMode,
  fn: (st: IDBObjectStore, tx: IDBTransaction, resolve: (val: T | null) => void) => void
): Promise<T | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open('sinosphere_identity', 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv');
      };
      req.onsuccess = () => {
        try {
          const tx = req.result.transaction('kv', mode);
          fn(tx.objectStore('kv'), tx, resolve);
        } catch {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function persistLocal(id: string): void {
  if (!isValidAnonId(id)) return;
  cached = id;
  try {
    window.localStorage.setItem(KEY, id);
  } catch {
    // ignore storage restrictions
  }
  if (typeof document !== 'undefined') {
    const sec = window.location?.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${COOKIE}=${encodeURIComponent(id)}; Path=/; Max-Age=34560000; SameSite=Lax${sec}`;
  }
  void idbOp<void>('readwrite', (st, tx, done) => {
    st.put(id, KEY);
    tx.oncomplete = () => done(null);
    tx.onerror = () => done(null);
  });
}

export function getAnonIdSync(): string {
  if (typeof window === 'undefined') return 'guest_ssr';
  const m = String(window.location.hash || '').match(/^#sync=([a-zA-Z0-9_-]{6,48})$/);
  if (m) {
    pendingSync = m[1];
    try {
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    } catch {
      // ignore
    }
    persistLocal(m[1]);
    return m[1];
  }
  if (isValidAnonId(cached)) return cached;
  let id: string | null = null;
  try {
    const ls = window.localStorage.getItem(KEY);
    if (isValidAnonId(ls)) id = ls;
  } catch {
    // ignore
  }
  id = id || readCookie() || `g_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  persistLocal(id);
  return id;
}

export function adoptAnonId(id: string): string {
  if (!isValidAnonId(id)) return getAnonIdSync();
  persistLocal(id);
  return id;
}

export async function hydrateAnonId(): Promise<string> {
  if (typeof window === 'undefined') return 'guest_ssr';
  const forceSync = pendingSync;
  pendingSync = null;
  const current = forceSync || getAnonIdSync();
  const idbId = forceSync
    ? null
    : await idbOp<string>('readonly', (st, _tx, done) => {
        const r = st.get(KEY);
        r.onsuccess = () => done(isValidAnonId(r.result) ? r.result : null);
        r.onerror = () => done(null);
      });
  const candidate = forceSync || (idbId && idbId !== current ? idbId : current);
  try {
    const qs = new URLSearchParams({ anonId: candidate, ...(forceSync ? { force: '1' } : {}) });
    const data = (await fetch(`/api/identity?${qs}`, { credentials: 'same-origin' }).then((r) => r.json())) as {
      ok?: boolean;
      anonId?: string;
    };
    if (data?.ok && isValidAnonId(data.anonId)) {
      persistLocal(data.anonId);
      return data.anonId;
    }
  } catch {
    // offline fallback
  }
  persistLocal(candidate);
  return candidate;
}

export function buildSyncUrl(anonId?: string): string {
  const id = isValidAnonId(anonId) ? anonId : getAnonIdSync();
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://sinosphere-sans.com';
  return `${origin}/#sync=${encodeURIComponent(id)}`;
}

export function loadStoredNickname(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem('sinosphere_nickname') || '';
  } catch {
    return '';
  }
}

export function saveStoredNickname(name: string): string {
  const clean = String(name || '').trim().slice(0, 32);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem('sinosphere_nickname', clean);
    } catch {
      // ignore
    }
  }
  return clean;
}
