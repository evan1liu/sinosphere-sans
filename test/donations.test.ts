import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { readIndexCss } from './helpers/readCss';
import * as donationsMod from '$lib/domain/donations';
import { LANGUAGES, STRINGS, t } from '$lib/server/i18n';
import { checkAnonRateLimit, resetWorkerCachesForTest } from '$lib/server/api/routerCache';
import { queryDailyMetrics } from '$lib/server/api/telemetry';
import type { AnalyticsEngineDataPoint, D1Database, D1PreparedStatement, ExecutionCtx } from '$lib/server/api/d1Types';
import { POST as donateCheckoutPost } from '../src/routes/api/donate/checkout/+server';

const {
  DONATION_UI_COPY,
  STRIPE_DONATION_PRODUCT_NAME,
  currencyForLangSwitch,
  defaultCurrencyForLang,
  detectDonationCurrency,
  formatDonationAmount,
  getStripeDonationUrl,
  isInAppBrowser,
  isValidDonationUrl,
  isValidStripeCheckoutUrl,
  toStripeLocale,
  toStripeMinorUnits,
  validateDonationAmount,
} = donationsMod;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('donations & 5-language copy parity (531eeae)', () => {
  it('exports valid Stripe URL and isInAppBrowser detection without invented monthly goals', () => {
    expect('MONTHLY_GOAL_USD' in donationsMod).toBe(false);
    expect('MONTHLY_RAISED_USD' in donationsMod).toBe(false);
    expect(getStripeDonationUrl()).toBe('https://buy.stripe.com/4gM00c5vf9q02TU7vugbm01');
    expect(isValidDonationUrl('https://buy.stripe.com/test')).toBe(true);
    expect(isValidDonationUrl('http://insecure.test')).toBe(false);
    expect(isValidDonationUrl('not-a-url')).toBe(false);

    const inAppUas = [
      'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/21F79 Twitter for iPhone',
      'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124.0 Mobile Safari/537.36 TwitterAndroid',
      'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/22A3354 X/10.50',
      'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 KAKAOTALK 10.6.1',
      'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 Safari Line/14.2.0',
      'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/21F79 Instagram 330.0',
      'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 [FBAN/FBIOS;FBAV/450.0]',
      'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 [FBAV/460.0.0.34.89;]',
      'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/21E219 Barcelona 324.0',
      'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 MicroMessenger/8.0.48',
      'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 NAVER(inapp; search; 12.6)',
      'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 DaumApps/7.10.2',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 Chrome/125.0.0.0 Mobile Safari/537.36',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83',
    ];
    for (const ua of inAppUas) expect(isInAppBrowser(ua)).toBe(true);

    const normalUas = [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1',
      'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 CriOS/125.0 Mobile/15E148 Safari/604.1',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/125.0.0.0 Mobile Safari/537.36',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 Version/17.5 Safari/605.1.15',
      'Mozilla/5.0 (X11; Linux x86_64; rv:126.0) Gecko/20100101 Firefox/126.0',
      'Twitterbot/1.0', 'facebookexternalhit/1.1', 'kakaotalk-scrap/1.0',
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', '',
    ];
    for (const ua of normalUas) expect(isInAppBrowser(ua)).toBe(false);

    const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    try {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: undefined });
      expect(isInAppBrowser()).toBe(false);
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 DaumApps/7.10' } });
      expect(isInAppBrowser()).toBe(true);
    } finally {
      if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
      else delete (globalThis as { navigator?: unknown }).navigator;
    }
  });

  it('ships calm zero-price donation copy [R421], @evan123liu X link, WebView hint, decluttered nav, and clean Svelte UI wiring', () => {
    const expectedSupport: Record<string, string> = { en: 'Support', 'zh-TW': '贊助', 'zh-HK': '贊助', 'zh-CN': '支持', ja: '応援', ko: '후원' };
    const expectedNavContrib: Record<string, string> = { en: 'Contributors', 'zh-TW': '參與者', 'zh-HK': '參與者', 'zh-CN': '参与者', ja: '参加者', ko: '참여자' };
    const expectedTabRecent: Record<string, string> = { en: 'Recent', 'zh-TW': '最新書寫', 'zh-HK': '最新書寫', 'zh-CN': '最新书写', ja: '最近の投稿', ko: '최근 참여' };
    const expectedTabTop: Record<string, string> = { en: 'Top Contributors', 'zh-TW': '書寫排行', 'zh-HK': '書寫排行', 'zh-CN': '书写排行', ja: 'ランキング', ko: '참여 랭킹' };
    const expectedLangLabel: Record<string, string> = { en: 'Language', 'zh-TW': '語言', 'zh-HK': '語言', 'zh-CN': '语言', ja: '言語', ko: '언어' };
    const forbiddenKeys = ['donationsFactFree', 'donationsFactPay', 'donationsGoalTitle', 'donationsGoalPeriod', 'donationsGoalNote'];
    const forbiddenCopyRe = /\$|NT\$|₩|¥|Cloudflare|Kakao ?Pay|Naver ?Pay|Samsung ?Pay|카카오페이|네이버페이|삼성페이/i;

    expect(LANGUAGES.length).toBe(6);
    for (const { code } of LANGUAGES) {
      const dict = STRINGS[code];
      expect(dict).toBeTruthy();
      expect(t(code, 'languageLabel')).toBe(expectedLangLabel[code]);
      expect(t(code, 'languageLabel')).not.toContain('/');
      expect(t(code, 'headerSupportLabel')).toBe(expectedSupport[code]);
      expect(t(code, 'navContributors')).toBe(expectedNavContrib[code]);
      expect(t(code, 'contributorsTabRecent')).toBe(expectedTabRecent[code]);
      expect(t(code, 'contributorsTabTop')).toBe(expectedTabTop[code]);
      expect(t(code, 'starOnGitHub')).toContain('GitHub');
      expect(t(code, 'viewOnGitHub')).toContain('GitHub');
      expect(t(code, 'donationsLead')).toContain('CC0 1.0');
      expect(t(code, 'donationsFactInfra').length).toBeGreaterThan(10);
      expect(t(code, 'donationsCreatorPrefix').length).toBeGreaterThanOrEqual(2);
      expect(t(code, 'postRoundDonationNote').length).toBeGreaterThan(4);
      expect(t(code, 'postRoundDonationCta').length).toBeGreaterThanOrEqual(2);
      expect(t(code, 'webviewCheckoutHint')).toContain('Safari');
      expect(t(code, 'webviewCheckoutHint')).toContain('Chrome');
      for (const k of forbiddenKeys) expect(k in dict).toBe(false);
      for (const k of ['donationsLead', 'donationsFactInfra', 'postRoundDonationNote', 'postRoundDonationCta', 'webviewCheckoutHint']) {
        expect(forbiddenCopyRe.test(dict[k])).toBe(false);
        expect(dict[k]).not.toContain('·');
      }
      expect(dict.starOnGitHub).not.toContain('·');
    }
    expect(/server|hosting/i.test(`${STRINGS.en.donationsLead} ${STRINGS.en.donationsFactInfra} ${STRINGS.en.postRoundDonationNote}`)).toBe(false);

    const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const css = readIndexCss(ROOT);
    const playCss = read('src/lib/styles/playStudio.css');
    const mobileBlock = css.slice(css.indexOf('@media (max-width: 820px)'));
    expect(mobileBlock).toContain('grid-template-columns: repeat(5, minmax(0, 1fr))');
    expect(mobileBlock).not.toContain('grid-template-columns: repeat(2, minmax(0, 1fr))');
    // [R421] + [R277]: Post-round donation row is quiet/understated (NOT a bright crimson banner)
    const postRoundBtnRule = /\.post-round-donation-btn\s*\{[^}]*\}/.exec(playCss)?.[0] || '';
    expect(postRoundBtnRule).not.toContain('background: var(--seal)');

    // Task #2715 + #2709 + #4332: Header drawings trigger + exact 4-item sidebar (no Write a Letter, no History, no Download Font)
    const headerSrc = read('src/lib/components/Header.svelte');
    expect(headerSrc).toContain('id="homepage-stats-trigger"');
    expect(headerSrc).toContain('{formatCount(totalDrawings)}');
    expect(headerSrc).not.toContain('id="homepage-char-progress"');
    expect(headerSrc).not.toContain('TOTAL_CATALOG_COUNT');
    expect(headerSrc).not.toContain('progressCoreDone');
    expect(headerSrc).not.toContain('counter-pill-phase2');
    expect(headerSrc).toContain('id="header-support-btn"');
    expect(headerSrc).toContain("trackEvent('donate_click', { dim: 'top_bar', lang })");
    const navMatch = /const NAV_ITEMS = \[([\s\S]*?)\];/.exec(headerSrc);
    expect(navMatch).toBeTruthy();
    const navHrefs = Array.from(navMatch![1].matchAll(/href:\s*'([^']+)'/g), (m) => m[1]);
    expect(navHrefs).toEqual(['/', '/contributors', '/about', '/donations']);
    expect(headerSrc).not.toContain('drawer-download-font-btn');
    expect(headerSrc).not.toContain('/api/font.ttf');
    expect(read('src/lib/components/SpecimenHero.svelte')).not.toContain('hero-download-font-btn');

    // Task #2709: Combined /contributors (Recent + Top Contributors tabs) & /history redirect
    const contribSrc = read('src/routes/contributors/+page.svelte');
    for (const tok of ['id={`contributors-tab-${tabId}`}', '/contributors?tab=${tabId}', 'goto(`/contributors?tab=${next}`', '/api/history?cursor=', '/api/contributors?cursor=']) {
      expect(contribSrc).toContain(tok);
    }
    expect(contribSrc).not.toContain('pushState(');
    expect(contribSrc.slice(contribSrc.indexOf('<main'))).not.toContain('·');
    expect(read('src/routes/contributors/+page.server.ts')).not.toContain('searchParams');
    expect(read('src/routes/history/+page.server.ts')).toContain("redirect(302, '/contributors?tab=recent')");

    // Task #2709 + #2728: Prominent GitHub + Download Font in About & Method + preserved SIL OFL v2 credit
    const aboutSrc = read('src/routes/about/+page.svelte');
    expect(aboutSrc).toContain('id="about-github-cta"');
    expect(aboutSrc).toContain('https://github.com/evan1liu/sinosphere-sans');
    expect(aboutSrc).toContain('id="about-download-font-btn"');
    expect(aboutSrc).toContain("appState.notifyFontDownload('about')");
    expect(aboutSrc).toContain('/api/ext-font/v2/OFL.txt');
    // Task #2736: No visible raw U+XXXX codepoint badges in character modal or /char/[char] header
    expect(read('src/lib/components/DrawStudioModal.svelte')).not.toContain('modal-header-code');
    expect(read('src/routes/char/[char]/+page.svelte')).not.toContain('char-page-code');

    // Task #2696: Post-round donation CTA routes cleanly to /donations without raw WebView hint
    const resultsSrc = read('src/lib/components/SessionResultsView.svelte');
    const sessionSrc = read('src/lib/components/DrawingSessionModal.svelte');
    expect(resultsSrc).not.toContain('share-nickname-input');
    for (const tok of ['id="post-round-donation-btn"', 'href="/donations"', 'onClose()', "trackEvent('donate_click', { dim: 'post_round', lang })"]) {
      expect(resultsSrc).toContain(tok);
    }
    expect(resultsSrc).not.toContain('id="post-round-webview-hint"');
    expect(resultsSrc).not.toContain('href={stripeUrl}');
    expect(sessionSrc).toContain("trackEvent('round_completed'");
    expect(sessionSrc).toContain("trackEvent('round_abandoned'");

    // Task #2696 + #2724: /donations page merges free+CC0 into donationsLead above @evan123liu with EXIF-free creator avatar
    const donationsSrc = read('src/routes/donations/+page.svelte');
    for (const tok of [
      'id="donations-stripe-cta"',
      'id="donations-webview-hint"',
      'https://x.com/evan123liu',
      '@evan123liu',
      'donationsCreatorPrefix',
      'donationsFactInfra',
      'isInAppBrowser',
      'src="/evan-starship.webp"',
      'alt="Evan Liu"',
      'loading="eager"',
      'decoding="async"',
      'object-fit: cover',
    ]) {
      expect(donationsSrc).toContain(tok);
    }
    const avatarBytes = fs.readFileSync(path.join(ROOT, 'static/evan-starship.webp'));
    expect(avatarBytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(avatarBytes.subarray(8, 12).toString('ascii')).toBe('WEBP');
    expect(avatarBytes.length).toBeGreaterThan(2000);
    expect(avatarBytes.length).toBeLessThan(35000);
    // [R290] Verify zero EXIF/XMP/ICC metadata chunks in published portrait asset
    for (const forbiddenChunk of ['EXIF', 'XMP ', 'ICCP', 'iPhone', 'Apple']) {
      expect(avatarBytes.includes(Buffer.from(forbiddenChunk))).toBe(false);
    }
    expect(donationsSrc).not.toContain('donationsFactFree');
    expect(donationsSrc).not.toContain('donations-metrics');
    expect(donationsSrc).not.toContain('x.com/evan1liu');
    for (const banned of ['$50', 'MONTHLY_GOAL_USD', 'MONTHLY_RAISED_USD', 'donations-goal-card', 'donationsGoal', 'donationsFactPay', 'Cloudflare', 'Kakao Pay', 'Naver Pay', 'Samsung Pay']) {
      expect(donationsSrc).not.toContain(banned);
    }
    const layoutSrc = read('src/routes/+layout.svelte');
    expect(layoutSrc).toContain("trackEvent('view_change'");
    expect(layoutSrc).not.toContain('href="/history"');
    expect(layoutSrc).not.toContain('· CC0 1.0');
    const toastCtaMatch = /<a\b[^>]*class="font-donation-toast-cta"[\s\S]*?>/.exec(layoutSrc);
    expect(toastCtaMatch).toBeTruthy();
    expect(toastCtaMatch![0]).toContain('href="/donations"');
    expect(toastCtaMatch![0]).not.toContain('stripeUrl');
    expect(layoutSrc).not.toContain('href={stripeUrl}');
    expect(read('src/routes/+page.svelte')).toContain('<title>{pageTitle}</title>');
    expect(read('src/routes/+page.server.ts')).toContain('homeTitle:');

    // ZERO legacy .js/.jsx source files under src/ or test/, and ZERO React dependencies in package.json
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
        const full = path.join(dir, ent.name);
        return ent.isDirectory() ? walk(full) : [full];
      });
    const legacyJsFiles = [
      ...walk(path.join(ROOT, 'src')),
      ...walk(path.join(ROOT, 'test')),
    ].filter((p) => /\.(?:js|jsx|mjs|cjs)$/i.test(p));
    expect(legacyJsFiles).toEqual([]);

    const pkg = JSON.parse(read('package.json')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    expect('react' in allDeps).toBe(false);
    expect('react-dom' in allDeps).toBe(false);
    expect('@vitejs/plugin-react' in allDeps).toBe(false);
  });
});

