export type ThemeMode = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'ss_theme_v1';
export const THEME_COLOR_LIGHT = '#faf7f1';
export const THEME_COLOR_DARK = '#0d0d0c';

export const parseThemeMode = (raw: unknown): ThemeMode => (raw === 'light' || raw === 'dark' ? raw : 'system');
export const resolveTheme = (mode: ThemeMode, systemPrefersDark: boolean): ResolvedTheme =>
  mode === 'system' ? (systemPrefersDark ? 'dark' : 'light') : mode;

export function loadStoredThemeMode(storage: Pick<Storage, 'getItem'> | null | undefined = typeof window !== 'undefined' ? window.localStorage : null): ThemeMode {
  try { return storage ? parseThemeMode(storage.getItem(THEME_STORAGE_KEY)) : 'system'; } catch { return 'system'; }
}

export function saveStoredThemeMode(mode: ThemeMode, storage: Pick<Storage, 'setItem' | 'removeItem'> | null | undefined = typeof window !== 'undefined' ? window.localStorage : null): void {
  try { storage?.setItem(THEME_STORAGE_KEY, parseThemeMode(mode)); } catch { /* ignore private-mode quota */ }
}

export function getSystemPrefersDark(win: Window | null | undefined = typeof window !== 'undefined' ? window : null): boolean {
  try { return Boolean(win?.matchMedia?.('(prefers-color-scheme: dark)').matches); } catch { return false; }
}

export function applyResolvedThemeToDom(resolved: ResolvedTheme, doc: Document | null | undefined = typeof document !== 'undefined' ? document : null): void {
  if (!doc) return;
  if (doc.documentElement) {
    doc.documentElement.dataset.theme = resolved;
    doc.documentElement.style.colorScheme = resolved;
  }
  doc.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? THEME_COLOR_DARK : THEME_COLOR_LIGHT);
}
