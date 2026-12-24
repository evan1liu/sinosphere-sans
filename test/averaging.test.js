import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyDrawingToGlyph,
  fitBox,
  hungarianMatch,
  lineUpWithOrder,
  resample,
  validateStrokes,
} from '../shared/averaging.js';
import { CATALOG, CATALOG_BY_CHAR, GROUPS, sortFlagsByPopulation, getCatalogByGroup, getGroupCounts, rankCatalogForView } from '../shared/catalog.js';
import { getRegionalReadings } from '../shared/regionalReadings.js';
import { pickCrossRegionRound } from '../src/utils/shareSession.js';
import { buildStarterSeedStates } from '../shared/starterSeeds.js';

test('catalog covers all 5 Sinosphere regions with 10x+ expansion, zero duplicates, and population-ranked flags', () => {
  const counts = getGroupCounts();
  assert.ok(counts.all >= 4000, `Expected >= 4,000 glyphs (10x+ expansion), got ${counts.all}`);
  assert.equal(new Set(CATALOG.map((g) => g.char)).size, CATALOG.length, 'No duplicate characters allowed');
  assert.ok(counts.cn >= 2500, 'China should include Simplified + shared Hanzi');
  assert.ok(counts.jp >= 2100, 'Japan should include Joyo Kanji + Hiragana + Katakana');
  assert.ok(counts.kr >= 2100, 'Korea should include Hangul Jamo + everyday syllables + Educational Hanja');
  assert.ok(counts.tw >= 2500, 'Taiwan should include Traditional + all 37 Bopomofo');
  assert.ok(counts.hk >= 2500, 'Hong Kong should include Traditional + shared Hanzi');

  // Verify population-ranked flags (🇨🇳 > 🇯🇵 > 🇰🇷 > 🇹🇼 > 🇭🇰)
  assert.deepEqual(GROUPS.map((g) => g.id), ['all', 'cn', 'jp', 'kr', 'tw', 'hk']);
  assert.equal(GROUPS[0].flags, '🇨🇳🇯🇵🇰🇷🇹🇼🇭🇰');
  assert.equal(CATALOG_BY_CHAR['愛'].flags, '🇯🇵🇹🇼🇭🇰');
  assert.equal(CATALOG_BY_CHAR['必'].flags, '🇨🇳🇯🇵🇰🇷🇹🇼🇭🇰');
  assert.equal(CATALOG_BY_CHAR['龍'].flags, '🇰🇷🇹🇼🇭🇰');
  assert.equal(CATALOG_BY_CHAR['爱'].flags, '🇨🇳');
  assert.equal(CATALOG_BY_CHAR['ㄅ'].flags, '🇹🇼');
  assert.equal(CATALOG_BY_CHAR['あ'].flags, '🇯🇵');
  assert.equal(CATALOG_BY_CHAR['ア'].flags, '🇯🇵');
  assert.equal(CATALOG_BY_CHAR['ㄱ'].flags, '🇰🇷');
  assert.equal(CATALOG_BY_CHAR['한'].flags, '🇰🇷');

  // Common characters prioritized near the top
  assert.ok(CATALOG.slice(0, 15).some((g) => g.char === '愛'));
  assert.ok(CATALOG.slice(0, 15).some((g) => g.char === '必'));
  assert.ok(CATALOG.slice(0, 15).some((g) => g.char === '山'));

  // Every glyph must have strictly population-ordered flags, groups, and originNote
  for (const g of CATALOG) {
    assert.ok(g.flags.length > 0, `Missing flags on ${g.char}`);
    assert.equal(g.flags, sortFlagsByPopulation(g.flags), `Flags not population-ordered on ${g.char}: ${g.flags}`);
    assert.ok(g.groups.length > 0, `Missing groups on ${g.char}`);
    assert.ok(g.originNote.length > 5, `Missing originNote on ${g.char}`);
  }
  assert.ok(getCatalogByGroup('tw').some((g) => g.char === 'ㄅ'));
  assert.ok(!getCatalogByGroup('hk').some((g) => g.char === 'ㄅ'), 'Bopomofo should be Taiwan-only, not Hong Kong');
  assert.ok(getCatalogByGroup('jp').some((g) => g.char === 'ん'));
  assert.ok(getCatalogByGroup('kr').some((g) => g.char === '한'));
});

