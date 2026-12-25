import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as donationsMod from '$lib/domain/donations';
import { LANGUAGES, STRINGS, t } from '$lib/server/i18n';

const { getStripeDonationUrl, isInAppBrowser, isValidDonationUrl } = donationsMod;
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

  it('ships truthful local-currency donation copy, @evan123liu X link, WebView hint, and clean Svelte UI wiring', () => {
    const expectedSupport: Record<string, string> = { en: 'Support', 'zh-TW': '贊助', 'zh-CN': '支持', ja: '応援', ko: '후원' };
    const expectedCurrency: Record<string, string> = { en: '$3', 'zh-TW': 'NT$95', 'zh-CN': '¥22', ja: '¥450', ko: '₩4,300' };
    const forbiddenKeys = ['donationsFactPay', 'donationsGoalTitle', 'donationsGoalPeriod', 'donationsGoalNote'];
    const forbiddenCopyRe = /\$50|Cloudflare|Kakao ?Pay|Naver ?Pay|Samsung ?Pay|카카오페이|네이버페이|삼성페이/i;

    expect(LANGUAGES.length).toBe(5);
    for (const { code } of LANGUAGES) {
      const dict = STRINGS[code];
      expect(dict).toBeTruthy();
      expect(t(code, 'headerSupportLabel')).toBe(expectedSupport[code]);
      expect(t(code, 'donationsLead')).toContain(expectedCurrency[code]);
      expect(t(code, 'donationsFactInfra').length).toBeGreaterThan(10);
      expect(t(code, 'donationsFactFree').length).toBeGreaterThan(10);
      expect(t(code, 'donationsCreatorPrefix').length).toBeGreaterThanOrEqual(2);
      expect(t(code, 'postRoundDonationNote')).toContain(expectedCurrency[code]);
      expect(t(code, 'postRoundDonationNote')).toContain('☕');
      if (code !== 'en') expect(t(code, 'postRoundDonationNote').includes('$3')).toBe(false);
      expect(t(code, 'webviewCheckoutHint')).toContain('Safari');
      expect(t(code, 'webviewCheckoutHint')).toContain('Chrome');
      for (const k of forbiddenKeys) expect(k in dict).toBe(false);
      for (const k of ['donationsLead', 'donationsFactInfra', 'donationsFactFree', 'postRoundDonationNote', 'webviewCheckoutHint']) {
        expect(forbiddenCopyRe.test(dict[k])).toBe(false);
      }
    }
    expect(/server|hosting/i.test(`${STRINGS.en.donationsLead} ${STRINGS.en.donationsFactInfra} ${STRINGS.en.postRoundDonationNote}`)).toBe(false);

    const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const css = read('src/lib/styles/index.css');
    const mobileBlock = css.slice(css.indexOf('@media (max-width: 820px)'));
    expect(mobileBlock).toContain('grid-template-columns: repeat(5, minmax(0, 1fr))');
    expect(mobileBlock).not.toContain('grid-template-columns: repeat(2, minmax(0, 1fr))');

    const headerSrc = read('src/lib/components/Header.svelte');
    expect(headerSrc).toContain('id="header-support-btn"');
    expect(headerSrc).toContain("trackEvent('donate_click', { dim: 'top_bar', lang })");
    expect(read('src/lib/components/SpecimenHero.svelte')).not.toContain('hero-download-font-btn');

    const resultsSrc = read('src/lib/components/SessionResultsView.svelte');
    const sessionSrc = read('src/lib/components/DrawingSessionModal.svelte');
    expect(resultsSrc).not.toContain('share-nickname-input');
    for (const tok of ['id="post-round-donation-btn"', 'id="post-round-webview-hint"', "trackEvent('donate_click', { dim: 'post_round', lang })", 'isInAppBrowser']) {
      expect(resultsSrc).toContain(tok);
    }
    expect(sessionSrc).toContain("trackEvent('round_completed'");
    expect(sessionSrc).toContain("trackEvent('round_abandoned'");

    const donationsSrc = read('src/routes/donations/+page.svelte');
    for (const tok of ['id="donations-stripe-cta"', 'id="donations-webview-hint"', 'https://x.com/evan123liu', '@evan123liu', 'donationsCreatorPrefix', 'donationsFactInfra', 'donationsFactFree', 'isInAppBrowser']) {
      expect(donationsSrc).toContain(tok);
    }
    expect(donationsSrc).not.toContain('x.com/evan1liu');
    for (const banned of ['$50', 'MONTHLY_GOAL_USD', 'MONTHLY_RAISED_USD', 'donations-goal-card', 'donationsGoal', 'donationsFactPay', 'Cloudflare', 'Kakao Pay', 'Naver Pay', 'Samsung Pay']) {
      expect(donationsSrc).not.toContain(banned);
    }
    expect(read('src/routes/+layout.svelte')).toContain("trackEvent('view_change'");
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
