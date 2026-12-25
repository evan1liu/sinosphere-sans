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

  it('ships calm zero-price donation copy [R421], @evan123liu X link, WebView hint, decluttered nav, and clean Svelte UI wiring', () => {
    const expectedSupport: Record<string, string> = { en: 'Support', 'zh-TW': '贊助', 'zh-CN': '支持', ja: '応援', ko: '후원' };
    const expectedNavContrib: Record<string, string> = { en: 'Contributors', 'zh-TW': '參與者', 'zh-CN': '参与者', ja: '参加者', ko: '참여자' };
    const expectedTabRecent: Record<string, string> = { en: 'Recent', 'zh-TW': '最新書寫', 'zh-CN': '最新书写', ja: '最近の投稿', ko: '최근 참여' };
    const expectedTabTop: Record<string, string> = { en: 'Top Contributors', 'zh-TW': '書寫排行', 'zh-CN': '书写排行', ja: 'ランキング', ko: '참여 랭킹' };
    const forbiddenKeys = ['donationsFactFree', 'donationsFactPay', 'donationsGoalTitle', 'donationsGoalPeriod', 'donationsGoalNote'];
    const forbiddenCopyRe = /\$|NT\$|₩|¥|Cloudflare|Kakao ?Pay|Naver ?Pay|Samsung ?Pay|카카오페이|네이버페이|삼성페이/i;

    expect(LANGUAGES.length).toBe(5);
    for (const { code } of LANGUAGES) {
      const dict = STRINGS[code];
      expect(dict).toBeTruthy();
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
    const css = read('src/lib/styles/index.css');
    const mobileBlock = css.slice(css.indexOf('@media (max-width: 820px)'));
    expect(mobileBlock).toContain('grid-template-columns: repeat(5, minmax(0, 1fr))');
    expect(mobileBlock).not.toContain('grid-template-columns: repeat(2, minmax(0, 1fr))');
    // [R421] + [R277]: Post-round donation row is quiet/understated (NOT a bright crimson banner)
    const postRoundBtnRule = /\.post-round-donation-btn\s*\{[^}]*\}/.exec(css)?.[0] || '';
    expect(postRoundBtnRule).not.toContain('background: var(--seal)');

    // Task #2715 + #2709: Simple counter pill + exact 4-item sidebar (no Write a Letter, no History, no Download Font)
    const headerSrc = read('src/lib/components/Header.svelte');
    expect(headerSrc).toContain('id="homepage-char-progress"');
    expect(headerSrc).toContain('{uniqueDrawn.toLocaleString()}');
    expect(headerSrc).toContain('{TOTAL_CATALOG_COUNT.toLocaleString()}');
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

    // Task #2709: Prominent GitHub + Download Font in About & Method + preserved SIL OFL credit
    const aboutSrc = read('src/routes/about/+page.svelte');
    expect(aboutSrc).toContain('id="about-github-cta"');
    expect(aboutSrc).toContain('https://github.com/evan1liu/sinosphere-sans');
    expect(aboutSrc).toContain('id="about-download-font-btn"');
    expect(aboutSrc).toContain("appState.notifyFontDownload('about')");
    expect(aboutSrc).toContain('/api/ext-font/v1/OFL.txt');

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
