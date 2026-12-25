import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  ALGO_VERSION,
  applyDrawingToGlyph,
  dominantGroupKey,
  fitBox,
  hungarianMatch,
  lineUpWithOrder,
  recomputeGlyphFromDrawings,
  resample,
  shapeSimilarity,
  validateStrokes,
} from '../shared/averaging.js';
import { minStrokeTangentCos, strokeTangentStats } from '../shared/strokeGeometry.js';
import { computeRegionalShowdown } from '../shared/regionalShowdown.js';
import { STRINGS } from '../shared/i18n.js';
import { CATALOG, CATALOG_BY_CHAR, GROUPS, sortFlagsByPopulation, getCatalogByGroup, getGroupCounts, rankCatalogForView } from '../shared/catalog.js';
import { getRegionalReadings } from '../shared/regionalReadings.js';
import { pointsToSmoothPath } from '../shared/strokePath.js';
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
  const krOwn = krRound.filter((g) => !g.isCrossRegion);
  const krCross = krRound.filter((g) => g.isCrossRegion);
  assert.equal(krOwn.length, 6);
  assert.equal(krCross.length, 4);
  assert.ok(
    krOwn.every((g) => g.scriptType === 'hangul_syllable' || g.scriptType === 'hangul_jamo'),
    'Own-region characters for Korean players should be actual Hangul'
  );
  assert.ok(
    krCross.every((g) => !g.groups.includes('kr')),
    'Neighboring-region characters should come from neighboring countries'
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
    for (const g of round.filter((item) => !item.isCrossRegion)) {
      pickedIds.add(g.id);
      const r = rankOf.get(g.id) ?? 9999;
      if (r < 200) top200Hits++;
      if (r >= 1500) tailHits++;
      if (r >= cnPool.length - 200) tail200Hits++;
    }
  }
  assert.ok(pickedIds.size >= 750, `Expected wide typeface coverage (>=750 unique chars in 200 rounds), got ${pickedIds.size}`);
  assert.ok(top200Hits > tail200Hits, `Expected top-200 chars (${top200Hits}) to appear more often than bottom-200 chars (${tail200Hits})`);
  assert.ok(tailHits >= 160, `Expected low-frequency tail chars (${tailHits}) to get meaningful coverage so font can complete`);

  // Saturated top-200 atlas: undrawn characters should strongly outpace already-saturated top-200 chars
  const saturatedAtlas = Object.fromEntries(cnPool.slice(0, 200).map((g) => [g.id, { n: 60 }]));
  let undrawnHits = 0;
  let totalOwn = 0;
  for (let i = 0; i < 40; i++) {
    for (const g of pickCrossRegionRound('cn', { atlas: saturatedAtlas, rng }).filter((item) => !item.isCrossRegion)) {
      totalOwn++;
      if (!saturatedAtlas[g.id]) undrawnHits++;
    }
  }
  assert.ok(undrawnHits >= Math.floor(totalOwn * 0.96), `Expected >=96% undrawn picks when top-200 is saturated, got ${undrawnHits}/${totalOwn}`);
});

test('cross-region slots rotate fairly across ALL 4 other regions including Taiwan and Hong Kong', () => {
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
      const crossChars = round.filter((g) => g.isCrossRegion);
      assert.equal(crossChars.length, 4);
      for (const g of crossChars) {
        assert.equal(g.isCrossRegion, true);
        assert.notEqual(g.crossGroup, origin);
        assert.ok(!g.groups.includes(origin), `Cross-region glyph ${g.char} (${g.flags}) should not belong to ${origin}`);
        seenOtherGroups.add(g.crossGroup);
      }
    }
    const expected = ['cn', 'jp', 'kr', 'tw', 'hk'].filter((r) => r !== origin);
    for (const r of expected) {
      assert.ok(seenOtherGroups.has(r), `Expected ${origin} rounds to include neighboring region ${r}`);
    }
  }
});

