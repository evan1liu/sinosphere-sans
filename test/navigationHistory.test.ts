import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { describe, expect, it, vi } from 'vitest';
import {
  createNavigationTracker,
  normalizeInternalUrl,
  parseSafeSameOriginReferrer,
  type BackClickEventLike,
  type NavigationEnv,
} from '$lib/utils/navigation';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://sinosphere-sans.com';
const u = (rel: string): URL => new URL(rel, ORIGIN);

function makeClick(overrides: Partial<BackClickEventLike> = {}): BackClickEventLike & { prevented: boolean } {
  return {
    button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, prevented: false,
    preventDefault() { this.prevented = true; },
    ...overrides,
  };
}

function makeMockEnv(opts: { historyIndex?: number | null; historyLength?: number; referrer?: string; href?: string; storage?: Map<string, string> } = {}) {
  const storage = opts.storage ?? new Map<string, string>();
  const backSpy = vi.fn();
  const state = {
    historyIndex: opts.historyIndex ?? null,
    historyLength: opts.historyLength ?? 1,
    referrer: opts.referrer ?? '',
    href: opts.href ?? `${ORIGIN}/`,
  };
  const env: NavigationEnv = {
    getHistoryState: () => (state.historyIndex !== null ? { 'sveltekit:history': state.historyIndex } : null),
    getHistoryLength: () => state.historyLength,
    getReferrer: () => state.referrer,
    getCurrentHref: () => state.href,
    historyBack: backSpy,
    readStorage: (k) => storage.get(k) ?? null,
    writeStorage: (k, v) => { storage.set(k, v); },
  };
  return { env, state, storage, backSpy };
}