test('hungarianMatch recovers optimal bipartite permutation', () => {
  const cost = [
    [100, 2, 50],
    [50, 80, 1],
    [3, 90, 40],
  ];
  const assign = hungarianMatch(cost);
  assert.deepEqual(assign, [1, 2, 0]);
});

test('averaging aligns out-of-order strokes and tracks stroke order over time', () => {
  // Base 3-stroke character 山: 0=center vertical, 1=left-bottom L, 2=right vertical
  const base = [
    [[500, 180], [500, 780]],
    [[220, 420], [220, 780], [780, 780]],
    [[780, 400], [780, 820]],
  ];

  let state = {
    glyphId: 'U+5C71',
    char: '山',
    drawingCount: 0,
    strokeCount: 3,
    groups: {},
    meanStrokes: [],
    consensusOrder: [],
    dominantShare: 100,
    orderVariants: {},
    orderTimeline: [],
  };

  // First 2 hands draw center-first [0, 1, 2]
  let r1 = applyDrawingToGlyph(state, base, { region: 'tw_hk', nowIso: '2026-12-18T10:00:00Z' });
  assert.equal(r1.accepted, true);
  state = r1.state;
  assert.equal(r1.summary.matchedOrder, '0-1-2');

  let r2 = applyDrawingToGlyph(state, base, { region: 'jp', nowIso: '2026-12-19T10:00:00Z' });
  assert.equal(r2.accepted, true);
  state = r2.state;
  assert.deepEqual(state.consensusOrder, [0, 1, 2]);

  // Next 5 hands draw left-first [1, 0, 2] -> consensus stroke order shifts over time!
  const leftFirst = [base[1], base[0], base[2]];
  for (let i = 0; i < 5; i++) {
    const r = applyDrawingToGlyph(state, leftFirst, {
      region: 'cn',
      nowIso: `2026-12-2${i}T12:00:00Z`,
    });
    assert.equal(r.accepted, true);
    assert.equal(r.summary.matchedOrder, '1-0-2');
    state = r.state;
  }

  assert.deepEqual(state.consensusOrder, [1, 0, 2]);
  assert.ok(state.orderVariants['0-1-2'].count === 2);
  assert.ok(state.orderVariants['1-0-2'].count === 5);
  assert.ok(state.orderTimeline.length >= 4, 'Expected chronological timeline snapshots');
  assert.equal(state.orderTimeline[0].dominantOrder, '0-1-2');
  assert.equal(state.orderTimeline[state.orderTimeline.length - 1].dominantOrder, '1-0-2');
});

test('validateStrokes rejects empty or tiny scribbles', () => {
  assert.equal(validateStrokes([]).ok, false);
  assert.equal(validateStrokes([[[100, 100], [102, 101]]]).ok, false);
  assert.equal(validateStrokes([[[200, 500], [800, 500]]]).ok, true);
});

test('starter seeds produce valid averaged glyphs with stroke-order timelines', () => {
  const { states, totalDrawings } = buildStarterSeedStates(new Date('2026-12-23T12:00:00Z'));
  assert.ok(totalDrawings >= 100);
  const bi = states['U+5FC5']; // 必
  assert.ok(bi, 'Starter seed for 必 must exist');
  assert.equal(bi.strokeCount, 5);
  assert.ok(Object.keys(bi.orderVariants).length >= 3, '必 should capture multiple regional stroke orders');
  assert.ok(bi.orderTimeline.length >= 4, '必 should have multi-step stroke order timeline');
});