describe('Stripe native-currency custom-amount checkout', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetWorkerCachesForTest();
  });

  function makeEvent(
    body: unknown,
    env: Record<string, unknown> = {},
    options: { origin?: string; headers?: Record<string, string>; cfCountry?: string; context?: ExecutionCtx } = {}
  ) {
    const origin = options.origin ?? 'https://sinosphere-sans.com';
    const request = new Request(`${origin}/api/donate/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(options.headers ?? {}) },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    if (options.cfCountry) {
      Object.defineProperty(request, 'cf', { value: { country: options.cfCountry } });
    }
    return {
      request,
      url: new URL(`${origin}/api/donate/checkout`),
      platform: { env, ...(options.context ? { context: options.context } : {}) },
      locals: { isProductionHost: origin === 'https://sinosphere-sans.com', canonicalOrigin: origin, lang: 'en' },
    } as unknown as Parameters<typeof donateCheckoutPost>[0];
  }

  function createMockDailyMetricsDb(): D1Database & { sqlite: DatabaseSync } {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(fs.readFileSync(path.join(ROOT, 'migrations/0006_daily_metrics.sql'), 'utf8'));
    const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement => ({
      bind: (...args: unknown[]) => makeStmt(sql, args),
      first: async <T>() => {
        const r = sqlite.prepare(sql).get(...(params as never[]));
        return (r === undefined ? null : r) as T | null;
      },
      all: async <T>() => ({ results: sqlite.prepare(sql).all(...(params as never[])) as T[], success: true }),
      run: async () => ({
        success: true,
        meta: { changes: Number(sqlite.prepare(sql).run(...(params as never[])).changes) || 0 },
      }),
    });
    return {
      sqlite,
      prepare: (sql: string) => makeStmt(sql),
      batch: async <T>(stmts: D1PreparedStatement[]) =>
        Promise.all(stmts.map((s) => s.run())) as unknown as Array<{ results?: T[]; success: boolean }>,
    };
  }

  it('converts zero-decimal and two-decimal minor units, validates bounds, defaults currency, and keeps 5-lang copy calm', () => {
    expect(toStripeMinorUnits(5000, 'krw')).toBe(5000);
    expect(toStripeMinorUnits(500, 'jpy')).toBe(500);
    expect(toStripeMinorUnits(7.5, 'usd')).toBe(750);
    expect(toStripeMinorUnits(19.99, 'usd')).toBe(1999);
    expect(toStripeMinorUnits(150, 'twd')).toBe(15000);
    expect(toStripeMinorUnits(40.25, 'hkd')).toBe(4025);
    expect(toStripeMinorUnits(30.5, 'cny')).toBe(3050);
    expect(Number.isNaN(toStripeMinorUnits(Number.NaN, 'usd'))).toBe(true);

    const bounds: Array<[donationsMod.DonationCurrency, number, number, number, number]> = [
      ['krw', 1000, 1_000_000, 999, 1_000_001],
      ['jpy', 100, 100_000, 99, 100_001],
      ['twd', 30, 15_000, 29.99, 15_000.01],
      ['hkd', 10, 4_000, 9.99, 4_000.01],
      ['cny', 10, 3_500, 9.99, 3_500.01],
      ['usd', 1, 500, 0.99, 500.01],
    ];
    for (const [cur, min, max, below, above] of bounds) {
      expect(validateDonationAmount(min, cur)).toMatchObject({ ok: true, unitAmount: toStripeMinorUnits(min, cur) });
      expect(validateDonationAmount(max, cur)).toMatchObject({ ok: true, unitAmount: toStripeMinorUnits(max, cur) });
      expect(validateDonationAmount(below, cur)).toMatchObject({ ok: false, error: 'amount_too_low' });
      expect(validateDonationAmount(above, cur)).toMatchObject({ ok: false, error: 'amount_too_high' });
    }

    expect(validateDonationAmount('5,000', 'KRW')).toMatchObject({ ok: true, currency: 'krw', unitAmount: 5000 });
    expect(validateDonationAmount('３０００', 'krw')).toMatchObject({ ok: true, currency: 'krw', unitAmount: 3000 });
    expect(validateDonationAmount('₩3,000원', 'krw')).toMatchObject({ ok: true, currency: 'krw', unitAmount: 3000 });
    expect(validateDonationAmount('５００円', 'jpy')).toMatchObject({ ok: true, currency: 'jpy', unitAmount: 500 });
    expect(validateDonationAmount('7.50', ' USD ')).toMatchObject({ ok: true, currency: 'usd', unitAmount: 750 });
    expect(validateDonationAmount(10, 'eur')).toEqual({ ok: false, error: 'invalid_currency' });
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 'abc', '', null]) {
      expect(validateDonationAmount(bad, 'usd')).toMatchObject({ ok: false, error: 'invalid_amount' });
    }

    expect([defaultCurrencyForLang('ko'), defaultCurrencyForLang('ja'), defaultCurrencyForLang('zh-TW'), defaultCurrencyForLang('zh-HK'), defaultCurrencyForLang('zh-CN'), defaultCurrencyForLang('en')])
      .toEqual(['krw', 'jpy', 'twd', 'hkd', 'cny', 'usd']);
    expect(Object.fromEntries(donationsMod.DONATION_CURRENCIES.map((c) => [c.code, c.defaultAmount]))).toEqual({
      krw: 3000, jpy: 300, twd: 90, hkd: 25, cny: 20, usd: 3,
    });
    // cfCountry takes precedence over drawing origin; missing/unknown country falls back to origin then lang
    expect([
      detectDonationCurrency('KR', 'en'),
      detectDonationCurrency('JP', 'en'),
      detectDonationCurrency('TW', 'en'),
      detectDonationCurrency('HK', 'zh-TW'),
      detectDonationCurrency('CN', 'zh-CN'),
      detectDonationCurrency('US', 'ko'),
      detectDonationCurrency('KR', 'ko', 'jp'),
      detectDonationCurrency('JP', 'en', 'kr'),
      detectDonationCurrency('US', 'en', 'kr'),
      detectDonationCurrency('DE', 'en', 'kr'),
      detectDonationCurrency('JP', 'en', 'other'),
      detectDonationCurrency('', 'en', 'kr'),
      detectDonationCurrency('', 'en', 'jp'),
      detectDonationCurrency('', 'en', 'tw'),
      detectDonationCurrency('', 'en', 'hk'),
      detectDonationCurrency('', 'en', 'cn'),
      detectDonationCurrency('XX', 'en', 'kr'),
      detectDonationCurrency('T1', 'en', 'jp'),
      detectDonationCurrency('', 'ko'),
      detectDonationCurrency('', 'en', 'other'),
      currencyForLangSwitch('ko', 'US'),
      currencyForLangSwitch('ja', 'US'),
      currencyForLangSwitch('zh-TW', 'US'),
      currencyForLangSwitch('zh-HK', 'US'),
      currencyForLangSwitch('zh-CN', 'US'),
      currencyForLangSwitch('en', 'KR'),
      currencyForLangSwitch('en', 'US'),
      currencyForLangSwitch('en', ''),
    ]).toEqual([
      'krw', 'jpy', 'twd', 'hkd', 'cny', 'usd',
      'krw', 'jpy', 'usd', 'usd', 'jpy',
      'krw', 'jpy', 'twd', 'hkd', 'cny', 'krw', 'jpy', 'krw', 'usd',
      'krw', 'jpy', 'twd', 'hkd', 'cny', 'krw', 'usd', 'usd',
    ]);
    expect([toStripeLocale('ko'), toStripeLocale('ja'), toStripeLocale('zh-TW'), toStripeLocale('zh-HK'), toStripeLocale('zh-CN'), toStripeLocale('en'), toStripeLocale('fr')])
      .toEqual(['ko', 'ja', 'zh-TW', 'zh-HK', 'zh', 'en', 'auto']);
    expect([formatDonationAmount(5000, 'krw'), formatDonationAmount(7.5, 'usd'), formatDonationAmount(30, 'twd')])
      .toEqual(['₩5,000', '$7.50', 'NT$30']);
    expect(isValidStripeCheckoutUrl('https://checkout.stripe.com/c/pay/cs_live_123')).toBe(true);
    expect(isValidStripeCheckoutUrl('https://checkout.stripe.com.evil.com/c/pay/cs_live_123')).toBe(false);
    expect(isValidStripeCheckoutUrl('http://checkout.stripe.com/c/pay/cs_live_123')).toBe(false);

    const bannedCopyRe = /!|！|·|Cloudflare|Kakao ?Pay|Naver ?Pay|Samsung ?Pay|카카오페이|네이버페이|삼성페이/i;
    for (const { code } of LANGUAGES) {
      const copy = DONATION_UI_COPY[code];
      expect(copy).toBeTruthy();
      for (const val of Object.values(copy)) {
        expect(val.length).toBeGreaterThan(0);
        expect(bannedCopyRe.test(val)).toBe(false);
      }
    }

    const donationsSrc = fs.readFileSync(path.join(ROOT, 'src/routes/donations/+page.svelte'), 'utf8');
    for (const tok of ['/api/donate/checkout', 'id="donations-amount-input"', 'id="donations-thanks-banner"', 'role="radiogroup"']) {
      expect(donationsSrc).toContain(tok);
    }
    expect(donationsSrc).not.toContain('<select');
    expect(donationsSrc).not.toContain('background: var(--seal)');
    expect(fs.readFileSync(path.join(ROOT, 'src/hooks.server.ts'), 'utf8')).toContain("'/api/donate/checkout'");
  });

  it('POST /api/donate/checkout builds exact form-urlencoded Stripe payloads for KRW & USD without payment_method_types', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ url: 'https://checkout.stripe.com/c/pay/cs_krw' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ url: 'https://checkout.stripe.com/c/pay/cs_usd' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const krwRes = await donateCheckoutPost(
      makeEvent({ amount: 5000, currency: 'krw', lang: 'ko' }, { STRIPE_SECRET_KEY: 'sk_test_krw' })
    );
    expect(krwRes.status).toBe(200);
    expect(krwRes.headers.get('cache-control')).toBe('no-store');
    expect(await krwRes.json()).toEqual({ ok: true, url: 'https://checkout.stripe.com/c/pay/cs_krw', fallback: false });

    const [endpoint, krwInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(endpoint).toBe('https://api.stripe.com/v1/checkout/sessions');
    expect(krwInit.method).toBe('POST');
    expect(krwInit.headers).toEqual({
      Authorization: 'Bearer sk_test_krw',
      'Content-Type': 'application/x-www-form-urlencoded',
    });
    const krwParams = new URLSearchParams(String(krwInit.body));
    expect(krwParams.get('mode')).toBe('payment');
    expect(krwParams.get('submit_type')).toBe('donate');
    expect(krwParams.get('line_items[0][quantity]')).toBe('1');
    expect(krwParams.get('line_items[0][price_data][currency]')).toBe('krw');
    expect(krwParams.get('line_items[0][price_data][unit_amount]')).toBe('5000');
    expect(krwParams.get('line_items[0][price_data][product_data][name]')).toBe(STRIPE_DONATION_PRODUCT_NAME);
    expect(krwParams.get('success_url')).toBe('https://sinosphere-sans.com/donations?thanks=1');
    expect(krwParams.get('cancel_url')).toBe('https://sinosphere-sans.com/donations');
    expect(krwParams.get('locale')).toBe('ko');
    expect(String(krwInit.body)).not.toContain('payment_method_types');

    const usdRes = await donateCheckoutPost(
      makeEvent({ amount: 7.5, currency: 'usd', lang: 'zh-CN' }, { STRIPE_RESTRICTED_KEY: 'rk_test_usd' })
    );
    expect(usdRes.status).toBe(200);
    expect(await usdRes.json()).toEqual({ ok: true, url: 'https://checkout.stripe.com/c/pay/cs_usd', fallback: false });
    const [, usdInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(usdInit.headers).toEqual({
      Authorization: 'Bearer rk_test_usd',
      'Content-Type': 'application/x-www-form-urlencoded',
    });
    const usdParams = new URLSearchParams(String(usdInit.body));
    expect(usdParams.get('line_items[0][price_data][currency]')).toBe('usd');
    expect(usdParams.get('line_items[0][price_data][unit_amount]')).toBe('750');
    expect(usdParams.get('locale')).toBe('zh');
    expect(String(usdInit.body)).not.toContain('payment_method_types');
  });

  it('returns 400 on invalid inputs, falls back when STRIPE_SECRET_KEY is absent, and returns 502 safely on Stripe failures', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const badCases: Array<[unknown, string]> = [
      [{ amount: 500, currency: 'krw' }, 'amount_too_low'],
      [{ amount: 1_500_000, currency: 'krw' }, 'amount_too_high'],
      [{ amount: 0.5, currency: 'usd' }, 'amount_too_low'],
      [{ amount: 600, currency: 'usd' }, 'amount_too_high'],
      [{ amount: 10, currency: 'eur' }, 'invalid_currency'],
      [{ amount: 'bad', currency: 'usd' }, 'invalid_amount'],
      ['{invalid', 'invalid_amount'],
    ];
    for (const [body, error] of badCases) {
      const res = await donateCheckoutPost(makeEvent(body, { STRIPE_SECRET_KEY: 'sk_test' }));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ ok: false, error });
    }

    const fallbackRes = await donateCheckoutPost(makeEvent({ amount: 5000, currency: 'krw', lang: 'ko' }, {}));
    expect(fallbackRes.status).toBe(200);
    expect(await fallbackRes.json()).toEqual({ ok: true, url: getStripeDonationUrl(), fallback: true });
    expect(fetchMock).not.toHaveBeenCalled();

    const secret = 'sk_live_never_log_this';
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'api_error' } }), { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ url: 'https://evil.example/pay' }), { status: 200 }))
      .mockRejectedValueOnce(new Error('network down'));

    for (let i = 0; i < 3; i++) {
      const res = await donateCheckoutPost(makeEvent({ amount: 5, currency: 'usd' }, { STRIPE_SECRET_KEY: secret }));
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ ok: false, error: 'stripe_error', fallbackUrl: getStripeDonationUrl() });
    }
    expect(errSpy.mock.calls.flat().join(' ')).not.toContain(secret);
  });

  it('isolates /api/donate/checkout rate limit from checkAnonRateLimit and records AE + daily_metrics telemetry', async () => {
    const ip = '203.0.113.42';
    for (let i = 0; i < 150; i++) {
      expect(
        checkAnonRateLimit(new Request('https://sinosphere-sans.com/api/drawings', { headers: { 'cf-connecting-ip': ip } }))
      ).toBe(true);
    }
    expect(
      checkAnonRateLimit(new Request('https://sinosphere-sans.com/api/drawings', { headers: { 'cf-connecting-ip': ip } }))
    ).toBe(false);

    const db = createMockDailyMetricsDb();
    const aePoints: AnalyticsEngineDataPoint[] = [];
    const ae = { writeDataPoint: (pt?: AnalyticsEngineDataPoint) => { if (pt) aePoints.push(pt); } };
    const bg: Promise<unknown>[] = [];
    const context: ExecutionCtx = { waitUntil: (p) => { bg.push(p); } };
    const env = { STRIPE_SECRET_KEY: 'sk_test_telemetry', DB: db, AE: ae };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ url: 'https://checkout.stripe.com/c/pay/cs_ok' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'api_error' } }), { status: 500 }))
      .mockImplementation(async () => new Response(JSON.stringify({ url: 'https://checkout.stripe.com/c/pay/cs_burst' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    // Exhausting anon rate limit for `ip` must NOT 429 /api/donate/checkout for that same IP
    const okRes = await donateCheckoutPost(
      makeEvent({ amount: 5000, currency: 'krw', lang: 'ko' }, env, {
        headers: { 'cf-connecting-ip': ip, 'User-Agent': 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 KAKAOTALK 10.6.1' },
        cfCountry: 'KR',
        context,
      })
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ ok: true, url: 'https://checkout.stripe.com/c/pay/cs_ok', fallback: false });

    const errRes = await donateCheckoutPost(
      makeEvent({ amount: 5, currency: 'usd', lang: 'en' }, env, {
        headers: { 'cf-connecting-ip': ip },
        cfCountry: 'US',
        context,
      })
    );
    expect(errRes.status).toBe(502);

    const badRes = await donateCheckoutPost(
      makeEvent({ amount: 500, currency: 'krw', lang: 'ko' }, env, {
        headers: { 'cf-connecting-ip': ip },
        cfCountry: 'KR',
        context,
      })
    );
    expect(badRes.status).toBe(400);

    await Promise.all(bg);

    const donateAe = aePoints.filter((p) => p.indexes?.[0] === 'ev:donate_checkout');
    const apiAe = aePoints.filter((p) => p.indexes?.[0] === 'api:/api/donate/checkout');
    expect(apiAe.length).toBe(3);
    expect(donateAe.length).toBe(3);
    expect(donateAe[0]).toMatchObject({
      indexes: ['ev:donate_checkout'],
      blobs: ['server', 'donate_checkout', 'created:krw', 'kakaotalk', 'KR', 'krw', 'ko'],
    });
    expect(donateAe[0].doubles?.[0]).toBe(5000);
    expect(donateAe[0].doubles?.[1]).toBe(200);
    expect(donateAe[1]).toMatchObject({
      indexes: ['ev:donate_checkout'],
      blobs: ['server', 'donate_checkout', 'stripe_error:usd', 'other_desktop', 'US', 'usd', 'en'],
    });
    expect(donateAe[1].doubles?.[1]).toBe(502);
    expect(donateAe[2]).toMatchObject({
      indexes: ['ev:donate_checkout'],
      blobs: ['server', 'donate_checkout', 'invalid:krw', 'other_desktop', 'KR', 'krw', 'ko'],
    });
    expect(donateAe[2].doubles?.[1]).toBe(400);

    const daily = await queryDailyMetrics(db, 1);
    expect(daily.totals.donate_checkout).toEqual({
      'created:krw': 1,
      'stripe_error:usd': 1,
      'invalid:krw': 1,
    });

    // Dedicated donate bucket enforces its own 60 / 10m ceiling (3 already used above + 57 = 60)
    for (let i = 0; i < 57; i++) {
      const r = await donateCheckoutPost(
        makeEvent({ amount: 3, currency: 'usd' }, { STRIPE_SECRET_KEY: 'sk_test_telemetry' }, { headers: { 'cf-connecting-ip': ip } })
      );
      expect(r.status).toBe(200);
    }
    const limitedRes = await donateCheckoutPost(
      makeEvent({ amount: 3, currency: 'usd' }, env, { headers: { 'cf-connecting-ip': ip }, context })
    );
    expect(limitedRes.status).toBe(429);
    expect(await limitedRes.json()).toEqual({ ok: false, error: 'rate_limited' });
    await Promise.all(bg);

    const dailyAfterLimit = await queryDailyMetrics(db, 1);
    expect((dailyAfterLimit.totals.donate_checkout as Record<string, number>)['rate_limited:unknown']).toBe(1);
    expect(aePoints.some((p) => p.indexes?.[0] === 'ev:donate_checkout' && p.blobs?.[2] === 'rate_limited:unknown')).toBe(true);
  });
});
