import test from 'node:test';
import assert from 'node:assert/strict';
import { buildUrlWithState, parseUrlState, resolveGlyphToken } from '../src/utils/urlState.js';

test('parseUrlState resolves BMP, Hangul, Extension G surrogate pairs, and U+XXXX IDs', () => {
  const moon = parseUrlState('?char=%E6%9C%88');
  assert.equal(moon.glyph?.id, 'U+6708');
  assert.equal(moon.glyph?.char, '月');
  assert.equal(moon.region, null);
  assert.equal(moon.tab, 'all');

  const boKr = parseUrlState('?tab=kr&char=%EB%B3%B4&region=kr&q=%EB%B3%B4');
  assert.equal(boKr.glyph?.id, 'U+BCF4');
  assert.equal(boKr.glyph?.char, '보');
  assert.equal(boKr.region, 'kr');
  assert.equal(boKr.tab, 'kr');
  assert.equal(boKr.q, '보');

  // Legacy ?g=U+XXXX and 4-byte Unicode 16.0 Extension G character 𰻞 (U+30EDE)
  const byId = parseUrlState('?g=U%2B6708&region=jp');
  assert.equal(byId.glyph?.char, '月');
  assert.equal(byId.region, 'jp');

  const extG = parseUrlState(`?char=${encodeURIComponent('𰻞')}`);
  assert.equal(extG.glyph?.id, 'U+30EDE');
  assert.equal(extG.glyph?.char, '𰻞');

  // Invalid / unknown values fall back safely
  const invalid = parseUrlState('?char=NOT_A_GLYPH&region=mars&tab=xx&contributor=../bad');
  assert.equal(invalid.glyph, null);
  assert.equal(invalid.region, null);
  assert.equal(invalid.tab, 'all');
  assert.equal(invalid.contributor, null);

  // Region is ignored when no valid glyph is open
  const strayRegion = parseUrlState('?region=kr');
  assert.equal(strayRegion.glyph, null);
  assert.equal(strayRegion.region, null);
});

test('buildUrlWithState updates char/region/tab/q/contributor cleanly while preserving unknown params & hashes', () => {
  // Open character modal preserves existing tab, q, utm params, and hash
  const opened = buildUrlWithState(
    { pathname: '/', search: '?tab=kr&utm_source=x', hash: '' },
    { glyph: resolveGlyphToken('보'), region: null }
  );
  assert.equal(opened, '/?tab=kr&utm_source=x&char=%EB%B3%B4');

  // Selecting showdown region adds &region=kr
  const withRegion = buildUrlWithState(
    { pathname: '/', search: '?tab=kr&utm_source=x&char=%EB%B3%B4', hash: '' },
    { region: 'kr' }
  );
  assert.equal(withRegion, '/?tab=kr&utm_source=x&char=%EB%B3%B4&region=kr');

  // Closing character modal removes BOTH char and region while keeping tab & utm
  const closed = buildUrlWithState(
    { pathname: '/', search: '?tab=kr&utm_source=x&char=%EB%B3%B4&region=kr', hash: '' },
    { glyph: null }
  );
  assert.equal(closed, '/?tab=kr&utm_source=x');

  // Switching tab back to 'all' strips tab param cleanly
  const allTab = buildUrlWithState(
    { pathname: '/', search: '?tab=kr&q=test', hash: '' },
    { tab: 'all' }
  );
  assert.equal(allTab, '/?q=test');

  // Opening a glyph from #history preserves #history hash
  const fromHistory = buildUrlWithState(
    { pathname: '/', search: '', hash: '#history' },
    { glyph: resolveGlyphToken('月') }
  );
  assert.equal(fromHistory, '/?char=%E6%9C%88#history');

  // Contributor drill-down round-trips cleanly with #contributors
  const contribUrl = buildUrlWithState(
    { pathname: '/', search: '', hash: '#contributors' },
    { contributor: 'anon_abc12345' }
  );
  assert.equal(contribUrl, '/?contributor=anon_abc12345#contributors');
  assert.equal(parseUrlState('?contributor=anon_abc12345').contributor, 'anon_abc12345');

  // Leaving /l/:id letter view resets pathname to /
  const backHome = buildUrlWithState(
    { pathname: '/l/abc12345', search: '', hash: '' },
    { view: 'matrix', contributor: null }
  );
  assert.equal(backHome, '/');

  // Navigating to Donations sidebar page updates hash to #donations and clears char/region
  const toDonations = buildUrlWithState(
    { pathname: '/', search: '?tab=tw&char=%E6%84%9B', hash: '' },
    { view: 'donations', glyph: null, region: null }
  );
  assert.equal(toDonations, '/?tab=tw#donations');

  // Daily showdown ?daily=1 parses and round-trips cleanly without colliding with char/region
  assert.equal(parseUrlState('?daily=1').daily, true);
  assert.equal(parseUrlState('?daily=true').daily, true);
  assert.equal(parseUrlState('').daily, false);
  assert.equal(
    buildUrlWithState({ pathname: '/', search: '?tab=jp&char=%E6%9C%88&region=jp', hash: '' }, { daily: true }),
    '/?tab=jp&daily=1'
  );
  assert.equal(
    buildUrlWithState({ pathname: '/', search: '?tab=jp&daily=1', hash: '' }, { daily: false }),
    '/?tab=jp'
  );
  assert.equal(
    buildUrlWithState({ pathname: '/', search: '?daily=1', hash: '' }, { glyph: resolveGlyphToken('月') }),
    '/?char=%E6%9C%88'
  );
});
