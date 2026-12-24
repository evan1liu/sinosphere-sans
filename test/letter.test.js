import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_LETTER_LEN,
  encodeLetterPayload,
  decodeLetterPayload,
  buildLetterUrl,
  buildLetterTimeline,
} from '../src/utils/letterShare.js';
import { CATALOG_BY_CHAR } from '../shared/catalog.js';

test('encodeLetterPayload / decodeLetterPayload round-trips CJKV, newlines, emojis, from, and colorByOrder', () => {
  const input = {
    text: '生日快樂！\nありがとう · 사랑해 🎉',
    from: 'Evan 漢',
    colorByOrder: true,
  };
  const encoded = encodeLetterPayload(input);
  assert.match(encoded, /^v1~1~[A-Za-z0-9\-_]+~[A-Za-z0-9\-_]+$/);

  const decoded = decodeLetterPayload(`#letter=${encoded}`);
  assert.deepEqual(decoded, input);

  // Also works without #letter= prefix and with default optional fields
  const bare = encodeLetterPayload({ text: '平安喜樂' });
  assert.deepEqual(decodeLetterPayload(bare), {
    text: '平安喜樂',
    from: '',
    colorByOrder: false,
  });
  assert.equal(buildLetterUrl({ text: '平安喜樂' }), `#letter=${bare}`);
});

test('encodeLetterPayload and decodeLetterPayload enforce MAX_LETTER_LEN and 32-char from truncation by codepoints', () => {
  const longText = '🎂'.repeat(MAX_LETTER_LEN + 25);
  const longFrom = '字'.repeat(45);
  const encoded = encodeLetterPayload({ text: longText, from: longFrom, colorByOrder: false });
  const decoded = decodeLetterPayload(encoded);
  assert.ok(decoded);
  assert.equal(Array.from(decoded.text).length, MAX_LETTER_LEN);
  assert.equal(Array.from(decoded.from).length, 32);
});

test('decodeLetterPayload returns null for empty, whitespace-only, or malformed inputs', () => {
  for (const bad of ['', null, undefined, '#letter=', 'v2~0~~YQ', 'v1~2~~YQ', 'v1~0~~***', encodeLetterPayload({ text: '   \n  ' })]) {
    assert.equal(decodeLetterPayload(bad), null, `Expected null for ${String(bad)}`);
  }
});

test('buildLetterTimeline computes stroke-length-proportional timing and aggregate hands/flags', () => {
  const yi = CATALOG_BY_CHAR['一'];
  const ai = CATALOG_BY_CHAR['愛'];
  const atlas = {
    [yi.id]: { n: 12, s: [[[100, 500], [900, 500]]], o: [0] },
    [ai.id]: {
      n: 30,
      s: [
        [[480, 140], [520, 180]], // short dot (~57)
        [[150, 400], [850, 400]], // long stroke (700)
      ],
      o: [0, 1],
    },
  };
  const tl = buildLetterTimeline('一愛\n!', atlas);
  assert.equal(tl.lines.length, 2);
  assert.equal(tl.totalSteps, 4); // 1 + 2 + 1 fallback
  assert.equal(tl.totalHands, 42);
  assert.ok(tl.uniqueFlags.includes('🇨🇳'));
  assert.ok(tl.steps[2].drawMs > tl.steps[1].drawMs, 'longer stroke must take longer than short dot');
  assert.equal(tl.steps[1].gapMs, 75, 'intra-char pen lift');
  assert.equal(tl.steps[2].gapMs, 170, 'inter-char gap');
});
