/**
 * System-default theme persistence & DOM synchronization (`R486`).
 * Default is always `'system'` so the site respects `prefers-color-scheme` automatically.
 */

export type ThemeMode = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'ss_theme_v1';
export const THEME_COLOR_LIGHT = '#faf7f1';
export const THEME_COLOR_DARK = '#0d0d0c';

export function parseThemeMode(raw: unknown): ThemeMode {
  return raw === 'light' || raw === 'dark' ? raw : 'system';
}

export function resolveTheme(mode: ThemeMode, systemPrefersDark: boolean): ResolvedTheme {
  if (mode === 'dark') return 'dark';
  if (mode === 'light') return 'light';
  return systemPrefersDark ? 'dark' : 'light';
}

export function loadStoredThemeMode(
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof window !== 'undefined' ? window.localStorage : null
): ThemeMode {
  if (!storage) return 'system';
  try {
    return parseThemeMode(storage.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'system';
  }
}

export function saveStoredThemeMode(
  mode: ThemeMode,
  storage: Pick<Storage, 'setItem' | 'removeItem'> | null | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : null
): void {
  if (!storage) return;
  try {
    const clean = parseThemeMode(mode);
    storage.setItem(THEME_STORAGE_KEY, clean);
  } catch {
    // Ignore private browsing / storage quota restrictions
  }
}

export function getSystemPrefersDark(win: Window | null | undefined = typeof window !== 'undefined' ? window : null): boolean {
  if (!win || typeof win.matchMedia !== 'function') return false;
  try {
    return Boolean(win.matchMedia('(prefers-color-scheme: dark)').matches);
  } catch {
    return false;
  }
}

export function applyResolvedThemeToDom(
  resolved: ResolvedTheme,
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : null
): void {
  if (!doc) return;
  const root = doc.documentElement;
  if (root) {
    root.dataset.theme = resolved;
    root.style.colorScheme = resolved;
  }
  const meta = doc.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', resolved === 'dark' ? THEME_COLOR_DARK : THEME_COLOR_LIGHT);
  }
}
