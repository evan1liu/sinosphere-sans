import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  THEME_COLOR_DARK,
  THEME_COLOR_LIGHT,
  THEME_STORAGE_KEY,
  applyResolvedThemeToDom,
  loadStoredThemeMode,
  parseThemeMode,
  resolveTheme,
  saveStoredThemeMode,
} from '$lib/utils/theme';
import { getDictionary } from '$lib/server/i18n';
import type { LangCode } from '$lib/types';

function makeMemoryStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
}

describe('System-default dark mode (`R486`)', () => {
  it('defaults to system mode and resolves dynamically from prefers-color-scheme', () => {
    const empty = makeMemoryStorage();
    expect(loadStoredThemeMode(empty)).toBe('system');
    expect(parseThemeMode(null)).toBe('system');
    expect(parseThemeMode('bogus')).toBe('system');

    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
  });

  it('honors explicit light and dark overrides regardless of system preference', () => {
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('dark', true)).toBe('dark');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('light', false)).toBe('light');
  });

  it('persists and reloads theme choice via ss_theme_v1 in localStorage', () => {
    const storage = makeMemoryStorage();
    saveStoredThemeMode('dark', storage);
    expect(storage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(loadStoredThemeMode(storage)).toBe('dark');

    saveStoredThemeMode('light', storage);
    expect(loadStoredThemeMode(storage)).toBe('light');

    saveStoredThemeMode('system', storage);
    expect(loadStoredThemeMode(storage)).toBe('system');
  });

  it('syncs dataset.theme, colorScheme, and theme-color meta tag on DOM apply', () => {
    const attrs = new Map<string, string>([['content', THEME_COLOR_LIGHT]]);
    const fakeDoc = {
      documentElement: { dataset: {} as Record<string, string>, style: { colorScheme: '' } },
      querySelector: (sel: string) =>
        sel === 'meta[name="theme-color"]'
          ? { setAttribute: (k: string, v: string) => attrs.set(k, v) }
          : null,
    } as unknown as Document;

    applyResolvedThemeToDom('dark', fakeDoc);
    expect(fakeDoc.documentElement.dataset.theme).toBe('dark');
    expect(fakeDoc.documentElement.style.colorScheme).toBe('dark');
    expect(attrs.get('content')).toBe(THEME_COLOR_DARK);

    applyResolvedThemeToDom('light', fakeDoc);
    expect(fakeDoc.documentElement.dataset.theme).toBe('light');
    expect(fakeDoc.documentElement.style.colorScheme).toBe('light');
    expect(attrs.get('content')).toBe(THEME_COLOR_LIGHT);
  });

  it('embeds zero-flash inline theme boot script & color-scheme meta in src/app.html', () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'src/app.html'), 'utf8');
    expect(html).toContain('<meta name="color-scheme" content="light dark" />');
    expect(html).toContain('<meta name="theme-color"');
    expect(html).toContain(THEME_STORAGE_KEY);
    expect(html).toContain('prefers-color-scheme: dark');
    expect(html).toContain('dataset.theme');
    expect(html).toContain(THEME_COLOR_DARK);
    expect(html).toContain(THEME_COLOR_LIGHT);
    // Boot script must run before %sveltekit.head% (where CSS links are injected)
    expect(html.indexOf(THEME_STORAGE_KEY)).toBeLessThan(html.indexOf('%sveltekit.head%'));
  });

  it('provides localized Appearance / System / Light / Dark strings across all 5 languages with zero middle dots', () => {
    const langs: LangCode[] = ['en', 'zh-TW', 'zh-CN', 'ja', 'ko'];
    for (const lang of langs) {
      const dict = getDictionary(lang);
      for (const key of ['themeLabel', 'themeSystem', 'themeLight', 'themeDark'] as const) {
        expect(dict[key], `missing ${lang}.${key}`).toBeTruthy();
        expect(dict[key]).not.toContain('·');
      }
    }
  });
});
