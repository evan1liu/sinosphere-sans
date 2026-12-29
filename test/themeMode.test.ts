import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  THEME_COLOR_DARK, THEME_COLOR_LIGHT, THEME_STORAGE_KEY,
  applyResolvedThemeToDom, loadStoredThemeMode, parseThemeMode, resolveTheme, saveStoredThemeMode,
} from '$lib/utils/theme';
import { getDictionary } from '$lib/server/i18n';
import { resolveDefaultLetterPaper } from '$lib/domain/letterThemes';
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
    expect(loadStoredThemeMode(makeMemoryStorage())).toBe('system');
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
    for (const mode of ['dark', 'light', 'system'] as const) {
      saveStoredThemeMode(mode, storage);
      expect(storage.getItem(THEME_STORAGE_KEY)).toBe(mode);
      expect(loadStoredThemeMode(storage)).toBe(mode);
    }
  });

  it('syncs dataset.theme, colorScheme, and theme-color meta tag on DOM apply', () => {
    const attrs = new Map<string, string>([['content', THEME_COLOR_LIGHT]]);
    const fakeDoc = {
      documentElement: { dataset: {} as Record<string, string>, style: { colorScheme: '' } },
      querySelector: (sel: string) =>
        sel === 'meta[name="theme-color"]' ? { setAttribute: (k: string, v: string) => attrs.set(k, v) } : null,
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
    for (const needle of ['<meta name="color-scheme" content="light dark" />', '<meta name="theme-color"', THEME_STORAGE_KEY, 'prefers-color-scheme: dark', 'dataset.theme', THEME_COLOR_DARK, THEME_COLOR_LIGHT]) {
      expect(html).toContain(needle);
    }
    expect(html.indexOf(THEME_STORAGE_KEY)).toBeLessThan(html.indexOf('%sveltekit.head%'));
  });

  it('provides localized Appearance / System / Light / Dark strings across all 5 languages with zero middle dots', () => {
    for (const lang of ['en', 'zh-TW', 'zh-CN', 'ja', 'ko'] as LangCode[]) {
      const dict = getDictionary(lang);
      for (const key of ['themeLabel', 'themeSystem', 'themeLight', 'themeDark'] as const) {
        expect(dict[key], `missing ${lang}.${key}`).toBeTruthy();
        expect(dict[key]).not.toContain('·');
      }
    }
  });

  it('uses dark-surface control & pill tokens instead of inverting buttons to white slabs', () => {
    const root = process.cwd();
    const themeCss = fs.readFileSync(path.join(root, 'src/lib/styles/theme.css'), 'utf8');
    expect((themeCss.match(/--btn-primary-bg:\s*#2a2824;/g) || []).length).toBe(2);
    expect((themeCss.match(/--pill-active-bg:\s*#2e2b26;/g) || []).length).toBe(2);
    expect((themeCss.match(/--btn-primary-ink:\s*#f5f0e6;/g) || []).length).toBe(2);
    for (const rel of ['src/lib/styles/index.css', 'src/lib/styles/tokens.css', 'src/lib/styles/header.css', 'src/lib/styles/explore.css', 'src/lib/styles/modal.css', 'src/lib/styles/charDetail.css', 'src/lib/styles/playStudio.css', 'src/lib/styles/theme.css', 'src/lib/styles/regionalShowdown.css', 'src/lib/styles/historical.css', 'src/lib/styles/letter.css', 'src/lib/components/StrokeOrderVariants.svelte', 'src/routes/about/+page.svelte']) {
      expect(fs.readFileSync(path.join(root, rel), 'utf8'), `${rel} must not use color: var(--on-ink)`).not.toContain('color: var(--on-ink)');
    }
  });
});


describe('letter paper dark-mode defaults', () => {
  it('uses night for dark mode and tracks theme until a paper is explicitly picked', () => {
    expect(resolveDefaultLetterPaper(true)).toBe('night');
    expect(resolveDefaultLetterPaper(false)).toBe('washi');
    const root = process.cwd();
    const letter = fs.readFileSync(path.join(root, 'src/lib/components/LetterView.svelte'), 'utf8');
    const personal = fs.readFileSync(path.join(root, 'src/lib/components/PersonalFontLetterStudio.svelte'), 'utf8');
    expect(letter).toContain('if (!paperUserPicked && !isReading) paper = resolveDefaultLetterPaper(appState.isDark)');
    expect(letter).toContain('paperUserPicked = true');
    expect(letter).toContain('paper = initialLetter?.paper || resolveDefaultLetterPaper(appState.isDark)');
    expect(personal).toContain('if (!paperUserPicked) paper = resolveDefaultLetterPaper(appState.isDark)');
    expect(personal).toContain('paperUserPicked = true');
  });
});
