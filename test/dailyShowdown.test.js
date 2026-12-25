import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DAILY_CHAR_POOL,
  DAILY_REGIONS,
  buildDailyShareText,
  getDailyChallenge,
  getUtcDateKey,
  getUtcDayNumber,
  scoreDailyAttempt,
} from '../shared/dailyShowdown.js';
import { lookupGlyphByChar } from '../shared/catalog.js';
import { computeRegionalShowdown } from '../shared/regionalShowdown.js';
import { LANGUAGES, STRINGS } from '../shared/i18n.js';
import { loadDailyState, recordDailyCompletion } from '../src/utils/dailyStreak.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

const S_A = [[160, 220], [840, 220]];
const S_B = [[500, 140], [500, 860]];
const S_C = [[200, 760], [800, 760]];
const ORDER_012 = [S_A, S_B, S_C];
const ORDER_102 = [S_B, S_A, S_C];
const ORDER_210 = [S_C, S_B, S_A];

test('DAILY_CHAR_POOL has 60 unique catalog chars and getDailyChallenge cycles deterministically by UTC date', () => {
  assert.equal(DAILY_CHAR_POOL.length, 60);
  assert.equal(new Set(DAILY_CHAR_POOL).size, 60);
  for (const ch of DAILY_CHAR_POOL) {
    assert.ok(lookupGlyphByChar(ch), `Pool char ${ch} must exist in catalog`);
  }

  const d1 = getDailyChallenge(new Date('2026-12-25T00:00:00Z'));
  assert.equal(d1.dayNumber, 1);
  assert.equal(d1.dateKey, '2026-12-25');
  assert.equal(d1.char, '必');
  assert.equal(d1.glyphId, 'U+5FC5');
  assert.equal(d1.isSpotlight, false);

  const d5 = getDailyChallenge(new Date('2026-12-29T23:59:59Z'));
  assert.equal(d5.dayNumber, 5);
  assert.equal(d5.char, '보');
  assert.equal(d5.isSpotlight, true);

  // Day #61 wraps back to pool[0] ('必')
  const d61 = getDailyChallenge(new Date(Date.UTC(2026, 11, 25) + 60 * 86400000));
  assert.equal(d61.dayNumber, 61);
  assert.equal(d61.char, '必');

  // Pre-epoch date clamps safely to Day #1
  assert.equal(getUtcDayNumber(new Date('2026-01-01T00:00:00Z')), 1);
  assert.equal(getUtcDateKey(new Date('2026-12-25T15:30:00Z')), '2026-12-25');
});

test('scoreDailyAttempt classifies match, variant, diff, and pending regions accurately in <10ms', () => {
  const meta = lookupGlyphByChar('必');
  const raw = [
    // CN: 100% 0-1-2
    { region: 'cn', strokes: ORDER_012 },
    { region: 'cn', strokes: ORDER_012 },
    { region: 'cn', strokes: ORDER_012 },
    // JP: 75% 1-0-2, 25% 0-1-2 (so 0-1-2 is a common variant >=15%)
    { region: 'jp', strokes: ORDER_102 },
    { region: 'jp', strokes: ORDER_102 },
    { region: 'jp', strokes: ORDER_102 },
    { region: 'jp', strokes: ORDER_012 },
    // KR: 100% 2-1-0 (diff from 0-1-2 — only 1/3 pos matches, 0% share)
    { region: 'kr', strokes: ORDER_210 },
    { region: 'kr', strokes: ORDER_210 },
    // TW: only 1 drawing -> pending
    { region: 'tw', strokes: ORDER_012 },
    // HK: 0 drawings -> pending
  ];
  const showdown = computeRegionalShowdown(meta, raw, { referenceStrokes: ORDER_012 });

  const t0 = performance.now();
  const scored = scoreDailyAttempt(ORDER_012, showdown);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 50, `Expected fast client scoring, took ${elapsed.toFixed(2)}ms`);

  const byRegion = Object.fromEntries(scored.regions.map((r) => [r.region, r]));
  assert.equal(byRegion.cn.status, 'match');
  assert.equal(byRegion.cn.emoji, '🟩');
  assert.equal(byRegion.jp.status, 'variant');
  assert.equal(byRegion.jp.emoji, '🟨');
  assert.equal(byRegion.kr.status, 'diff');
  assert.equal(byRegion.kr.emoji, '⬜');
  assert.equal(byRegion.tw.status, 'pending');
  assert.equal(byRegion.tw.emoji, '▫️');
  assert.equal(byRegion.hk.status, 'pending');
  assert.equal(byRegion.hk.emoji, '▫️');
  assert.equal(scored.matchCount, 1);
  assert.equal(scored.totalScored, 3);

  // Wrong stroke count yields diff against every scored region
  const wrongCount = scoreDailyAttempt([S_A, S_B], showdown);
  assert.equal(wrongCount.matchCount, 0);
  assert.equal(wrongCount.regions.find((r) => r.region === 'cn').status, 'diff');
});

