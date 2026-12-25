import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as donationsMod from '../shared/donations.js';
import { LANGUAGES, STRINGS, t } from '../shared/i18n.js';

const { getStripeDonationUrl, isInAppBrowser, isValidDonationUrl } = donationsMod;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('shared/donations exports valid Stripe URL and isInAppBrowser detection without invented monthly goals', () => {
  assert.equal('MONTHLY_GOAL_USD' in donationsMod, false);
  assert.equal('MONTHLY_RAISED_USD' in donationsMod, false);
  assert.equal(getStripeDonationUrl(), 'https://buy.stripe.com/4gM00c5vf9q02TU7vugbm01');
  assert.equal(isValidDonationUrl('https://buy.stripe.com/test'), true);
  assert.equal(isValidDonationUrl('http://insecure.test'), false);
  assert.equal(isValidDonationUrl('not-a-url'), false);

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
  for (const ua of inAppUas) assert.equal(isInAppBrowser(ua), true, `Expected true for ${ua}`);

  const normalUas = [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 CriOS/125.0 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/125.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 Version/17.5 Safari/605.1.15',
    'Mozilla/5.0 (X11; Linux x86_64; rv:126.0) Gecko/20100101 Firefox/126.0',
    'Twitterbot/1.0', 'facebookexternalhit/1.1', 'kakaotalk-scrap/1.0',
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', '',
  ];
  for (const ua of normalUas) assert.equal(isInAppBrowser(ua), false, `Expected false for ${ua}`);

  const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: undefined });
    assert.equal(isInAppBrowser(), false);
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 DaumApps/7.10' } });
    assert.equal(isInAppBrowser(), true);
  } finally {
    if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
    else delete globalThis.navigator;
  }
});

test('all 5 languages ship truthful donation copy, @evan1liu X attribution, WebView hint, and clean UI wiring', () => {
  const expectedSupport = { en: 'Support', 'zh-TW': '贊助', 'zh-CN': '支持', ja: '応援', ko: '후원' };
  const expectedCurrency = { en: '$3', 'zh-TW': 'NT$95', 'zh-CN': '¥22', ja: '¥450', ko: '₩4,300' };
  const forbiddenKeys = ['donationsFactPay', 'donationsGoalTitle', 'donationsGoalPeriod', 'donationsGoalNote'];
  const forbiddenCopyRe = /\$50|Cloudflare|Kakao ?Pay|Naver ?Pay|Samsung ?Pay|카카오페이|네이버페이|삼성페이/i;

  assert.equal(LANGUAGES.length, 5);
  for (const { code } of LANGUAGES) {
    const dict = STRINGS[code];
    assert.ok(dict, `Missing STRINGS entry for ${code}`);
    assert.equal(t(code, 'headerSupportLabel'), expectedSupport[code]);
    assert.ok(t(code, 'donationsLead').includes(expectedCurrency[code]), `donationsLead missing local currency ${expectedCurrency[code]} for ${code}`);
    assert.ok(t(code, 'donationsFactInfra').length > 10 && t(code, 'donationsFactFree').length > 10);
    assert.ok(t(code, 'donationsCreatorPrefix').length >= 2);
    assert.ok(t(code, 'postRoundDonationNote').includes(expectedCurrency[code]) && t(code, 'postRoundDonationNote').includes('☕'));
    if (code !== 'en') assert.equal(t(code, 'postRoundDonationNote').includes('$3'), false, `Non-EN postRoundDonationNote should use local currency only for ${code}`);
    assert.ok(t(code, 'webviewCheckoutHint').includes('Safari') && t(code, 'webviewCheckoutHint').includes('Chrome'));
    for (const k of forbiddenKeys) assert.equal(k in dict, false, `Unexpected removed key ${k} in ${code}`);
    for (const k of ['donationsLead', 'donationsFactInfra', 'donationsFactFree', 'postRoundDonationNote', 'webviewCheckoutHint']) {
      assert.equal(forbiddenCopyRe.test(dict[k]), false, `Forbidden donation copy in ${code}.${k}: ${dict[k]}`);
    }
  }
  assert.equal(/server|hosting/i.test(STRINGS.en.donationsLead + ' ' + STRINGS.en.donationsFactInfra + ' ' + STRINGS.en.postRoundDonationNote), false);

  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const mobileBlock = read('src/index.css').slice(read('src/index.css').indexOf('@media (max-width: 820px)'));
  assert.ok(mobileBlock.includes('grid-template-columns: repeat(5, minmax(0, 1fr))') && !mobileBlock.includes('grid-template-columns: repeat(2, minmax(0, 1fr))'));
  assert.ok(read('src/components/Header.jsx').includes('id="header-support-btn"') && read('src/components/Header.jsx').includes("trackEvent('donate_click', { dim: 'top_bar', lang })"));
  assert.equal(read('src/components/SpecimenHero.jsx').includes('hero-download-font-btn'), false);
  const modalSrc = read('src/components/DrawingSessionModal.jsx');
  assert.equal(modalSrc.includes('share-nickname-input'), false, 'Post-round results should not render Nickname (optional) box');
  for (const tok of ['id="post-round-donation-btn"', 'id="post-round-webview-hint"', "trackEvent('donate_click', { dim: 'post_round', lang })", "trackEvent('round_completed'", "trackEvent('round_abandoned'", 'isInAppBrowser']) {
    assert.ok(modalSrc.includes(tok), `DrawingSessionModal missing ${tok}`);
  }
  const donationsViewSrc = read('src/components/DonationsView.jsx');
  for (const tok of ['id="donations-stripe-cta"', 'id="donations-webview-hint"', 'https://x.com/evan123liu', '@evan123liu', 'donationsCreatorPrefix', 'donationsFactInfra', 'donationsFactFree', 'isInAppBrowser']) {
    assert.ok(donationsViewSrc.includes(tok), `DonationsView missing ${tok}`);
  }
  assert.equal(donationsViewSrc.includes('x.com/evan1liu'), false, 'DonationsView must not link broken @evan1liu X URL');
  for (const banned of ['$50', 'MONTHLY_GOAL_USD', 'MONTHLY_RAISED_USD', 'donations-goal-card', 'donationsGoal', 'donationsFactPay', 'Cloudflare', 'Kakao Pay', 'Naver Pay', 'Samsung Pay']) {
    assert.equal(donationsViewSrc.includes(banned), false, `DonationsView must not include ${banned}`);
  }
  assert.ok(read('src/App.jsx').includes("trackEvent('view_change'"));
});