test('progressive rising-floor frontier walks n=0 -> 1 -> 2 -> 3 -> 4 -> 5 while keeping everyday chars', () => {
  const twPool = CATALOG.filter((g) => g.groups.includes('tw'));
  let seed = 9001;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  for (const floorN of [0, 1, 2, 3, 4, 5]) {
    // Only 20 rare tail glyphs sit at floorN; every other glyph is already at n=15
    const atlas = Object.fromEntries(
      twPool.map((g, i) => [g.id, i >= twPool.length - 20 ? floorN : 15])
    );
    const round = pickCrossRegionRound('tw', { atlas, rng });
    const ownChars = round.filter((g) => !g.isCrossRegion);
    const frontierHits = ownChars.filter((g) => (atlas[g.id] || 0) === floorN).length;
    const everydayHits = ownChars.length - frontierHits;
    assert.ok(frontierHits >= 2, `Expected >=2 own-region frontier picks at n=${floorN}, got ${frontierHits}`);
    assert.ok(everydayHits >= 2, `Expected everyday glyphs preserved alongside n=${floorN}, got ${everydayHits}`);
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

const CLEAN_HON_6 = [
  [[430, 150], [570, 150]],
  [[250, 250], [750, 250]],
  [[500, 310], [360, 360], [370, 460], [500, 500], [630, 450], [620, 350], [500, 310]],
  [[500, 540], [500, 650]],
  [[200, 650], [800, 650]],
  [[300, 710], [300, 860], [730, 860]],
];
const SLOPPY_HON_5 = [
  [[280, 230], [740, 240]],
  [[500, 315], [370, 370], [385, 470], [510, 495], [620, 445], [610, 350], [500, 315]],
  [[500, 545], [505, 650]],
  [[210, 655], [790, 650]],
  [[305, 715], [310, 855], [720, 855]],
];
const jitter = (strokes, dx, dy) => strokes.map((s) => s.map(([x, y]) => [x + dx, y + dy]));

test('혼 regression: 8 clean 6-stroke drawings are never hijacked by 1 sloppy 5-stroke drawing', () => {
  let state = { glyphId: 'U+D63C', char: '혼', drawingCount: 0, strokeCount: 0, groups: {}, meanStrokes: [], consensusOrder: [], dominantShare: 100, orderVariants: {}, orderTimeline: [] };
  for (let i = 0; i < 8; i++) {
    const res = applyDrawingToGlyph(state, jitter(CLEAN_HON_6, (i % 3) * 6 - 6, (i % 2) * 5), { region: 'kr', nowIso: `2026-12-20T0${i}:00:00Z` });
    assert.equal(res.accepted, true);
    state = res.state;
  }
  assert.equal(state.strokeCount, 6);
  assert.equal(state.groups['6'].count, 8);
  const beforeMean = structuredClone(state.meanStrokes);

  const sloppy = applyDrawingToGlyph(state, SLOPPY_HON_5, { region: 'kr', nowIso: '2026-12-21T10:00:00Z' });
  assert.equal(sloppy.accepted, true);
  assert.equal(sloppy.state.dominantGroupKey, '6');
  assert.equal(dominantGroupKey(sloppy.state.groups), '6');
  assert.equal(sloppy.state.strokeCount, 6);
  assert.equal(sloppy.state.groups['6'].count, 8);
  assert.equal(sloppy.state.groups['5'].count, 1);
  assert.equal(sloppy.state.orderVariants['0-1-2-3-4-5'].count, 8, '6-stroke order votes must remain intact');
  assert.deepEqual(sloppy.state.meanStrokes, beforeMean, 'Minority stroke-count drawing must not distort majority mean');
});

test('费 regression: early non-dominant stroke-order votes are preserved when that stroke count overtakes', () => {
  let state = { glyphId: 'U+D63C', char: '혼', drawingCount: 0, strokeCount: 0, groups: {}, meanStrokes: [], consensusOrder: [], dominantShare: 100, orderVariants: {}, orderTimeline: [] };
  state = applyDrawingToGlyph(state, SLOPPY_HON_5, { region: 'tw', nowIso: '2026-12-24T07:00:00Z' }).state;
  state = applyDrawingToGlyph(state, CLEAN_HON_6, { region: 'kr', nowIso: '2026-12-24T07:01:00Z' }).state;
  state = applyDrawingToGlyph(state, jitter(CLEAN_HON_6, 4, -3), { region: 'cn', nowIso: '2026-12-24T07:02:00Z' }).state;
  const swapped = [CLEAN_HON_6[1], CLEAN_HON_6[0], ...CLEAN_HON_6.slice(2)];
  state = applyDrawingToGlyph(state, swapped, { region: 'other', nowIso: '2026-12-24T07:03:00Z' }).state;
  assert.equal(state.strokeCount, 6);
  assert.deepEqual(state.consensusOrder, [0, 1, 2, 3, 4, 5]);
  assert.equal(state.orderVariants['0-1-2-3-4-5'].count, 2);
  assert.equal(state.dominantShare, 67);
});

test('cross-stroke-count random scribble is rejected when dominant cluster has >= 4 drawings', () => {
  assert.ok(shapeSimilarity(CLEAN_HON_6, SLOPPY_HON_5) > 0.75, 'Similar shapes across stroke counts should score high');
  const slash = [[[150, 150], [850, 850]]];
  assert.ok(shapeSimilarity(CLEAN_HON_6, slash) < 0.42, 'Random diagonal slash should score below 0.42');

  let state = { glyphId: 'U+D63C', char: '혼', drawingCount: 0, strokeCount: 0, groups: {}, meanStrokes: [], consensusOrder: [], dominantShare: 100, orderVariants: {}, orderTimeline: [] };
  for (let i = 0; i < 4; i++) state = applyDrawingToGlyph(state, jitter(CLEAN_HON_6, i * 4, -i * 3), { region: 'kr' }).state;

  const rejected = applyDrawingToGlyph(state, slash, { region: 'other' });
  assert.equal(rejected.accepted, false);
  assert.equal(rejected.state.drawingCount, 4);
});

test('extreme same-stroke-count outlier is rejected and never force-merged even at MAX_FORMS', () => {
  const shan = [[[500, 180], [500, 780]], [[220, 420], [220, 780], [780, 780]], [[780, 400], [780, 820]]];
  let state = { glyphId: 'U+5C71', char: '山', drawingCount: 0, strokeCount: 0, groups: {}, meanStrokes: [], consensusOrder: [], dominantShare: 100, orderVariants: {}, orderTimeline: [] };
  for (let i = 0; i < 5; i++) state = applyDrawingToGlyph(state, jitter(shan, i * 3, i * 2), { region: 'tw' }).state;

  // Fill remaining 3 same-stroke-count slots (total 4 = MAX_FORMS) to verify no force-merge occurs
  for (let k = 1; k <= 3; k++) {
    state.groups[`3.${k}`] = { n: 1, count: 1, sum: state.groups['3'].sum.map((l) => l.map(([x, y]) => [x / state.groups['3'].n, y / state.groups['3'].n])) };
  }
  const beforeMean = structuredClone(state.meanStrokes);
  // 2 normal strokes + 1 wild stroke far in opposite corner -> fails maxStrokeFar guard
  const oneWildStroke = [shan[0], shan[1], [[140, 140], [860, 140]]];
  const res = applyDrawingToGlyph(state, oneWildStroke, { region: 'other' });
  assert.equal(res.accepted, false, 'Extreme same-stroke-count outlier must be rejected');
  assert.deepEqual(res.state.meanStrokes, beforeMean);
  assert.equal(Object.keys(res.state.groups).filter((k) => parseInt(k, 10) === 3).length, 4);
});

test('recomputeGlyphFromDrawings drops early trolls and minority stroke counts to recover clean consensus', () => {
  const troll6A = [[[140, 140], [860, 140]], [[860, 140], [140, 860]], [[140, 200], [140, 860]], [[860, 200], [860, 860]], [[140, 860], [860, 860]], [[200, 500], [800, 180]]];
  const troll6B = [[[150, 850], [850, 150]], [[150, 150], [850, 850]], [[150, 450], [850, 450]], [[450, 150], [450, 850]], [[180, 180], [220, 820]], [[780, 180], [820, 820]]];
  const rawDrawings = [
    { strokes: troll6A, region: 'other', createdAt: '2026-12-18T00:00:00Z' },
    { strokes: troll6B, region: 'other', createdAt: '2026-12-18T01:00:00Z' },
    ...Array.from({ length: 8 }, (_, i) => ({
      strokes: jitter(CLEAN_HON_6, (i % 3) * 5 - 5, (i % 2) * 4),
      region: 'kr',
      createdAt: `2026-12-19T0${i}:00:00Z`,
    })),
    ...Array.from({ length: 5 }, (_, i) => ({
      strokes: jitter(SLOPPY_HON_5, i * 4, -i * 3),
      region: 'kr',
      createdAt: `2026-12-20T0${i}:00:00Z`,
    })),
  ];

  const clean = recomputeGlyphFromDrawings({ id: 'U+D63C', char: '혼' }, rawDrawings);
  assert.equal(clean.strokeCount, 6, 'Should select the majority 6-stroke bucket');
  assert.equal(clean.dominantGroupKey, '6');
  assert.equal(clean.drawingCount, rawDrawings.length, 'Should preserve total drawingCount');
  assert.equal(clean.groups['6'].count, 8, 'Both early trolls must be trimmed, keeping all 8 clean drawings');
  assert.equal(clean.recomputeStats.bucketOutliersRemoved, 2);
  assert.equal(clean.recomputeStats.otherStrokeCountDropped, 5);
  assert.ok(shapeSimilarity(clean.meanStrokes, CLEAN_HON_6) > 0.95, 'Recomputed glyph must closely match clean 혼');
  assert.equal(clean.orderVariants['0-1-2-3-4-5'].count, 8);
  assert.ok(clean.orderTimeline.length >= 4);
});

test('pointsToSmoothPath smooths gentle curves with Q Bezier while preserving sharp 90-degree corners', () => {
  const gentleArc = [[200, 500], [320, 320], [500, 240], [680, 320], [800, 500]];
  const arcPath = pointsToSmoothPath(gentleArc);
  assert.ok(arcPath.includes(' Q '), `Expected smooth quadratic curves on gentle arc, got: ${arcPath}`);

  const sharpCorner = [[200, 200], [800, 200], [800, 800]];
  const cornerPath = pointsToSmoothPath(sharpCorner);
  assert.ok(!cornerPath.includes(' Q '), `Expected sharp 90-degree corner to remain crisp L, got: ${cornerPath}`);
  assert.equal(cornerPath, 'M 200 200 L 800 200 L 800 800');
});

test('보 regression: bimodal same-stroke-count allographs split cleanly instead of mashing into a warped mean', () => {
  // Form A (majority): U-cup + horizontal crossbar + stem + base
  const formA = [
    [[260, 220], [260, 560], [500, 580], [740, 560], [740, 220]],
    [[280, 390], [720, 390]],
    [[500, 580], [500, 800]],
    [[180, 810], [820, 810]],
  ];
  // Form B (minority, same 4 strokes, incompatible ㅂ segmentation): left-L + right-J + stem + base
  const formB = [
    [[260, 220], [260, 390], [720, 390]],
    [[740, 220], [740, 570], [260, 570]],
    [[500, 580], [500, 800]],
    [[180, 810], [820, 810]],
  ];
  let state = { glyphId: 'U+BCF4', char: '보', drawingCount: 0, strokeCount: 0, groups: {}, meanStrokes: [], consensusOrder: [], dominantShare: 100, orderVariants: {}, orderTimeline: [] };
  state = applyDrawingToGlyph(state, formB, { region: 'kr' }).state;
  for (let i = 0; i < 5; i++) {
    state = applyDrawingToGlyph(state, formA, { region: 'kr' }).state;
  }
  assert.ok(Object.keys(state.groups).length >= 2, 'Incompatible 4-stroke forms must stay in separate sub-groups');
  const crossbar = state.meanStrokes[1];
  const spanX = Math.max(...crossbar.map((p) => p[0])) - Math.min(...crossbar.map((p) => p[0]));
  const spanY = Math.max(...crossbar.map((p) => p[1])) - Math.min(...crossbar.map((p) => p[1]));
  assert.ok(spanX > 300, `Expected full-width crossbar, got spanX=${Math.round(spanX)}`);
  assert.ok(spanY < 60, `Expected clean horizontal crossbar, got spanY=${Math.round(spanY)}`);
});

test('腎 regression: incompatible high-stroke shortcuts split instead of mashing and clean tighter canonical cluster wins', () => {
  // Canonical 13-stroke 腎: 臣 (7) + 又 (2) + 月 (4)
  const shen13 = [
    [[180, 140], [180, 460]],
    [[180, 145], [460, 145]],
    [[320, 145], [320, 245]],
    [[180, 245], [440, 245], [440, 345]],
    [[180, 345], [440, 345]],
    [[320, 345], [320, 455]],
    [[180, 455], [465, 455]],
    [[555, 175], [810, 175], [690, 330], [545, 445]],
    [[585, 225], [700, 345], [835, 450]],
    [[315, 550], [315, 730], [285, 860]],
    [[315, 550], [690, 550], [690, 860], [635, 835]],
    [[320, 650], [680, 650]],
    [[320, 745], [680, 745]],
  ];
  const perturb = (strokes, amp, phase = 0) =>
    strokes.map((s, si) =>
      s.map(([x, y], pi) => [
        x + Math.sin(si * 2.1 + pi * 0.6 + phase) * amp,
        y + Math.cos(si * 1.7 + pi * 0.5 + phase) * amp,
      ])
    );

  // 2 clean agreeing 13-stroke canonical drawings
  const canon13A = perturb(shen13, 12, 0.2);
  const canon13B = perturb(shen13, 14, 2.4);

  // 5 incompatible 11-stroke shortcuts (dropping 2 different strokes / merging radicals differently)
  const shortcut11A = [
    [[180, 140], [180, 455], [465, 455]], // merges left+bottom of 臣
    [[180, 145], [460, 145], [460, 245]], // merges top+upper-right
    [[180, 245], [440, 245], [440, 345], [180, 345]], // closed middle box
    [[320, 145], [320, 455]], // single center spine
    ...shen13.slice(7), // 又 (2) + 月 (4) -> 4 + 6 = 10, add middle tick -> 11
    [[250, 295], [390, 295]],
  ];
  const shortcut11B = [
    [[180, 145], [460, 145], [180, 245], [440, 245], [440, 345]], // zig-zag top half of 臣
    [[180, 140], [180, 460]],
    [[180, 345], [440, 345]],
    [[320, 345], [320, 455]],
    [[180, 455], [465, 455]],
    ...shen13.slice(7),
  ];
  const shortcut11C = [
    ...shen13.slice(0, 7),
    [[555, 175], [810, 175], [545, 445], [835, 450]], // merges 又 into 1 stroke
    [[315, 550], [690, 550], [690, 860], [315, 860], [315, 550]], // merges 月 frame into 1 box
    [[320, 650], [680, 650]],
    [[320, 745], [680, 745]],
  ];
  const shortcut11D = [
    [[180, 145], [460, 145]],
    [[180, 140], [180, 460]],
    [[240, 245], [440, 245], [440, 455], [180, 455]], // right-bottom L of 臣
    [[310, 145], [310, 345]],
    [[180, 345], [440, 345]],
    [[555, 175], [810, 175], [670, 340], [545, 445]],
    [[585, 225], [835, 450]],
    [[315, 550], [315, 860]],
    [[315, 550], [690, 550], [690, 860]],
    [[320, 650], [680, 650], [320, 745]], // merges 月 inner bars into Z
    [[320, 745], [680, 745]],
  ];
  // 5th 11-stroke drawing: sloppy high-scribble variant near shortcut11B
  const shortcut11E = [
    [[180, 145], [460, 145], [190, 240], [450, 245], [220, 345], [445, 350]],
    [[185, 140], [180, 460]],
    [[180, 350], [440, 345]],
    [[325, 345], [320, 455]],
    [[180, 455], [465, 455]],
    ...perturb(shen13.slice(7), 20, 1.3),
  ];

  // 1. Online replay: incompatible 11-stroke shortcuts split into distinct sub-groups and 13-stroke stays dominant
  const onlineSeq = [
    shortcut11A,
    canon13A,
    canon13B,
    shortcut11B,
    shortcut11C,
    shortcut11D,
    shortcut11E,
  ];
  let state = { glyphId: 'U+814E', char: '腎', drawingCount: 0, strokeCount: 0, groups: {}, meanStrokes: [], consensusOrder: [], dominantShare: 100, orderVariants: {}, orderTimeline: [] };
  for (let i = 0; i < onlineSeq.length; i++) {
    const res = applyDrawingToGlyph(state, onlineSeq[i], { region: 'jp', nowIso: `2026-12-24T0${i}:00:00Z` });
    assert.equal(res.accepted, true);
    state = res.state;
  }
  const elevenGroups = Object.keys(state.groups).filter((k) => parseInt(k, 10) === 11);
  assert.ok(elevenGroups.length >= 3, `Expected incompatible 11-stroke shortcuts to split into >=3 sub-groups, got ${elevenGroups.join(', ')}`);
  assert.equal(state.strokeCount, 13, 'Clean 2-hand 13-stroke canonical cluster must stay dominant');
  assert.equal(state.dominantGroupKey, '13');

  // 2. Batch recomputeGlyphFromDrawings: tight clean 13-stroke cluster beats 5 unrelated 11-stroke shortcuts
  const rawDrawings = onlineSeq.map((strokes, i) => ({
    strokes,
    region: i % 2 ? 'jp' : 'other',
    createdAt: `2026-12-24T0${i}:00:00Z`,
  }));
  const recomputed = recomputeGlyphFromDrawings({ id: 'U+814E', char: '腎' }, rawDrawings);
  assert.equal(recomputed.strokeCount, 13, 'Recompute must pick tight clean 13-stroke cluster over 5 incompatible 11-stroke shortcuts');
  assert.equal(recomputed.dominantGroupKey, '13');
  assert.equal(recomputed.recomputeStats.inlierCount, 2);
  assert.ok(shapeSimilarity(recomputed.meanStrokes, shen13) > 0.9, 'Recomputed 腎 mean must stay crisp and textbook');

  // 3. Real majority tight consensus (10 agreeing 11-stroke hands) still beats 2-hand 13-stroke cluster
  const tenTight11 = Array.from({ length: 10 }, (_, i) => ({
    strokes: perturb(shortcut11A, 10, i * 0.7),
    region: 'jp',
    createdAt: `2026-12-25T0${i}:00:00Z`,
  }));
  const majority11 = recomputeGlyphFromDrawings({ id: 'U+814E', char: '腎' }, [
    { strokes: canon13A, region: 'jp', createdAt: '2026-12-24T00:00:00Z' },
    { strokes: canon13B, region: 'jp', createdAt: '2026-12-24T01:00:00Z' },
    ...tenTight11,
  ]);
  assert.equal(majority11.strokeCount, 11, 'A real 10-hand tight 11-stroke consensus must beat a 2-hand 13-stroke cluster');
  assert.equal(majority11.recomputeStats.inlierCount, 10);
});

const makeArcLoop = (cx, cy, rx, ry, startDeg, sweepDeg, steps = 28) =>
  Array.from({ length: steps + 1 }, (_, i) => {
    const rad = ((startDeg + (sweepDeg * i) / steps) * Math.PI) / 180;
    return [cx + rx * Math.cos(rad), cy + ry * Math.sin(rad)];
  });

test('majority stroke-direction voting & closed-loop start-point alignment beat a backwards medoid (뻥 regression)', () => {
  // 7-stroke Hangul-like glyph: 6 open strokes (top->bottom / left->right) + 1 closed ㅇ (CCW from top)
  const forwardBase = [
    [[170, 150], [170, 480]],
    [[310, 160], [310, 470], [200, 470], [320, 330]],
    [[440, 150], [440, 480]],
    [[580, 160], [580, 470], [470, 470], [590, 330]],
    [[650, 315], [785, 315]],
    [[800, 145], [800, 520]],
    makeArcLoop(580, 745, 180, 105, -90, -340, 32), // starts at TOP (580,640), winds CCW in screen coords
  ];
  // Drawing 0 sits right at the spatial center (best geometric medoid!) but draws 5 open strokes BACKWARDS
  // and draws ㅇ CLOCKWISE starting from the BOTTOM!
  const backwardsCenter = [
    [...forwardBase[0]].reverse(),
    [...forwardBase[1]].reverse(),
    [...forwardBase[2]].reverse(),
    [...forwardBase[3]].reverse(),
    [...forwardBase[4]].reverse(),
    forwardBase[5],
    makeArcLoop(580, 745, 180, 105, 90, 340, 32), // starts at BOTTOM (580,850), winds CW in screen coords
  ];
  const rawDrawings = [
    { strokes: backwardsCenter, region: 'kr', createdAt: '2026-12-24T09:00:00Z' },
    { strokes: jitter(forwardBase, -12, -8), region: 'kr', createdAt: '2026-12-24T10:00:00Z' },
    { strokes: jitter(forwardBase, 14, 6), region: 'kr', createdAt: '2026-12-24T11:00:00Z' },
    { strokes: jitter(forwardBase, -4, 10), region: 'kr', createdAt: '2026-12-24T12:00:00Z' },
  ];

  const out = recomputeGlyphFromDrawings({ id: 'U+BEE5', char: '뻥' }, rawDrawings);
  assert.equal(out.algoVersion, ALGO_VERSION);
  assert.equal(out.strokeCount, 7);
  assert.equal(out.recomputeStats.inlierCount, 4);

  // All vertical strokes (0, 2, 5) must start near TOP (y < 250) and end near BOTTOM (y > 400)
  for (const si of [0, 2, 5]) {
    const s = out.meanStrokes[si];
    assert.ok(s[0][1] < 250 && s[s.length - 1][1] > 400, `Stroke ${si} must follow crowd top->bottom direction`);
  }
  // Horizontal bar (4) must start LEFT and end RIGHT
  const bar = out.meanStrokes[4];
  assert.ok(bar[0][0] < bar[bar.length - 1][0] - 80, 'Stroke 4 must follow crowd left->right direction');

  // Closed ㅇ (6) must start near TOP (y < 690), close seamlessly, and wind CCW (positive signed area in y-down coords)
  const loop = out.meanStrokes[6];
  assert.ok(loop[0][1] < 690, `Closed ㅇ must start near crowd top, got y=${loop[0][1]}`);
  const seamGap = Math.hypot(loop[0][0] - loop[loop.length - 1][0], loop[0][1] - loop[loop.length - 1][1]);
  assert.ok(seamGap < 0.5, `Closed ㅇ must close cleanly with no split-seam notch, got gap=${seamGap}`);
  let signedArea = 0;
  for (let i = 0; i < loop.length - 1; i++) {
    signedArea += (loop[i + 1][0] - loop[i][0]) * (loop[i + 1][1] + loop[i][1]);
  }
  assert.ok(signedArea > 0, `Closed ㅇ must follow crowd CCW winding, got signedArea=${signedArea}`);
});

test('closed-loop seam continuity and bimodal ㅂ allograph separation (뱃 regression)', () => {
  // Form A (3 clean hands): U-cup + horizontal crossbar + ㅐ + ㅅ
  const formA = [
    [[235, 180], [235, 420], [380, 425], [405, 195]],
    [[235, 325], [405, 315]],
    [[585, 150], [575, 490]],
    [[585, 340], [720, 300]],
    [[735, 145], [725, 500]],
    [[550, 595], [340, 845]],
    [[510, 665], [765, 845]],
  ];
  // Form B (2 hands, same k=7): left vertical + right-bottom-mid J-bar + ㅐ + ㅅ
  const formB = [
    [[230, 195], [220, 465]],
    [[430, 195], [420, 445], [250, 455], [425, 330]],
    ...formA.slice(2),
  ];

  const out = recomputeGlyphFromDrawings({ id: 'U+BC43', char: '뱃' }, [
    { strokes: jitter(formA, -6, 4), region: 'kr', createdAt: '2026-12-24T01:00:00Z' },
    { strokes: jitter(formB, 4, -4), region: 'kr', createdAt: '2026-12-24T02:00:00Z' },
    { strokes: jitter(formA, 5, -3), region: 'kr', createdAt: '2026-12-24T03:00:00Z' },
    { strokes: jitter(formB, -5, 6), region: 'kr', createdAt: '2026-12-24T04:00:00Z' },
    { strokes: jitter(formA, 0, 5), region: 'kr', createdAt: '2026-12-24T05:00:00Z' },
  ]);

  assert.equal(out.strokeCount, 7);
  assert.equal(out.recomputeStats.inlierCount, 3, 'Incompatible Form B must be cleanly separated from Form A');
  assert.deepEqual(out.consensusOrder, [0, 1, 2, 3, 4, 5, 6]);
  // Crossbar (stroke 1) must stay genuinely horizontal (dx > 120, |dy| < 40), not warped by Form B vertical
  const crossbar = out.meanStrokes[1];
  const dx = crossbar[crossbar.length - 1][0] - crossbar[0][0];
  const dy = Math.abs(crossbar[crossbar.length - 1][1] - crossbar[0][1]);
  assert.ok(dx > 120 && dy < 40, `Expected crisp horizontal crossbar, got dx=${dx}, dy=${dy}`);

  // Standalone closed loop with mismatched raw seam openings closes smoothly without jogs
  const loops = [
    { strokes: [makeArcLoop(500, 500, 220, 200, -85, -315, 28)], region: 'kr', createdAt: '2026-12-24T01:00:00Z' },
    { strokes: [makeArcLoop(500, 500, 215, 205, -95, -325, 28)], region: 'kr', createdAt: '2026-12-24T02:00:00Z' },
    { strokes: [makeArcLoop(500, 500, 225, 195, -90, -320, 28)], region: 'kr', createdAt: '2026-12-24T03:00:00Z' },
  ];
  const closedOut = recomputeGlyphFromDrawings({ id: 'U+3147', char: 'ㅇ' }, loops);
  const ring = closedOut.meanStrokes[0];
  assert.deepEqual(ring[0], ring[ring.length - 1], 'Averaged closed loop must join start and end identically');
  for (let i = 1; i < ring.length; i++) {
    const seg = Math.hypot(ring[i][0] - ring[i - 1][0], ring[i][1] - ring[i - 1][1]);
    assert.ok(seg < 180, `Closed loop segment ${i} must not jump across a seam gap (got ${seg})`);
  }
});

test('clean multi-stroke cluster beats small-count high-scribble cursive cluster both online and in recompute (헬 regression)', () => {
  const cleanHel9 = [
    [[330, 140], [335, 225]],
    [[165, 250], [435, 235]],
    makeArcLoop(325, 415, 95, 85, -95, -335, 24),
    [[495, 340], [600, 335]],
    [[600, 185], [605, 490]],
    [[740, 150], [745, 545]],
    [[300, 630], [735, 615], [720, 710]],
    [[320, 755], [750, 710]],
    [[330, 745], [360, 855], [820, 830]],
  ];
  const scribbleHel5 = [
    [[380, 140], [200, 240], [450, 240], [260, 440], [430, 420], [340, 320]],
    [[470, 360], [640, 340]],
    [[620, 170], [625, 510]],
    [[770, 150], [775, 535]],
    [[330, 620], [750, 610], [340, 735], [760, 725], [350, 855], [810, 840]],
  ];

  // 1. Online applyDrawingToGlyph: 3 high-scribble 5-stroke drawings + 2 clean 9-stroke drawings -> clean 9 wins!
  let state = { glyphId: 'U+D5EC', char: '헬', drawingCount: 0, strokeCount: 0, groups: {}, meanStrokes: [], consensusOrder: [], dominantShare: 100, orderVariants: {}, orderTimeline: [] };
  for (let i = 0; i < 3; i++) {
    const r = applyDrawingToGlyph(state, jitter(scribbleHel5, i * 6 - 6, i * 4 - 4), { region: 'kr', nowIso: `2026-12-24T0${i}:00:00Z` });
    assert.equal(r.accepted, true);
    state = r.state;
  }
  for (let i = 0; i < 2; i++) {
    const r = applyDrawingToGlyph(state, jitter(cleanHel9, i * 8 - 4, i * 5 - 2), { region: 'kr', nowIso: `2026-12-24T1${i}:00:00Z` });
    assert.equal(r.accepted, true);
    state = r.state;
  }
  assert.equal(dominantGroupKey(state.groups), '9', 'dominantGroupKey must prefer clean 9-stroke over 3-hand high-scribble 5-stroke');
  assert.equal(state.strokeCount, 9);

  // 2. Batch recomputeGlyphFromDrawings: same 3 high-scribble 5-stroke + 2 clean 9-stroke -> clean 9 wins!
  const raw = [
    ...Array.from({ length: 3 }, (_, i) => ({ strokes: jitter(scribbleHel5, i * 6 - 6, i * 4 - 4), region: 'kr', createdAt: `2026-12-24T0${i}:00:00Z` })),
    ...Array.from({ length: 2 }, (_, i) => ({ strokes: jitter(cleanHel9, i * 8 - 4, i * 5 - 2), region: 'kr', createdAt: `2026-12-24T1${i}:00:00Z` })),
  ];
  const rec = recomputeGlyphFromDrawings({ id: 'U+D5EC', char: '헬' }, raw);
  assert.equal(rec.strokeCount, 9);
  assert.equal(rec.recomputeStats.inlierCount, 2);
});

const REAL_GLYPH_DRAWINGS = JSON.parse(
  fs.readFileSync(new URL('./fixtures/realGlyphDrawings.json', import.meta.url), 'utf8')
);

test('헦 (U+D5E6) real D1 regression: short stylistic tick orientation does not veto clean k=8 cluster behind messy k=7', () => {
  const drawings = REAL_GLYPH_DRAWINGS['U+D5E6'];
  assert.equal(drawings.length, 6);
  const out = recomputeGlyphFromDrawings({ id: 'U+D5E6', char: '헦' }, drawings);
  assert.equal(out.algoVersion, ALGO_VERSION);
  assert.ok(ALGO_VERSION >= 6);
  assert.equal(out.strokeCount, 8, 'Clean 3-hand k=8 cluster must beat messy merged k=7');
  assert.equal(out.dominantGroupKey, '8');
  assert.equal(out.recomputeStats.inlierCount, 3, 'All 3 clean k=8 hands must be averaged together (3/6 inliers)');
  assert.equal(out.recomputeStats.bucketSize, 3);
  assert.ok(out.recomputeStats.meanCoherence >= 0.8, `Expected high coherence, got ${out.recomputeStats.meanCoherence}`);

  // Confirm minStrokeTangentCos exempts short stylistic ticks while still catching long structural cross-orientation
  const shortVert = resample([[500, 120], [500, 260]]);
  const shortHoriz = resample([[430, 190], [570, 190]]);
  const longVert = resample([[220, 180], [220, 480]]);
  const medHoriz = resample([[220, 330], [400, 330]]);
  assert.equal(minStrokeTangentCos([shortVert], [shortHoriz]), 1, 'Short stylistic tick pair must be exempt from tangent veto');
  assert.ok(minStrokeTangentCos([longVert], [medHoriz]) < 0.1, 'Structural vertical vs horizontal must still fail tangent veto');
});

test('䑞 (U+445E) real D1 regression: high-stroke complex glyph averages all 3 agreeing hands instead of collapsing to 1/3', () => {
  const drawings = REAL_GLYPH_DRAWINGS['U+445E'];
  assert.equal(drawings.length, 3);
  const out = recomputeGlyphFromDrawings({ id: 'U+445E', char: '䑞' }, drawings);
  assert.equal(out.strokeCount, 16);
  assert.equal(out.recomputeStats.inlierCount, 3, 'All 3 agreeing 16-stroke hands must be kept (3/3 inliers)');
  assert.equal(out.recomputeStats.bucketSize, 3);
  assert.ok(out.recomputeStats.meanCoherence >= 0.85, `Expected high coherence, got ${out.recomputeStats.meanCoherence}`);
});

test('쒈 (U+C488) real D1 regression: all 3 agreeing k=9 hands average cleanly into 3/6 inliers', () => {
  const drawings = REAL_GLYPH_DRAWINGS['U+C488'];
  assert.equal(drawings.length, 6);
  const out = recomputeGlyphFromDrawings({ id: 'U+C488', char: '쒈' }, drawings);
  assert.equal(out.strokeCount, 9);
  assert.equal(out.recomputeStats.inlierCount, 3, 'All 3 agreeing k=9 hands must be averaged (3/6 inliers)');
  assert.equal(out.recomputeStats.bucketSize, 3);
  assert.ok(out.recomputeStats.meanCoherence >= 0.82, `Expected high coherence, got ${out.recomputeStats.meanCoherence}`);
});

test('small-bucket (m=2..3) relaxed inlier recovery rescues clean high-agreement peers while still rejecting outliers', () => {
  // Construct 2 clean agreeing 12-stroke drawings whose mean distance is ~100px (just above FAR_DIST=95)
  // yet shapeSimilarity >= 0.72 and minCos >= 0.45, plus verify a random outlier with m=2 stays rejected (1/2)
  const base12 = Array.from({ length: 12 }, (_, i) => {
    const row = Math.floor(i / 2);
    const col = i % 2;
    const y = 180 + row * 125;
    return col === 0 ? [[180, y], [460, y]] : [[540, y], [820, y]];
  });
  const shifted12 = base12.map((s, i) => s.map(([x, y]) => [x + (i % 2 === 0 ? -40 : 40), y + (i < 6 ? -35 : 35)]));
  const outClean = recomputeGlyphFromDrawings({ id: 'U+9999', char: '香' }, [
    { strokes: base12, region: 'tw', createdAt: '2026-12-25T00:00:00Z' },
    { strokes: shifted12, region: 'tw', createdAt: '2026-12-25T00:01:00Z' },
  ]);
  assert.equal(outClean.recomputeStats.inlierCount, 2, 'Clean agreeing m=2 pair must recover both inliers');

  const wildOutlier12 = Array.from({ length: 12 }, (_, i) => [
    [160 + i * 55, 840],
    [160 + i * 55, 160],
  ]);
  const outReject = recomputeGlyphFromDrawings({ id: 'U+9999', char: '香' }, [
    { strokes: base12, region: 'tw', createdAt: '2026-12-25T00:00:00Z' },
    { strokes: wildOutlier12, region: 'other', createdAt: '2026-12-25T00:01:00Z' },
  ]);
  assert.equal(outReject.recomputeStats.inlierCount, 1, 'Genuine outlier in m=2 bucket must stay rejected');
});

test('又 (U+53C8) real D1 regression: aspect-varied sparse 2-stroke hands average symmetrically in Global without closed-loop distortion', () => {
  const drawings = REAL_GLYPH_DRAWINGS['U+53C8'];
  assert.equal(drawings.length, 32);
  const all = recomputeGlyphFromDrawings({ id: 'U+53C8', char: '又' }, drawings);
  assert.equal(ALGO_VERSION, 7);
  assert.equal(all.algoVersion, ALGO_VERSION);
  assert.equal(all.strokeCount, 2);
  assert.deepEqual(all.consensusOrder, [0, 1]);
  assert.equal(all.dominantShare, 100);
  assert.ok(all.recomputeStats.inlierCount >= 29, `Expected >=29 clean inliers on All, got ${all.recomputeStats.inlierCount}`);
  assert.ok(all.recomputeStats.meanCoherence >= 0.8, `Expected high coherence on All, got ${all.recomputeStats.meanCoherence}`);
  // Stroke 1 (㇇) starts upper-left, peaks upper-right, sweeps lower-left; Stroke 2 (㇏) starts clearly below top bar and sweeps lower-right
  const [s0, s1] = all.meanStrokes;
  assert.ok(s0[0][0] < 320 && s0[0][1] < 260, `Expected ㇇ start upper-left, got ${s0[0]}`);
  assert.ok(s0[s0.length - 1][0] < 220 && s0[s0.length - 1][1] > 700, `Expected ㇇ end lower-left, got ${s0[s0.length - 1]}`);
  assert.ok(s1[0][1] - s0[0][1] >= 100, `Expected ㇏ start well below top bar on All, got gap=${s1[0][1] - s0[0][1]}`);
  assert.ok(s1[s1.length - 1][0] > 780 && s1[s1.length - 1][1] > 740, `Expected ㇏ end lower-right, got ${s1[s1.length - 1]}`);

  // Regional Showdown: Global (other) has 2 valid 2-stroke hands (wide + tall) and 1 single-stroke loop.
  // V7 must recover both valid 2-stroke hands (2/3) with symmetric 50/50 weighting instead of collapsing to the tall closed-loop hand alone (1/3).
  const showdown = computeRegionalShowdown(all, drawings);
  const globalReg = showdown.regions.find((r) => r.region === 'other');
  assert.ok(globalReg, 'Expected Global (other) regional showdown entry');
  assert.equal(globalReg.drawingCount, 3);
  assert.equal(globalReg.strokeCount, 2);
  assert.equal(globalReg.inlierCount, 2, 'Global (other) must recover both clean 2-stroke hands (2/3)');
  assert.equal(globalReg.outliersRemoved, 1, '1-stroke loop drawing must remain excluded');
  assert.deepEqual(globalReg.consensusOrder, [0, 1]);
  const [gs0, gs1] = globalReg.meanStrokes;
  assert.ok(
    gs1[0][1] - gs0[0][1] >= 45,
    `Expected Global (other) stroke 2 to start cleanly below stroke 1 top bar (no closed-loop collision), got s0[0]=${gs0[0]}, s1[0]=${gs1[0]}`
  );
  // Every other region stays clean 2-stroke with consensus order [0, 1]
  for (const r of showdown.regions) {
    assert.equal(r.strokeCount, 2, `Region ${r.region} must stay 2 strokes`);
    assert.deepEqual(r.consensusOrder, [0, 1], `Region ${r.region} must keep consensus order 0-1`);
  }
});

test('high-tangent sparse aspect-ratio recovery averages symmetric 2-hand pairs while blocking vacuous dots and mismatched strokes', () => {
  // Two clean 2-stroke sparse glyphs with identical tangent geometry but 1.5:1 vs 1.0:1 aspect ratio
  const wide = [
    [[140, 260], [660, 250], [160, 740]],
    [[160, 340], [860, 720]],
  ];
  const tall = [
    [[210, 140], [740, 150], [150, 790]],
    [[260, 220], [850, 860]],
  ];
  const outPair = recomputeGlyphFromDrawings({ id: 'U+53C8', char: '又' }, [
    { strokes: wide, region: 'other', createdAt: '2026-12-25T00:00:00Z' },
    { strokes: tall, region: 'other', createdAt: '2026-12-25T00:01:00Z' },
  ]);
  assert.equal(outPair.recomputeStats.inlierCount, 2, 'Aspect-varied clean sparse pair must recover both inliers');
  // Symmetric 50/50 weight: start Y should sit midway between wide (260) and tall (140), ~200 (not 75/25 skewed)
  const startY = outPair.meanStrokes[0][0][1];
  assert.ok(startY >= 180 && startY <= 225, `Expected symmetric 50/50 start Y near 200, got ${startY}`);

  // Vacuous tiny-dot-only strokes (measuredCount === 0) must NOT trigger high-tangent structural recovery
  const dotsA = [
    [[200, 200], [270, 200]],
    [[700, 200], [770, 200]],
    [[200, 750], [270, 750]],
    [[700, 750], [770, 750]],
  ];
  const dotsB = [
    [[220, 260], [220, 330]],
    [[740, 260], [740, 330]],
    [[220, 680], [220, 750]],
    [[740, 680], [740, 750]],
  ];
  const dotStats = strokeTangentStats(fitBox(dotsA).map((s) => resample(s)), fitBox(dotsB).map((s) => resample(s)));
  assert.equal(dotStats.measuredCount, 0, 'All-short dot strokes must report measuredCount=0');

  // Incompatible orthogonal 2-stroke drawing must still be rejected
  const cross = [
    [[500, 140], [500, 860]],
    [[140, 500], [860, 500]],
  ];
  const outBad = recomputeGlyphFromDrawings({ id: 'U+53C8', char: '又' }, [
    { strokes: wide, region: 'other', createdAt: '2026-12-25T00:00:00Z' },
    { strokes: cross, region: 'other', createdAt: '2026-12-25T00:01:00Z' },
  ]);
  assert.equal(outBad.recomputeStats.inlierCount, 1, 'Orthogonal wrong-character drawing must stay rejected');
});

test('DrawStudioModal & i18n copy fixes: zero 筆/畫 collision, explicit Order labels, static single card, and flat timeline hidden', () => {
  assert.equal(STRINGS['zh-TW'].strokeProgress, '第 {cur} / {total} 畫');
  assert.equal(STRINGS['zh-CN'].strokeProgress, '第 {cur} / {total} 画');

  const modalSrc = fs.readFileSync(new URL('../src/components/DrawStudioModal.jsx', import.meta.url), 'utf8');
  assert.ok(modalSrc.includes('份 · ${strokeCount} 畫'), 'zh-TW formatVariantScope must use 份 and 畫');
  assert.ok(modalSrc.includes('份 · ${strokeCount} 画'), 'zh-CN formatVariantScope must use 份 and 画');
  assert.ok(!modalSrc.includes('筆 · ${strokeCount} 畫'), 'zh-TW formatVariantScope must not collide 筆 with 畫');
  assert.ok(!modalSrc.includes('笔 · ${strokeCount} 画'), 'zh-CN formatVariantScope must not collide 笔 with 画');
  assert.ok(modalSrc.includes("en: 'Order'") && modalSrc.includes("'zh-TW': '筆順'") && modalSrc.includes("ko: '획순'"), 'Order row prefixes must exist across languages');
  assert.ok(modalSrc.includes('variant-row-static'), 'Single-variant row must render as a static card');
  assert.ok(modalSrc.includes('showTimelineChart') && modalSrc.includes('sortedVariants.length >= 2'), 'Timeline chart must hide unanimous flat 100% timelines');
  assert.ok(modalSrc.includes('syncFallbackReadings'), 'DrawStudioModal must show sync glyphMeta.reading fallback while lazy chunk loads');
});