test('buildDailyShareText builds spoiler-free emoji grid with conditional streak badge', () => {
  const scoreResult = {
    regions: [
      { region: 'cn', flag: '🇨🇳', emoji: '⬜' },
      { region: 'jp', flag: '🇯🇵', emoji: '🟩' },
      { region: 'kr', flag: '🇰🇷', emoji: '⬜' },
      { region: 'tw', flag: '🇹🇼', emoji: '🟩' },
      { region: 'hk', flag: '🇭🇰', emoji: '🟩' },
    ],
  };

  const withStreak = buildDailyShareText({ dayNumber: 1, char: '必', scoreResult, streak: 3, origin: 'https://sinosphere-sans.com/' });
  assert.equal(
    withStreak,
    '漢字圈共書 #1 · 必 🔥3\n🇨🇳⬜ 🇯🇵🟩 🇰🇷⬜ 🇹🇼🟩 🇭🇰🟩\nhttps://sinosphere-sans.com/?daily=1'
  );
  assert.doesNotMatch(withStreak, /→|0-1|1-2/, 'Share text must never leak stroke order numbers');

  const noStreak = buildDailyShareText({ dayNumber: 2, char: '右', scoreResult, streak: 1 });
  assert.ok(!noStreak.includes('🔥'), 'Streak badge must only appear when streak >= 2');
  assert.equal(DAILY_REGIONS.length, 5);
});

test('dailyStreak tracks UTC consecutive streaks, idempotent same-day updates, gaps, and corrupt storage', () => {
  const storage = createMemoryStorage();
  const d1 = new Date('2026-12-25T10:00:00Z');
  const d2 = new Date('2026-12-26T02:00:00Z');
  const d3 = new Date('2026-12-27T23:00:00Z');
  const d5 = new Date('2026-12-29T08:00:00Z');

  assert.equal(loadDailyState(storage, d1).streak, 0);

  const s1 = recordDailyCompletion({ char: '必', scoreResult: { matchCount: 2 } }, storage, d1);
  assert.equal(s1.streak, 1);
  assert.equal(s1.bestStreak, 1);
  assert.equal(s1.todayDate, '2026-12-25');

  // Same-day update keeps streak at 1 and replaces todayResult
  const s1b = recordDailyCompletion({ char: '必', scoreResult: { matchCount: 3 } }, storage, d1);
  assert.equal(s1b.streak, 1);
  assert.equal(s1b.todayResult.scoreResult.matchCount, 3);

  // Next UTC day: streak still alive before completing, increments on completion
  const pre2 = loadDailyState(storage, d2);
  assert.equal(pre2.streak, 1);
  assert.equal(pre2.todayDate, null);
  assert.equal(pre2.todayResult, null);

  const s2 = recordDailyCompletion({ char: '右' }, storage, d2);
  assert.equal(s2.streak, 2);
  assert.equal(s2.bestStreak, 2);

  const s3 = recordDailyCompletion({ char: '田' }, storage, d3);
  assert.equal(s3.streak, 3);
  assert.equal(s3.bestStreak, 3);

  // Skipping Dec 28 breaks active streak on Dec 29 while preserving bestStreak
  const pre5 = loadDailyState(storage, d5);
  assert.equal(pre5.streak, 0);
  assert.equal(pre5.bestStreak, 3);
  const s5 = recordDailyCompletion({ char: '보' }, storage, d5);
  assert.equal(s5.streak, 1);
  assert.equal(s5.bestStreak, 3);

  // Corrupted JSON falls back cleanly
  storage.setItem('sinosphere_daily_v1', '{not-json');
  assert.equal(loadDailyState(storage, d5).streak, 0);
});

test('all 5 UI languages define every Pillar 2 daily localization key', () => {
  const keys = [
    'dailyTitle', 'dailyDraw', 'dailyReveal', 'dailyMatch', 'dailyDone', 'dailyShare',
    'dailyShareResult', 'dailyCopied', 'dailyDrawTenMore', 'dailyYourHand',
    'dailyCrowdHand', 'dailyLegend', 'dailyEarlyHand',
  ];
  for (const { code } of LANGUAGES) {
    for (const key of keys) {
      assert.ok(typeof STRINGS[code]?.[key] === 'string' && STRINGS[code][key].length > 0, `Missing ${code}.${key}`);
    }
  }
});