describe('navigation history state machine ([R380] + [R325])', () => {
  it('tracks / -> /contributors -> /char/愛 -> Back -> Back -> Forward with exact stack & depth', () => {
    const { env, backSpy } = makeMockEnv();
    const nav = createNavigationTracker(env);

    nav.onAfterNavigate({ type: 'enter', from: null, to: { url: u('/') } });
    expect(nav.getDepth()).toBe(0);
    expect(nav.canGoBackInApp()).toBe(false);

    nav.onAfterNavigate({ type: 'link', from: { url: u('/') }, to: { url: u('/contributors') } });
    expect(nav.getDepth()).toBe(1);
    expect(nav.getPreviousInternalUrl()).toBe('/');

    nav.onAfterNavigate({ type: 'link', from: { url: u('/contributors') }, to: { url: u('/char/%E6%84%9B') } });
    expect(nav.getDepth()).toBe(2);
    expect(nav.getPreviousInternalUrl()).toBe('/contributors');

    const c1 = makeClick();
    expect(nav.handleBackClick(c1)).toBe(true);
    expect(c1.prevented).toBe(true);
    expect(backSpy).toHaveBeenCalledTimes(1);

    nav.onAfterNavigate({ type: 'popstate', from: { url: u('/char/%E6%84%9B') }, to: { url: u('/contributors') }, delta: -1 });
    expect(nav.getDepth()).toBe(1);
    expect(nav.getPreviousInternalUrl()).toBe('/');

    const c2 = makeClick();
    expect(nav.handleBackClick(c2)).toBe(true);
    expect(c2.prevented).toBe(true);
    expect(backSpy).toHaveBeenCalledTimes(2);

    nav.onAfterNavigate({ type: 'popstate', from: { url: u('/contributors') }, to: { url: u('/') }, delta: -1 });
    expect(nav.getDepth()).toBe(0);
    expect(nav.canGoBackInApp()).toBe(false);
    const c3 = makeClick();
    expect(nav.handleBackClick(c3)).toBe(false);
    expect(c3.prevented).toBe(false);
    expect(backSpy).toHaveBeenCalledTimes(2);

    // Browser Forward (+1, +1) restores depth & previous URL cleanly
    nav.onAfterNavigate({ type: 'popstate', from: { url: u('/') }, to: { url: u('/contributors') }, delta: 1 });
    expect(nav.getDepth()).toBe(1);
    nav.onAfterNavigate({ type: 'popstate', from: { url: u('/contributors') }, to: { url: u('/char/%E6%84%9B') }, delta: 1 });
    expect(nav.getDepth()).toBe(2);
    expect(nav.getPreviousInternalUrl()).toBe('/contributors');

    // Modified clicks never hijack <a> (Cmd/Ctrl/middle/Shift/Alt open fallback/previous link natively)
    for (const mod of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      const ev = makeClick(mod);
      expect(nav.handleBackClick(ev)).toBe(false);
      expect(ev.prevented).toBe(false);
    }
    expect(backSpy).toHaveBeenCalledTimes(2);
  });

  it('never calls history.back() on direct external landings (/char/愛, /contributors/anon_123, Stripe return)', () => {
    const directCases = [
      { path: '/char/%E6%84%9B', referrer: 'https://t.co/xyz123', historyLength: 4 },
      { path: '/char/%E6%84%9B', referrer: 'https://www.google.com/search?q=sinosphere', historyLength: 3 },
      { path: '/contributors/anon_123', referrer: '', historyLength: 1 },
      { path: '/donations?thanks=1', referrer: 'https://checkout.stripe.com/c/pay/cs_123', historyLength: 5 },
    ];
    for (const c of directCases) {
      const { env, backSpy } = makeMockEnv({ referrer: c.referrer, historyLength: c.historyLength, href: `${ORIGIN}${c.path}` });
      const nav = createNavigationTracker(env);
      nav.onAfterNavigate({ type: 'enter', from: null, to: { url: u(c.path) } });
      expect(nav.getDepth()).toBe(0);
      expect(nav.canGoBackInApp()).toBe(false);
      expect(nav.getPreviousInternalUrl()).toBeNull();
      const ev = makeClick();
      expect(nav.handleBackClick(ev)).toBe(false);
      expect(ev.prevented).toBe(false);
      expect(backSpy).not.toHaveBeenCalled();
    }

    // Same-origin referrer works ONLY when historyLength > 1 at enter, never in a new tab (historyLength === 1)
    const hardSameOrigin = makeMockEnv({ referrer: `${ORIGIN}/contributors?tab=top`, historyLength: 2, href: `${ORIGIN}/char/%E6%84%9B` });
    const hardNav = createNavigationTracker(hardSameOrigin.env);
    hardNav.onAfterNavigate({ type: 'enter', from: null, to: { url: u('/char/%E6%84%9B') } });
    expect(hardNav.canGoBackInApp()).toBe(true);
    expect(hardNav.getPreviousInternalUrl()).toBe('/contributors?tab=top');

    const newTab = makeMockEnv({ referrer: `${ORIGIN}/contributors`, historyLength: 1, href: `${ORIGIN}/char/%E6%84%9B` });
    const tabNav = createNavigationTracker(newTab.env);
    tabNav.onAfterNavigate({ type: 'enter', from: null, to: { url: u('/char/%E6%84%9B') } });
    expect(tabNav.canGoBackInApp()).toBe(false);
    newTab.state.historyLength = 2;
    tabNav.onAfterNavigate({ type: 'link', from: { url: u('/char/%E6%84%9B') }, to: { url: u('/char/%E5%BF%83') } });
    expect(tabNav.canGoBackInApp()).toBe(true);
    tabNav.onAfterNavigate({ type: 'popstate', from: { url: u('/char/%E5%BF%83') }, to: { url: u('/char/%E6%84%9B') }, delta: -1 });
    expect(tabNav.canGoBackInApp()).toBe(false);
    expect(parseSafeSameOriginReferrer(`${ORIGIN}/char/%E6%84%9B`, `${ORIGIN}/char/%E6%84%9B`)).toBeNull();
    expect(normalizeInternalUrl('/?tab=tw#hash')).toBe('/?tab=tw');
  });

  it('handles SvelteKit history indices across shallow pushState, replaceState goto, reloads, and external re-entry', () => {
    const storage = new Map<string, string>();
    const T0 = 1_750_000_000_000;
    const mock = makeMockEnv({ historyIndex: T0, historyLength: 2, href: `${ORIGIN}/`, storage });
    const nav = createNavigationTracker(mock.env);

    nav.onAfterNavigate({ type: 'enter', from: null, to: { url: u('/') } });
    mock.state.historyIndex = T0 + 1;
    mock.state.href = `${ORIGIN}/?tab=tw`;
    nav.recordShallowNavigation('push', '/?tab=tw');
    expect(nav.getDepth()).toBe(1);

    mock.state.historyIndex = T0 + 2;
    mock.state.href = `${ORIGIN}/contributors`;
    nav.onAfterNavigate({ type: 'link', from: { url: u('/?tab=tw') }, to: { url: u('/contributors') } });
    expect(nav.getPreviousInternalUrl()).toBe('/?tab=tw');

    mock.state.historyIndex = T0 + 3;
    mock.state.href = `${ORIGIN}/contributors?tab=top`;
    nav.onAfterNavigate({ type: 'goto', from: { url: u('/contributors') }, to: { url: u('/contributors?tab=top') } });

    mock.state.historyIndex = T0 + 4;
    mock.state.href = `${ORIGIN}/contributors/anon_1`;
    nav.onAfterNavigate({ type: 'link', from: { url: u('/contributors?tab=top') }, to: { url: u('/contributors/anon_1') } });

    mock.state.historyIndex = T0 + 5;
    mock.state.href = `${ORIGIN}/char/%E6%84%9B`;
    nav.onAfterNavigate({ type: 'link', from: { url: u('/contributors/anon_1') }, to: { url: u('/char/%E6%84%9B') } });
    expect(nav.getDepth()).toBe(5);
    expect(nav.getPreviousInternalUrl()).toBe('/contributors/anon_1');

    // Page reload on /char/愛 restores exact depth from sessionStorage + history.state
    const reloaded = createNavigationTracker(mock.env);
    reloaded.onAfterNavigate({ type: 'enter', from: null, to: { url: u('/char/%E6%84%9B') } });
    expect(reloaded.getDepth()).toBe(5);
    expect(reloaded.getPreviousInternalUrl()).toBe('/contributors/anon_1');

    // Shallow popstate back to / syncs depth to 0 without afterNavigate
    mock.state.historyIndex = T0;
    mock.state.href = `${ORIGIN}/`;
    expect(reloaded.getDepth()).toBe(0);
    expect(reloaded.canGoBackInApp()).toBe(false);

    // Re-entering later from Google resets depth to 0; replaceState goto keeps depth 0
    mock.state.historyIndex = T0 + 60_000;
    mock.state.referrer = 'https://www.google.com/';
    mock.state.href = `${ORIGIN}/char/%E6%84%9B`;
    const externalReentry = createNavigationTracker(mock.env);
    externalReentry.onAfterNavigate({ type: 'enter', from: null, to: { url: u('/char/%E6%84%9B') } });
    expect(externalReentry.getDepth()).toBe(0);
    externalReentry.onAfterNavigate({ type: 'goto', from: { url: u('/char/%E6%84%9B') }, to: { url: u('/about') } });
    expect(externalReentry.getDepth()).toBe(0);
    expect(externalReentry.canGoBackInApp()).toBe(false);
  });

  it('mounts <BackButton> across ALL 7 secondary pages with zero hardcoded page-back-btn links and wires +page/+layout', () => {
    const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const directPages: Array<[string, string]> = [
      ['src/routes/char/[char]/+page.svelte', 'fallbackHref="/"'],
      ['src/routes/contributors/[id]/+page.svelte', 'fallbackHref="/contributors"'],
      ['src/routes/contributors/+page.svelte', 'fallbackHref="/"'],
      ['src/routes/about/+page.svelte', 'fallbackHref="/"'],
      ['src/routes/donations/+page.svelte', 'fallbackHref="/"'],
    ];
    for (const [rel, expectedFallback] of directPages) {
      const src = read(rel);
      expect(src).toContain('<BackButton');
      expect(src).toContain(expectedFallback);
      expect(() => compile(src, { filename: rel, generate: 'server' })).not.toThrow();
      expect(() => compile(src, { filename: rel, generate: 'client' })).not.toThrow();
    }

    for (const rel of ['src/routes/letter/+page.svelte', 'src/routes/l/[id]/+page.svelte']) {
      expect(read(rel)).toContain('<LetterView');
    }
    const letterViewSrc = read('src/lib/components/LetterView.svelte');
    expect(letterViewSrc).toContain('<BackButton');
    expect(letterViewSrc).toContain('fallbackHref="/"');
    expect(() => compile(letterViewSrc, { filename: 'src/lib/components/LetterView.svelte', generate: 'client' })).not.toThrow();

    const backBtnSrc = read('src/lib/components/BackButton.svelte');
    expect(backBtnSrc).toContain('page-back-btn');
    expect(backBtnSrc).toContain('handleBackClick');
    expect(() => compile(backBtnSrc, { filename: 'src/lib/components/BackButton.svelte', generate: 'server' })).not.toThrow();
    expect(() => compile(backBtnSrc, { filename: 'src/lib/components/BackButton.svelte', generate: 'client' })).not.toThrow();

    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]
      );
    for (const file of [...walk(path.join(ROOT, 'src/routes')), ...walk(path.join(ROOT, 'src/lib/components'))].filter((p) => p.endsWith('.svelte'))) {
      expect(fs.readFileSync(file, 'utf8'), path.relative(ROOT, file)).not.toMatch(/<a\b[^>]*class="[^"]*page-back-btn/);
    }

    const layoutSrc = read('src/routes/+layout.svelte');
    expect(layoutSrc).toContain('recordAfterNavigate(nav)');
    expect(layoutSrc).toContain("window.addEventListener('popstate', syncNavigationHistory)");

    const homeSrc = read('src/routes/+page.svelte');
    expect(homeSrc).toContain('homeGroup: next');
    expect(homeSrc).toContain('homeScript: nextScript');
    expect(homeSrc).toContain('modalPushed: true');
    expect(homeSrc).toContain('if (page.state.modalPushed)');
    expect(() => compile(homeSrc, { filename: 'src/routes/+page.svelte', generate: 'server' })).not.toThrow();
    expect(() => compile(homeSrc, { filename: 'src/routes/+page.svelte', generate: 'client' })).not.toThrow();
  });
});
