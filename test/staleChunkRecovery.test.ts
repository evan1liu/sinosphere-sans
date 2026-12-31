import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_GUARD_KEY,
  getErrorPageCopy,
  isStaleChunkError,
  recoverFromStaleChunk,
  resetChunkRecoveryForTest,
} from '$lib/utils/chunkRecovery';
import { handleError } from '../src/hooks.client';
import svelteConfig from '../svelte.config.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    map,
  };
}

describe('isStaleChunkError', () => {
  it('matches Safari, Chrome, Firefox, Webpack, and Vite chunk/CSS preload errors', () => {
    const positives: unknown[] = [
      new TypeError('Failed to fetch dynamically imported module: https://sinosphere-sans.com/_app/immutable/nodes/5.abc.js'),
      new TypeError('Importing a module script failed.'),
      new TypeError('error loading dynamically imported module: https://sinosphere-sans.com/_app/immutable/chunks/x.js'),
      new Error('Unable to preload CSS for /_app/immutable/assets/5.def.css'),
      Object.assign(new Error('missing chunk'), { name: 'ChunkLoadError' }),
      new Error('Loading chunk 14 failed.'),
      new Error('Loading CSS chunk 7 failed.'),
      new Error('Failed to load module script: Expected a JavaScript module script'),
      'TypeError: Failed to resolve dynamically imported module',
      { type: 'vite:preloadError', payload: new Error('preload failed') },
      { reason: new TypeError('Importing a module script failed.') },
      { error: new Error('Unable to preload CSS for /_app/immutable/assets/app.css') },
      new Error('Wrapper failure', { cause: new TypeError('Failed to fetch dynamically imported module') }),
    ];
    for (const err of positives) {
      expect(isStaleChunkError(err), `expected true for ${String(err)}`).toBe(true);
    }
  });

  it('returns false for ordinary JS errors, API errors, and cyclic objects', () => {
    const cyclic: Record<string, unknown> = { message: 'Ordinary failure' };
    cyclic.cause = cyclic;
    const negatives: unknown[] = [
      new TypeError("Cannot read properties of undefined (reading 'meanStrokes')"),
      new ReferenceError('foo is not defined'),
      new SyntaxError("Unexpected token '<'"),
      new Error('HTTP 500 Internal Server Error'),
      new Error('Failed to fetch'),
      { status: 500, message: 'Internal Error' },
      cyclic, null, undefined, 42, '', {},
    ];
    for (const err of negatives) {
      expect(isStaleChunkError(err), `expected false for ${String(err)}`).toBe(false);
    }
  });
});

describe('recoverFromStaleChunk', () => {
  beforeEach(() => resetChunkRecoveryForTest());

  it('triggers one reload and suppresses repeats within the 15s loop guard window', () => {
    const storage = createMemoryStorage();
    const navigate = vi.fn();
    const base = { storage, navigate, currentHref: 'https://sinosphere-sans.com/' };

    expect(recoverFromStaleChunk('/about', { ...base, now: 100_000 })).toBe(true);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith('https://sinosphere-sans.com/about');
    expect(storage.getItem(CHUNK_RELOAD_GUARD_KEY)).toBe('100000');

    expect(recoverFromStaleChunk('/about', { ...base, now: 100_000 + CHUNK_RELOAD_COOLDOWN_MS - 1 })).toBe(false);
    expect(navigate).toHaveBeenCalledTimes(1);

    expect(recoverFromStaleChunk('/contributors?page=2', { ...base, now: 100_000 + CHUNK_RELOAD_COOLDOWN_MS })).toBe(true);
    expect(navigate).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenLastCalledWith('https://sinosphere-sans.com/contributors?page=2');
  });

  it('prevents open redirects by falling back to currentHref for cross-origin or unsafe URLs', () => {
    const badTargets = [
      'https://evil.example/phish',
      'http://sinosphere-sans.com/about',
      '//evil.example/about',
      '\\\\evil.example/about',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
    ];
    for (const bad of badTargets) {
      const navigate = vi.fn();
      const ok = recoverFromStaleChunk(bad, {
        storage: createMemoryStorage(),
        now: 200_000,
        navigate,
        currentHref: 'https://sinosphere-sans.com/char/%E6%84%9B',
      });
      expect(ok).toBe(true);
      expect(navigate).toHaveBeenCalledWith('https://sinosphere-sans.com/char/%E6%84%9B');
    }
  });

  it('handles throwing or unavailable sessionStorage safely with an in-memory cooldown guard', () => {
    const throwingStorage = {
      getItem: () => { throw new Error('SecurityError'); },
      setItem: () => { throw new Error('QuotaExceededError'); },
    };
    const nav1 = vi.fn();
    expect(recoverFromStaleChunk('/about', { storage: throwingStorage, now: 300_000, navigate: nav1, currentHref: 'https://sinosphere-sans.com/' })).toBe(true);
    expect(recoverFromStaleChunk('/about', { storage: throwingStorage, now: 305_000, navigate: nav1, currentHref: 'https://sinosphere-sans.com/' })).toBe(false);
    expect(nav1).toHaveBeenCalledTimes(1);

    const navNull = vi.fn();
    expect(recoverFromStaleChunk(undefined, { storage: null, now: 400_000, navigate: navNull, currentHref: 'https://sinosphere-sans.com/about' })).toBe(true);
    expect(recoverFromStaleChunk(undefined, { storage: null, now: 401_000, navigate: navNull, currentHref: 'https://sinosphere-sans.com/about' })).toBe(false);
    expect(navNull).toHaveBeenCalledTimes(1);
  });
});

