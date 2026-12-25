import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MONTHLY_GOAL_USD,
  MONTHLY_RAISED_USD,
  getStripeDonationUrl,
  isValidDonationUrl,
} from '../shared/donations.js';
import { LANGUAGES, STRINGS, t } from '../shared/i18n.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('shared/donations exports truthful monthly goal constants and valid Stripe Payment Link', () => {
  assert.equal(MONTHLY_GOAL_USD, 50);
  assert.equal(MONTHLY_RAISED_USD, 0);
  assert.equal(getStripeDonationUrl(), 'https://buy.stripe.com/4gM00c5vf9q02TU7vugbm01');
  assert.equal(isValidDonationUrl('https://buy.stripe.com/test'), true);
  assert.equal(isValidDonationUrl('http://insecure.test'), false);
  assert.equal(isValidDonationUrl('not-a-url'), false);
});

test('all 5 languages ship localized $3 donation copy, header label, WebView hint, and goal bar strings', () => {
  const expectedSupport = {
    en: 'Support',
    'zh-TW': '贊助',
    'zh-CN': '支持',
    ja: '応援',
    ko: '후원',
  };
  assert.equal(LANGUAGES.length, 5);

  for (const { code } of LANGUAGES) {
    assert.ok(STRINGS[code], `Missing STRINGS entry for ${code}`);
    assert.equal(t(code, 'headerSupportLabel'), expectedSupport[code], `headerSupportLabel mismatch for ${code}`);

    const note = t(code, 'postRoundDonationNote');
    assert.ok(note.includes('$3'), `postRoundDonationNote for ${code} must anchor truthfully to $3: ${note}`);
    assert.ok(note.includes('☕'), `postRoundDonationNote for ${code} should include ☕: ${note}`);

    const hint = t(code, 'webviewCheckoutHint');
    assert.ok(hint.includes('Safari') && hint.includes('Chrome'), `webviewCheckoutHint for ${code} must mention Safari/Chrome: ${hint}`);

    const goalTitle = t(code, 'donationsGoalTitle');
    assert.ok(goalTitle.length > 4, `donationsGoalTitle missing for ${code}`);
    assert.ok(t(code, 'donationsCreatorPrefix').length >= 2, `donationsCreatorPrefix missing for ${code}`);
  }
});

test('UI components & CSS wire 5x2 mobile results, header support pill, surfaced .ttf download, goal bar, and funnel telemetry', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
  const mobileBlockStart = css.indexOf('@media (max-width: 820px)');
  assert.ok(mobileBlockStart > 0, 'Missing @media (max-width: 820px) block in src/index.css');
  const mobileBlock = css.slice(mobileBlockStart);
  assert.ok(
    mobileBlock.includes('grid-template-columns: repeat(5, minmax(0, 1fr))'),
    'Mobile .results-ten-grid must use 5 columns (5x2 above-the-fold layout)'
  );
  assert.ok(
    !mobileBlock.includes('grid-template-columns: repeat(2, minmax(0, 1fr))'),
    'Old 2-column mobile .results-ten-grid must be replaced'
  );

  const headerSrc = fs.readFileSync(path.join(ROOT, 'src/components/Header.jsx'), 'utf8');
  assert.ok(headerSrc.includes('id="header-support-btn"'));
  assert.ok(headerSrc.includes("trackEvent('donate_click', { dim: 'header_coffee', lang })"));

  const heroSrc = fs.readFileSync(path.join(ROOT, 'src/components/SpecimenHero.jsx'), 'utf8');
  assert.ok(heroSrc.includes('id="hero-download-font-btn"'));

  const modalSrc = fs.readFileSync(path.join(ROOT, 'src/components/DrawingSessionModal.jsx'), 'utf8');
  assert.ok(modalSrc.includes('id="post-round-donation-btn"'));
  assert.ok(modalSrc.includes("trackEvent('donate_click', { dim: 'post_round', lang })"));
  assert.ok(modalSrc.includes("trackEvent('round_completed'"));
  assert.ok(modalSrc.includes("trackEvent('round_abandoned'"));
  assert.ok(modalSrc.includes('id="post-round-download-font-btn"'));
  assert.ok(modalSrc.includes('isInAppWebView'));

  const donationsSrc = fs.readFileSync(path.join(ROOT, 'src/components/DonationsView.jsx'), 'utf8');
  assert.ok(donationsSrc.includes('id="donations-goal-card"'));
  assert.ok(donationsSrc.includes('MONTHLY_GOAL_USD'));
  assert.ok(donationsSrc.includes('https://github.com/evan1liu'));
  assert.ok(donationsSrc.includes('@evan1liu'));
  assert.ok(donationsSrc.includes('isInAppWebView'));

  const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.jsx'), 'utf8');
  assert.ok(appSrc.includes("trackEvent('view_change'"));
});
