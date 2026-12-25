import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUrlWithState,
  charHref,
  isPlainLeftClick,
  parseUrlState,
  resolveGlyphToken,
  viewHref,
} from '../src/utils/urlState.js';

test('parseUrlState resolves /char/:token (BMP, Hangul, Ext G, U+XXXX), core views, and legacy ?char=/#hash', () => {
  // Real /char/<encoded> paths
  const aiPath = parseUrlState({ pathname: '/char/%E6%84%9B', search: '?region=kr&tab=jp', hash: '' });
  assert.equal(aiPath.view, 'matrix');
  assert.equal(aiPath.glyph?.id, 'U+611B');
  assert.equal(aiPath.glyph?.char, '愛');
  assert.equal(aiPath.region, 'kr');
  assert.equal(aiPath.tab, 'jp');

  // Direct Unicode, 4-byte Extension G surrogate pair, and U+XXXX tokens
  assert.equal(parseUrlState('/char/愛').glyph?.id, 'U+611B');
  assert.equal(parseUrlState(`/char/${encodeURIComponent('𰻞')}`).glyph?.id, 'U+30EDE');
  assert.equal(parseUrlState('/char/𰻞').glyph?.char, '𰻞');
  assert.equal(parseUrlState('/char/U+611B').glyph?.char, '愛');
  assert.equal(parseUrlState('/char/U%2B611B', '?region=tw', '').region, 'tw');
  assert.equal(parseUrlState('/char/u+30ede').glyph?.char, '𰻞');

  // Core view paths and /l/:id short letters
  assert.equal(parseUrlState('/letter').view, 'letter');
  assert.equal(parseUrlState('/letter').legacyHashView, null);
  assert.equal(parseUrlState('/history/').view, 'history');
  assert.equal(parseUrlState('/contributors', '?contributor=anon_abc12345', '').view, 'contributors');
  assert.equal(parseUrlState('/contributors', '?contributor=anon_abc12345', '').contributor, 'anon_abc12345');
  assert.equal(parseUrlState('/about').view, 'notes');
  assert.equal(parseUrlState('/donations').view, 'donations');
  assert.equal(parseUrlState('/l/ab12cd34').view, 'letter');
  assert.equal(parseUrlState('/l/ab12cd34').letterId, 'ab12cd34');

  // Legacy #view hashes mark legacyHashView, while #letter=<payload> and #replay=<payload> do NOT
  for (const [hash, expected] of [['#letter', 'letter'], ['#history', 'history'], ['#contributors', 'contributors'], ['#about', 'notes'], ['#donations', 'donations']]) {
    const u = parseUrlState('/', '', hash);
    assert.equal(u.view, expected);
    assert.equal(u.legacyHashView, expected);
  }
  const encodedLetter = parseUrlState('/', '', '#letter=v2~wshg~~YQ~YQ');
  assert.equal(encodedLetter.view, 'letter');
  assert.equal(encodedLetter.legacyHashView, null);
  const replay = parseUrlState('/', '', '#replay=abc123');
  assert.equal(replay.view, 'matrix');
  assert.equal(replay.legacyHashView, null);

  // Legacy query-only signature (?char=, ?g=) remains 100% supported
  const moon = parseUrlState('?char=%E6%9C%88');
  assert.equal(moon.glyph?.id, 'U+6708');
  assert.equal(moon.glyph?.char, '月');
  const boKr = parseUrlState('?tab=kr&char=%EB%B3%B4&region=kr&q=%EB%B3%B4');
  assert.equal(boKr.glyph?.id, 'U+BCF4');
  assert.equal(boKr.region, 'kr');
  assert.equal(boKr.tab, 'kr');
  assert.equal(boKr.q, '보');
  const byId = parseUrlState('?g=U%2B6708&region=jp');
  assert.equal(byId.glyph?.char, '月');
  assert.equal(byId.region, 'jp');
  const extG = parseUrlState(`?char=${encodeURIComponent('𰻞')}`);
  assert.equal(extG.glyph?.id, 'U+30EDE');

  // Invalid / malformed values fall back safely
  const invalid = parseUrlState('/char/%E0%A4%A', '?char=NOT_A_GLYPH&region=mars&tab=xx&contributor=../bad', '');
  assert.equal(invalid.glyph, null);
  assert.equal(invalid.region, null);
  assert.equal(invalid.tab, 'all');
  assert.equal(invalid.contributor, null);
  assert.equal(parseUrlState('/char/愛extra').glyph, null);
  assert.equal(parseUrlState('?region=kr').region, null);
});

test('buildUrlWithState & href helpers emit clean real paths while preserving query params', () => {
  assert.equal(charHref('愛'), '/char/%E6%84%9B');
  assert.equal(charHref({ char: '𰻞' }), `/char/${encodeURIComponent('𰻞')}`);
  assert.equal(viewHref('matrix'), '/');
  assert.equal(viewHref('letter'), '/letter');
  assert.equal(viewHref('notes'), '/about');
  assert.equal(viewHref('donations'), '/donations');
  assert.equal(isPlainLeftClick({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }), true);
  assert.equal(isPlainLeftClick({ button: 0, metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }), false);
  assert.equal(isPlainLeftClick({ button: 1, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }), false);

  // Open character modal -> /char/<char> preserving tab & utm
  const opened = buildUrlWithState(
    { pathname: '/', search: '?tab=kr&utm_source=x', hash: '' },
    { glyph: resolveGlyphToken('보'), region: null }
  );
  assert.equal(opened, '/char/%EB%B3%B4?tab=kr&utm_source=x');

  // Selecting showdown region adds &region=kr on /char/<char>
  const withRegion = buildUrlWithState(
    { pathname: '/char/%EB%B3%B4', search: '?tab=kr&utm_source=x', hash: '' },
    { region: 'kr' }
  );
  assert.equal(withRegion, '/char/%EB%B3%B4?tab=kr&utm_source=x&region=kr');

  // Closing character modal returns to / and strips region while keeping tab & utm
  const closed = buildUrlWithState(
    { pathname: '/char/%EB%B3%B4', search: '?tab=kr&utm_source=x&region=kr', hash: '' },
    { glyph: null }
  );
  assert.equal(closed, '/?tab=kr&utm_source=x');

  // Switching tab back to 'all' strips tab param cleanly
  assert.equal(buildUrlWithState({ pathname: '/', search: '?tab=kr&q=test', hash: '' }, { tab: 'all' }), '/?q=test');

  // Upgrading legacy #contributors + contributor query produces clean /contributors?contributor=...
  assert.equal(
    buildUrlWithState({ pathname: '/', search: '?contributor=anon_abc12345', hash: '#contributors' }, { view: 'contributors' }),
    '/contributors?contributor=anon_abc12345'
  );

  // Leaving /l/:id letter view resets pathname to /
  assert.equal(
    buildUrlWithState({ pathname: '/l/abc12345', search: '', hash: '' }, { view: 'matrix', contributor: null }),
    '/'
  );

  // Navigating to Donations / About / Letter produces real paths and strips char/region
  assert.equal(
    buildUrlWithState({ pathname: '/char/%E6%84%9B', search: '?tab=tw&region=tw', hash: '' }, { view: 'donations', glyph: null, region: null }),
    '/donations?tab=tw'
  );
  assert.equal(buildUrlWithState({ pathname: '/', search: '', hash: '#about' }, { view: 'notes' }), '/about');
  assert.equal(buildUrlWithState({ pathname: '/', search: '', hash: '' }, { view: 'letter' }), '/letter');
});