describe('getErrorPageCopy', () => {
  it('returns accurate localized 500 copy in all 5 languages without 404 wording or middle-dots', () => {
    for (const lang of ['en', 'zh-TW', 'zh-CN', 'ja', 'ko'] as const) {
      const copy500 = getErrorPageCopy(lang, 500);
      const copy404 = getErrorPageCopy(lang, 404);
      expect(copy500.title.length).toBeGreaterThan(0);
      expect(copy500.desc.length).toBeGreaterThan(0);
      expect(copy500.reloadLabel.length).toBeGreaterThan(0);
      expect(copy500.desc).not.toBe(copy404.desc);
      expect(copy500.desc).not.toContain('找不到此字符、信件或頁面');
      expect(`${copy500.title}${copy500.desc}${copy500.reloadLabel}`).not.toContain('·');
      expect(`${copy404.title}${copy404.desc}${copy404.reloadLabel}`).not.toContain('·');
    }
    expect(getErrorPageCopy('zh-HK', 500)).toEqual(getErrorPageCopy('zh-TW', 500));
    expect(getErrorPageCopy('unknown', 500)).toEqual(getErrorPageCopy('en', 500));
  });
});

describe('SvelteKit stale-chunk recovery wiring', () => {
  it('configures version polling and no-store _headers rule in svelte.config.js', () => {
    expect(svelteConfig.kit?.version?.pollInterval).toBe(30_000);
    const src = readRepoFile('svelte.config.js');
    expect(src).toContain('/_app/version.json');
    expect(src).toContain('Cache-Control: no-store, no-cache, must-revalidate');
    expect(src).toContain('existsSync(headersPath)');
  });

  it('wires src/hooks.client.ts handleError to auto-recover only on stale chunk errors', () => {
    const assign = vi.fn();
    const storage = createMemoryStorage();
    vi.stubGlobal('window', { location: { href: 'https://sinosphere-sans.com/about', assign }, sessionStorage: storage });
    try {
      const event = { url: new URL('https://sinosphere-sans.com/about'), params: {}, route: { id: '/about' as const } };
      expect(handleError({ error: new TypeError("Cannot read properties of undefined (reading 'x')"), event, status: 500, message: 'Internal Error' }))
        .toEqual({ message: 'Internal Error' });
      expect(assign).not.toHaveBeenCalled();

      expect(handleError({ error: new TypeError('Importing a module script failed.'), event, status: 500, message: 'Internal Error' }))
        .toEqual({ message: 'Internal Error' });
      expect(assign).toHaveBeenCalledTimes(1);
      expect(assign).toHaveBeenCalledWith('https://sinosphere-sans.com/about');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('wires +layout.svelte, about/+page.server.ts, and +error.svelte correctly', () => {
    const layoutSrc = readRepoFile('src/routes/+layout.svelte');
    expect(layoutSrc).toContain("import { afterNavigate, beforeNavigate } from '$app/navigation'");
    expect(layoutSrc).toContain("import { updated } from '$app/state'");
    expect(layoutSrc).toContain('updated.current && !willUnload && to?.url');
    expect(layoutSrc).toContain('window.location.href = to.url.href');
    expect(layoutSrc).toContain("window.addEventListener('vite:preloadError'");
    expect(layoutSrc).toContain("window.addEventListener('unhandledrejection'");
    expect(layoutSrc).toContain("window.removeEventListener('vite:preloadError'");
    expect(layoutSrc).toContain("window.removeEventListener('unhandledrejection'");
    expect(layoutSrc).toContain("document.addEventListener('visibilitychange', onVisibilityChange)");
    expect(layoutSrc).toContain("document.removeEventListener('visibilitychange', onVisibilityChange)");
    expect(layoutSrc).toContain("document.visibilityState === 'visible'");
    expect(layoutSrc).toContain('updated.check()');

    const modalSrc = readRepoFile('src/lib/components/DrawingSessionModal.svelte');
    expect(modalSrc).toContain('updated.check()');
    expect(modalSrc).toContain('recoverFromStaleChunk(window.location.href)');
    expect(layoutSrc).toContain("import('$lib/components/DrawStudioModal.svelte')");
    expect(layoutSrc).toContain('if (isStaleChunkError(err)) recoverFromStaleChunk(window.location.href)');

    const aboutServerSrc = readRepoFile('src/routes/about/+page.server.ts');
    expect(aboutServerSrc).toContain("fetchGlyphDetail(locals.upstreamOrigin, 'U+611B', locals.db, locals.ctx)");
    expect(aboutServerSrc).toContain('.catch(');
    expect(aboutServerSrc).toContain('return { glyph: null }');

    const errorSrc = readRepoFile('src/routes/+error.svelte');
    expect(errorSrc).toContain('getErrorPageCopy(appState.lang, page.status)');
    expect(errorSrc).toContain("isNotFound ? t(appState.dict, 'notFoundDesc') : errorCopy.desc");
    expect(errorSrc).toContain('updated');
    expect(errorSrc).toContain('page.status >= 500');
    expect(errorSrc).toContain('recoverFromStaleChunk(window.location.href)');
    expect(errorSrc).toContain('window.location.reload()');
    expect(errorSrc).not.toContain('·');
  });
});