test('lineUpWithOrder preserves clean alignment after fitBox + resample', () => {
  const s1 = fitBox([[[100, 100], [900, 100]], [[500, 100], [500, 900]]]).map((l) => resample(l));
  const s2 = fitBox([[[500, 100], [500, 900]], [[100, 100], [900, 100]]]).map((l) => resample(l));
  const res = lineUpWithOrder(s2, s1, false);
  assert.deepEqual(res.drawnOrderOfCanonical, [1, 0]);
});

test('Korea tab and Korea game round prioritize Hangul while preserving KR flags on Hanja', () => {
  const krList = getCatalogByGroup('kr');
  assert.ok(krList.slice(0, 20).every((g) => g.scriptType === 'hangul_syllable'), 'Korea tab should list Hangul syllables first');
  assert.ok(CATALOG_BY_CHAR['必'].flags.includes('🇰🇷'), 'Hanja must keep KR flag');
  assert.ok(CATALOG_BY_CHAR['山'].flags.includes('🇰🇷'), 'Shared Hanja must keep KR flag');

  const krRound = pickCrossRegionRound('kr');
  assert.equal(krRound.length, 10);
  assert.ok(
    krRound.slice(0, 7).every((g) => g.scriptType === 'hangul_syllable' || g.scriptType === 'hangul_jamo'),
    'First 7 characters for Korean players should be actual Hangul'
  );
  assert.ok(
    krRound.slice(7).every((g) => !g.groups.includes('kr')),
    'Last 3 characters should come from neighboring countries'
  );
});

test('sub-Zipfian sampling lifts low-frequency and undrawn characters while still favoring everyday frequency', () => {
  const cnPool = CATALOG.filter((g) => g.groups.includes('cn'));
  const rankOf = new Map(cnPool.map((g, i) => [g.id, i]));
  const pickedIds = new Set();
  let top200Hits = 0;
  let tailHits = 0;

  let seed = 42;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  // Fresh atlas: top 200 should still beat equal-sized tail slice (200 chars), while tail gets healthy coverage
  let tail200Hits = 0;
  for (let i = 0; i < 200; i++) {
    const round = pickCrossRegionRound('cn', { rng });
    assert.equal(round.length, 10);
    for (const g of round.slice(0, 7)) {
      pickedIds.add(g.id);
      const r = rankOf.get(g.id) ?? 9999;
      if (r < 200) top200Hits++;
      if (r >= 1500) tailHits++;
      if (r >= cnPool.length - 200) tail200Hits++;
    }
  }
  assert.ok(pickedIds.size >= 850, `Expected wide typeface coverage (>=850 unique chars in 200 rounds), got ${pickedIds.size}`);
  assert.ok(top200Hits > tail200Hits, `Expected top-200 chars (${top200Hits}) to appear more often than bottom-200 chars (${tail200Hits})`);
  assert.ok(tailHits >= 200, `Expected low-frequency tail chars (${tailHits}) to get meaningful coverage so font can complete`);

  // Saturated top-200 atlas: undrawn characters should strongly outpace already-saturated top-200 chars
  const saturatedAtlas = Object.fromEntries(cnPool.slice(0, 200).map((g) => [g.id, { n: 60 }]));
  let undrawnHits = 0;
  for (let i = 0; i < 40; i++) {
    for (const g of pickCrossRegionRound('cn', { atlas: saturatedAtlas, rng }).slice(0, 7)) {
      if (!saturatedAtlas[g.id]) undrawnHits++;
    }
  }
  assert.ok(undrawnHits >= 270, `Expected >=96% undrawn picks when top-200 is saturated, got ${undrawnHits}/280`);
});

test('cross-region last 3 slots rotate fairly across ALL 4 other regions including Taiwan and Hong Kong', () => {
  let seed = 1337;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  for (const origin of ['cn', 'jp', 'kr', 'tw', 'hk']) {
    const seenOtherGroups = new Set();
    for (let i = 0; i < 40; i++) {
      const round = pickCrossRegionRound(origin, { rng });
      assert.equal(round.length, 10, `Expected 10 chars for ${origin}`);
      const lastThree = round.slice(7);
      assert.equal(lastThree.length, 3);
      for (const g of lastThree) {
        assert.equal(g.isCrossRegion, true);
        assert.notEqual(g.crossGroup, origin);
        assert.ok(!g.groups.includes(origin), `Cross-region glyph ${g.char} (${g.flags}) should not belong to ${origin}`);
        seenOtherGroups.add(g.crossGroup);
      }
    }
    const expected = ['cn', 'jp', 'kr', 'tw', 'hk'].filter((r) => r !== origin);
    for (const r of expected) {
      assert.ok(seenOtherGroups.has(r), `Expected ${origin} rounds to include neighboring region ${r} in last 3 slots`);
    }
  }
});

test('regionalReadings returns accurate per-country Latin pronunciations filtered to active regions', () => {
  const shan = getRegionalReadings(CATALOG_BY_CHAR['山']);
  assert.ok(shan.some((r) => r.flags === '🇨🇳🇹🇼' && r.reading === 'shān'));
  assert.ok(shan.some((r) => r.flags === '🇯🇵' && r.reading.includes('san')));
  assert.ok(shan.some((r) => r.flags === '🇰🇷' && r.reading === 'san'));
  assert.ok(shan.some((r) => r.flags === '🇭🇰' && r.reading === 'saan1'));

  const ai = getRegionalReadings(CATALOG_BY_CHAR['愛']);
  assert.ok(!ai.some((r) => r.flags.includes('🇨🇳')), 'Traditional 愛 should not show CN reading');
  assert.ok(ai.some((r) => r.flags === '🇹🇼' && r.reading === 'ài'));
  assert.ok(ai.some((r) => r.flags === '🇯🇵' && r.reading.includes('ai')));
  assert.ok(ai.some((r) => r.flags === '🇭🇰' && r.reading === 'oi3'));

  const hk = getRegionalReadings(CATALOG_BY_CHAR['嘅']);
  assert.deepEqual(hk, [{ flags: '🇭🇰', reading: 'ge3' }]);
});

test('rankCatalogForView keeps 愛 #1 on All and leads with country-unique glyphs on each country tab', () => {
  const atlas = {
    [CATALOG_BY_CHAR['必'].id]: { n: 500 },
    [CATALOG_BY_CHAR['愛'].id]: { n: 120 },
    [CATALOG_BY_CHAR['한'].id]: { n: 12 },
    [CATALOG_BY_CHAR['あ'].id]: { n: 18 },
    [CATALOG_BY_CHAR['爱'].id]: { n: 40 },
    [CATALOG_BY_CHAR['嘅'].id]: { n: 5 },
  };
  const allRanked = rankCatalogForView(CATALOG, 'all', atlas);
  assert.equal(allRanked[0].char, '愛', '愛 must stay #1 on All even if 必 has more drawings');
  assert.equal(allRanked[1].char, '必');

  const krRanked = rankCatalogForView(getCatalogByGroup('kr'), 'kr', atlas);
  assert.ok(krRanked.slice(0, 50).every((g) => g.flags === '🇰🇷'), 'Korea tab must lead with pure Hangul ahead of high-count Hanja');
  assert.equal(krRanked[0].char, '한');

  const jpRanked = rankCatalogForView(getCatalogByGroup('jp'), 'jp', atlas);
  assert.equal(jpRanked[0].flags, '🇯🇵', 'Japan tab must lead with uniquely Japanese glyphs');

  const cnRanked = rankCatalogForView(getCatalogByGroup('cn'), 'cn', atlas);
  assert.equal(cnRanked[0].flags, '🇨🇳', 'China tab must lead with uniquely Simplified glyphs');

  const hkRanked = rankCatalogForView(getCatalogByGroup('hk'), 'hk', atlas);
  assert.equal(hkRanked[0].flags, '🇭🇰', 'Hong Kong tab must lead with uniquely Cantonese glyphs');
});
