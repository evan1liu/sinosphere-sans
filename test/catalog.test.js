import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import {
  CATALOG,
  CATALOG_BY_CHAR,
  CATALOG_BY_ID,
  EXTENDED_CJK_BLOCKS,
  TOTAL_CATALOG_COUNT,
  lookupGlyphByChar,
  lookupGlyphById,
  sortFlagsByPopulation,
  getCatalogByGroup,
  getGroupCounts,
  rankCatalogForView,
} from '../shared/catalog.js';
import { getRegionalReadings } from '../shared/regionalReadings.js';
import { LANGUAGES, STRINGS } from '../shared/i18n.js';
import { pickCrossRegionRound, sampleExtendedCjkGlyph } from '../src/utils/shareSession.js';
import { canRenderGlyph } from '../src/utils/tofuGuard.js';

function makeSeededRng(initial = 20261224) {
  let seed = initial >>> 0;
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
}

test('32.5k pure Sinosphere catalog has >=32,000 glyphs, zero duplicates, zero ASCII Latin/digits, and valid tiers', () => {
  assert.ok(CATALOG.length >= 32000, `Expected CATALOG.length >= 32,000, got ${CATALOG.length}`);
  assert.equal(new Set(CATALOG.map((g) => g.char)).size, CATALOG.length, 'Duplicate char found');
  assert.equal(new Set(CATALOG.map((g) => g.id)).size, CATALOG.length, 'Duplicate id found');

  let t1 = 0;
  let t2 = 0;
  for (const g of CATALOG) {
    assert.ok(!/[A-Za-z0-9]/.test(g.char), `ASCII Latin/digit disallowed: ${g.char} (${g.id})`);
    assert.ok(g.flags.length > 0 && g.flags === sortFlagsByPopulation(g.flags), `Bad flags on ${g.char}`);
    assert.ok(g.groups.length > 0, `Missing groups on ${g.char}`);
    assert.ok(g.tier === 1 || g.tier === 2, `Invalid tier on ${g.char}`);
    if (g.tier === 1) t1++;
    else t2++;
  }
  assert.ok(t1 >= 11500 && t2 >= 18000, `Unexpected tier split: t1=${t1}, t2=${t2}`);

  const counts = getGroupCounts();
  assert.equal(counts.all, CATALOG.length);
  assert.ok(counts.cn >= 8000 && counts.jp >= 6500 && counts.kr >= 16000 && counts.tw >= 13000 && counts.hk >= 16000);
});

test('all 11,172 Hangul syllables present with exact 2,350 KS X 1001 tier=1 and 8,822 tier=2', () => {
  let total = 0;
  let t1 = 0;
  let t2 = 0;
  for (let cp = 0xac00; cp <= 0xd7a3; cp++) {
    const ch = String.fromCharCode(cp);
    const g = CATALOG_BY_CHAR[ch];
    assert.ok(g, `Missing Hangul ${ch}`);
    assert.equal(g.scriptType, 'hangul_syllable');
    assert.equal(g.flags, '🇰🇷');
    assert.match(g.reading, /^[a-z]+$/);
    total++;
    if (g.tier === 1) t1++;
    else t2++;
  }
  assert.equal(total, 11172);
  assert.equal(t1, 2350, `Expected exactly 2,350 KS X 1001 syllables, got ${t1}`);
  assert.equal(t2, 8822, `Expected exactly 8,822 extended Hangul syllables, got ${t2}`);
  assert.equal(CATALOG_BY_CHAR['한'].tier, 1);
  assert.equal(CATALOG_BY_CHAR['한'].reading, 'han');
  assert.equal(CATALOG_BY_CHAR['뛟'].tier, 2);
});

test('full Hiragana, Katakana, Hangul Jamo, Bopomofo, CJK punctuation, and HK Cantonese are present in tier 1', () => {
  assert.ok(CATALOG.filter((g) => g.scriptType === 'hiragana').length >= 83);
  assert.ok(CATALOG.filter((g) => g.scriptType === 'katakana').length >= 86);
  assert.equal(CATALOG.filter((g) => g.scriptType === 'hangul_jamo').length, 51);
  assert.equal(CATALOG.filter((g) => g.scriptType === 'bopomofo').length, 41);
  assert.ok(CATALOG.filter((g) => g.scriptType === 'punctuation').length >= 30);

  for (const ch of ['ぁ', 'っ', 'が', 'ぱ', 'ァ', 'ッ', 'ガ', 'パ', 'ヴ', 'ー']) {
    assert.ok(CATALOG_BY_CHAR[ch] && CATALOG_BY_CHAR[ch].tier === 1, `Missing/non-tier1 Kana ${ch}`);
  }
  for (const ch of ['ㄅ', 'ㄩ', 'ㄦ', 'ˊ', 'ˇ', 'ˋ', '˙']) {
    assert.equal(CATALOG_BY_CHAR[ch]?.scriptType, 'bopomofo');
    assert.equal(CATALOG_BY_CHAR[ch]?.flags, '🇹🇼');
  }
  for (const ch of ['ㄱ', 'ㄲ', 'ㄳ', 'ㅐ', 'ㅢ']) {
    assert.equal(CATALOG_BY_CHAR[ch]?.scriptType, 'hangul_jamo');
  }
  for (const ch of ['。', '、', '「', '」', '『', '』', '！', '？', '…', '—', '（', '）', '《', '》', '〈', '〉', '【', '】', '・', '～', '：', '；', '，']) {
    assert.equal(CATALOG_BY_CHAR[ch]?.tier, 1, `Missing CJK punct ${ch}`);
  }
  for (const ch of ['嘅', '咗', '喺', '嘢', '冇', '佢', '啲', '靚', '嚟', '㗎', '啩', '啱', '哋', '瞓', '攰']) {
    assert.equal(CATALOG_BY_CHAR[ch]?.flags, '🇭🇰');
    assert.equal(CATALOG_BY_CHAR[ch]?.tier, 1);
  }
});

test('KR tab ordering and rankCatalogForView keep Tier-1 country-unique glyphs ahead of Tier-2 rare glyphs', () => {
  const kr = getCatalogByGroup('kr');
  assert.ok(kr.slice(0, 2350).every((g) => g.scriptType === 'hangul_syllable' && g.tier === 1));
  assert.ok(kr.slice(2350, 2401).every((g) => g.scriptType === 'hangul_jamo' && g.tier === 1));
  assert.ok(kr.slice(2401, 2450).every((g) => g.scriptType === 'hangul_syllable' && g.tier === 2));

  const atlas = { [CATALOG_BY_CHAR['뛟'].id]: { n: 15 }, [CATALOG_BY_CHAR['한'].id]: 5 };
  const ranked = rankCatalogForView(kr, 'kr', atlas);
  assert.equal(ranked[0].char, '한');
  assert.ok(ranked.slice(0, 180).every((g) => g.tier === 1 && g.flags === '🇰🇷'));
});

test('pickCrossRegionRound is <20ms, follows real-world frequency + smooth diminishing returns, and transitions to Tier 2', () => {
  const rng = makeSeededRng(424242);
  for (const origin of ['cn', 'jp', 'kr', 'tw', 'hk', 'other']) pickCrossRegionRound(origin, { rng });

  for (const origin of ['cn', 'jp', 'kr', 'tw', 'hk', 'other']) {
    const t0 = performance.now();
    const round = pickCrossRegionRound(origin, { rng });
    const dt = performance.now() - t0;
    assert.equal(round.length, 10);
    assert.equal(new Set(round.map((g) => g.id)).size, 10);
    assert.ok(dt < 20, `pickCrossRegionRound(${origin}) took ${dt.toFixed(2)}ms (>=20ms)`);
  }

  // Fresh CN atlas: everyday frequency strongly leads, Tier-1 dominates, lower tail gets steady coverage
  const cnPool = CATALOG.filter((g) => g.groups.includes('cn'));
  const cnRank = new Map(cnPool.map((g, i) => [g.id, i]));
  let top200 = 0;
  let bottom200 = 0;
  let tail1500 = 0;
  let t1Hits = 0;
  let t2Hits = 0;
  for (let i = 0; i < 200; i++) {
    const ownPicks = pickCrossRegionRound('cn', { rng }).filter((g) => !g.isCrossRegion);
    assert.equal(ownPicks.length, 6);
    for (const g of ownPicks) {
      const r = cnRank.get(g.id) ?? 99999;
      if (r < 200) top200++;
      if (r >= cnPool.length - 200) bottom200++;
      if (r >= 1500) tail1500++;
      if (g.tier === 1) t1Hits++;
      else t2Hits++;
    }
  }
  assert.ok(top200 > bottom200 * 5, `Expected strong frequency fidelity: top200=${top200}, bottom200=${bottom200}`);
  assert.ok(t1Hits / (t1Hits + t2Hits) >= 0.9, `Expected >=90% Tier-1 on fresh CN atlas, got ${t1Hits}/${t1Hits + t2Hits}`);
  assert.ok(tail1500 >= 200, `Expected steady tail coverage, got ${tail1500}`);

  // Fresh KR atlas: KS X 1001 Tier-1 Hangul leads; once Tier-1 saturates (n=60), Tier-2 smoothly rises
  let krFreshT1 = 0;
  let krFreshTotal = 0;
  for (let i = 0; i < 80; i++) {
    const ownPicks = pickCrossRegionRound('kr', { rng }).filter((g) => !g.isCrossRegion);
    assert.equal(ownPicks.length, 6);
    for (const g of ownPicks) {
      assert.ok(g.scriptType === 'hangul_syllable' || g.scriptType === 'hangul_jamo');
      krFreshTotal++;
      if (g.tier === 1) krFreshT1++;
    }
  }
  assert.ok(krFreshT1 / krFreshTotal >= 0.72, `Expected KS X 1001 Tier-1 to lead on fresh KR atlas: ${krFreshT1}/${krFreshTotal}`);

  // Supports both numeric counts and { n } objects; saturated Tier-1 yields cleanly to undrawn Tier-2
  const krSatAtlas = {};
  let idx = 0;
  for (const g of CATALOG) {
    if (g.scriptType === 'hangul_syllable' && g.tier === 1) {
      krSatAtlas[g.id] = idx++ % 2 === 0 ? { n: 60 } : 60;
    }
  }
  let krSatT2 = 0;
  let krSatSyll = 0;
  for (let i = 0; i < 60; i++) {
    const ownPicks = pickCrossRegionRound('kr', { atlas: krSatAtlas, rng }).filter((g) => !g.isCrossRegion);
    for (const g of ownPicks) {
      if (g.scriptType === 'hangul_syllable') {
        krSatSyll++;
        if (g.tier === 2) krSatT2++;
      }
    }
  }
  assert.ok(krSatT2 / krSatSyll >= 0.75, `Expected Tier-2 Hangul to rise once Tier-1 hits n=60: ${krSatT2}/${krSatSyll}`);
});

test('pickCrossRegionRound shuffles 6 own + 4 neighbor across all 10 positions and covers all 4 neighbors', () => {
  const rng = makeSeededRng(20260604);
  const allOrigins = ['cn', 'jp', 'kr', 'tw', 'hk'];

  for (const origin of allOrigins) {
    const crossIndices = new Set();
    const ownIndices = new Set();
    const seenCrossGroups = new Set();
    for (let i = 0; i < 60; i++) {
      const round = pickCrossRegionRound(origin, { rng });
      assert.equal(round.length, 10);
      assert.equal(new Set(round.map((g) => g.id)).size, 10);

      const own = round.filter((g) => !g.isCrossRegion);
      const cross = round.filter((g) => g.isCrossRegion);
      assert.equal(own.length, 6, `Expected 6 own-region picks for ${origin}, got ${own.length}`);
      assert.equal(cross.length, 4, `Expected 4 neighboring-region picks for ${origin}, got ${cross.length}`);

      round.forEach((g, idx) => {
        if (g.isCrossRegion) {
          crossIndices.add(idx);
          assert.ok(allOrigins.includes(g.crossGroup), `Invalid crossGroup ${g.crossGroup}`);
          assert.notEqual(g.crossGroup, origin);
          assert.ok(!g.groups.includes(origin), `Cross-region glyph ${g.char} should not belong to ${origin}`);
          seenCrossGroups.add(g.crossGroup);
        } else {
          ownIndices.add(idx);
        }
      });
    }

    // Verify full 10-slot shuffle (cross-region never locked to trailing indices 6..9 or 7..9)
    assert.ok(
      [0, 1, 2, 3, 4, 5].every((idx) => crossIndices.has(idx)),
      `Expected cross-region items shuffled into early slots 0..5 for ${origin}, got ${[...crossIndices]}`
    );
    assert.ok(
      [6, 7, 8, 9].every((idx) => ownIndices.has(idx)),
      `Expected own-region items shuffled into late slots 6..9 for ${origin}, got ${[...ownIndices]}`
    );
    for (const other of allOrigins.filter((r) => r !== origin)) {
      assert.ok(seenCrossGroups.has(other), `Expected fresh ${origin} rounds to include neighbor ${other}`);
    }
  }

  // Global ('other') also produces 6 + 4 shuffled with valid crossGroup metadata
  const otherRound = pickCrossRegionRound('other', { rng });
  assert.equal(otherRound.length, 10);
  assert.equal(otherRound.filter((g) => !g.isCrossRegion).length, 6);
  assert.equal(otherRound.filter((g) => g.isCrossRegion).length, 4);
});

test('KR unified Hangul pool stops forcing Jamo when Jamo are saturated at n=250 while syllables are at n=2', () => {
  const rng = makeSeededRng(19190301);
  const atlas = {};
  for (const g of CATALOG) {
    if (g.scriptType === 'hangul_jamo') atlas[g.id] = 250;
    else if (g.scriptType === 'hangul_syllable') atlas[g.id] = 2;
  }

  let ownTotal = 0;
  let jamoHits = 0;
  for (let i = 0; i < 100; i++) {
    const round = pickCrossRegionRound('kr', { atlas, rng });
    const own = round.filter((g) => !g.isCrossRegion);
    assert.equal(own.length, 6);
    for (const g of own) {
      ownTotal++;
      if (g.scriptType === 'hangul_jamo') jamoHits++;
      else assert.equal(g.scriptType, 'hangul_syllable');
    }
  }
  assert.equal(ownTotal, 600);
  assert.equal(jamoHits, 0, `Expected 0 Jamo picks when Jamo are at n=250 and syllables at n=2, got ${jamoHits}/600`);
});

test('hard saturation cap enforces <=2 glyphs with n>=20 per 10-char round whenever n<20 candidates exist', () => {
  const rng = makeSeededRng(777777);

  // Saturate nearly every glyph in the entire catalog at n=30, leaving a small n=5 / n=15 pocket in every region
  const atlas = {};
  for (const g of CATALOG) atlas[g.id] = 30;
  const keepUnsat = (pool, count, val) => {
    // Place unsat glyphs at the low-frequency tail so high-frequency saturated top ranks would dominate without the cap
    for (const g of pool.slice(-count)) atlas[g.id] = val;
  };
  for (const grp of ['cn', 'jp', 'tw', 'hk']) {
    const pool = CATALOG.filter((g) => g.groups.includes(grp));
    keepUnsat(pool, 40, 15);
    const excl = pool.filter((g) => g.groups.length === 1 && g.groups[0] === grp);
    keepUnsat(excl, Math.min(20, excl.length), 15);
  }
  const krSyll = CATALOG.filter((g) => g.scriptType === 'hangul_syllable');
  keepUnsat(krSyll, 40, 15);

  for (const origin of ['cn', 'jp', 'kr', 'tw', 'hk', 'other']) {
    let maxSatSeen = 0;
    for (let i = 0; i < 40; i++) {
      const round = pickCrossRegionRound(origin, { atlas, rng });
      assert.equal(round.length, 10);
      assert.equal(new Set(round.map((g) => g.id)).size, 10);
      const satCount = round.filter((g) => (atlas[g.id] || 0) >= 20).length;
      if (satCount > maxSatSeen) maxSatSeen = satCount;
      assert.ok(
        satCount <= 2,
        `Origin ${origin} round ${i} exceeded hard cap of <=2 glyphs at n>=20: got ${satCount}`
      );
    }
    assert.ok(maxSatSeen <= 2);
  }

  // Fallback check: when 100% of catalog is >=20, round still cleanly returns 10 unique glyphs
  const fullSatAtlas = Object.fromEntries(CATALOG.map((g) => [g.id, 35]));
  const fallbackRound = pickCrossRegionRound('cn', { atlas: fullSatAtlas, rng });
  assert.equal(fallbackRound.length, 10);
  assert.equal(new Set(fallbackRound.map((g) => g.id)).size, 10);
});

test('generalized surplus handoff shifts to 5 own + 5 neighbor when ownMinN>=5 and leads bestNeighborMinN by >1', () => {
  const rng = makeSeededRng(20261225);
  const allRegions = ['cn', 'jp', 'kr', 'tw', 'hk'];

  // Test symmetrically across ALL 5 regions (proving zero hardcoded country names)
  for (const origin of allRegions) {
    const ownPool =
      origin === 'kr'
        ? CATALOG.filter((g) => g.scriptType === 'hangul_syllable' || g.scriptType === 'hangul_jamo')
        : CATALOG.filter((g) => g.groups.includes(origin));

    // Case 1: own pool all at n=6, all other regions at n=0 -> MUST shift to 5 own + 5 neighbor
    const handoffAtlas = Object.fromEntries(ownPool.map((g) => [g.id, 6]));
    const t0 = performance.now();
    const handoffRound = pickCrossRegionRound(origin, { atlas: handoffAtlas, rng });
    const dt = performance.now() - t0;
    assert.ok(dt < 20, `Surplus handoff pickCrossRegionRound(${origin}) took ${dt.toFixed(2)}ms (>=20ms)`);
    assert.equal(handoffRound.length, 10);
    assert.equal(handoffRound.filter((g) => !g.isCrossRegion).length, 5, `Expected 5 own picks during surplus handoff for ${origin}`);
    assert.equal(handoffRound.filter((g) => g.isCrossRegion).length, 5, `Expected 5 neighbor picks during surplus handoff for ${origin}`);
    // At least 3 neighboring rising-floor slots should draw from n=0
    const neighborZero = handoffRound.filter((g) => g.isCrossRegion && (handoffAtlas[g.id] || 0) === 0).length;
    assert.ok(neighborZero >= 3, `Expected >=3 neighbor n=0 frontier picks for ${origin}, got ${neighborZero}`);

    // Case 2: own pool all at n=4 (< 5) -> MUST remain 6 own + 4 neighbor
    const belowMinAtlas = Object.fromEntries(ownPool.map((g) => [g.id, 4]));
    const belowRound = pickCrossRegionRound(origin, { atlas: belowMinAtlas, rng });
    assert.equal(belowRound.filter((g) => !g.isCrossRegion).length, 6, `Expected 6 own picks when ownMinN=4 for ${origin}`);
    assert.equal(belowRound.filter((g) => g.isCrossRegion).length, 4, `Expected 4 neighbor picks when ownMinN=4 for ${origin}`);

    // Case 3: own pool all at n=6 AND every glyph in catalog at n>=5 (lead = 1, not > 1) -> MUST remain 6 own + 4 neighbor
    const closeAtlas = Object.fromEntries(CATALOG.map((g) => [g.id, 5]));
    for (const g of ownPool) closeAtlas[g.id] = 6;
    const closeRound = pickCrossRegionRound(origin, { atlas: closeAtlas, rng });
    assert.equal(closeRound.filter((g) => !g.isCrossRegion).length, 6, `Expected 6 own picks when ownMinN=6, bestNeighborMinN=5 for ${origin}`);
    assert.equal(closeRound.filter((g) => g.isCrossRegion).length, 4, `Expected 4 neighbor picks when lead<=1 for ${origin}`);
  }

  // Targeted neighbor need: when ONLY ONE neighboring region lags at n=0 while all others are at n=8,
  // neighboring rising-floor slots (3 of 5) focus on that lagging region
  const lagAtlas = Object.fromEntries(CATALOG.map((g) => [g.id, 8]));
  const krOnly = CATALOG.filter((g) => g.scriptType === 'hangul_syllable' || g.scriptType === 'hangul_jamo');
  for (const g of krOnly) lagAtlas[g.id] = 0;

  for (let i = 0; i < 20; i++) {
    const round = pickCrossRegionRound('jp', { atlas: lagAtlas, rng });
    const cross = round.filter((g) => g.isCrossRegion);
    assert.equal(cross.length, 5);
    const krFrontierHits = cross.filter((g) => g.crossGroup === 'kr' && lagAtlas[g.id] === 0).length;
    assert.ok(krFrontierHits >= 3, `Expected >=3 frontier picks routed to lagging n=0 neighbor kr, got ${krFrontierHits}`);
  }
});

test('gameSubtitle in shared/i18n.js reflects 6 own + 4 neighboring across all 5 languages', () => {
  for (const { code } of LANGUAGES) {
    const sub = STRINGS[code]?.gameSubtitle || '';
    assert.ok(sub.includes('6') && sub.includes('4'), `Expected 6+4 in ${code} gameSubtitle, got "${sub}"`);
    assert.ok(!sub.includes('7') && !sub.includes('3'), `Unexpected stale 7+3 in ${code} gameSubtitle: "${sub}"`);
  }
});

test('getRegionalReadings works on common Hanzi and newly added UnihanCore2020 characters', () => {
  const shan = getRegionalReadings(CATALOG_BY_CHAR['山']);
  assert.ok(shan.some((r) => r.flags === '🇨🇳🇹🇼' && r.reading === 'shān'));
  assert.ok(shan.some((r) => r.flags === '🇯🇵' && r.reading.includes('san')));
  assert.ok(shan.some((r) => r.flags === '🇰🇷' && r.reading === 'san'));
  assert.ok(shan.some((r) => r.flags === '🇭🇰' && r.reading === 'saan1'));

  const ai = getRegionalReadings(CATALOG_BY_CHAR['愛']);
  assert.ok(!ai.some((r) => r.flags.includes('🇨🇳')));
  assert.ok(ai.some((r) => r.flags === '🇹🇼' && r.reading === 'ài'));
  assert.ok(ai.some((r) => r.flags === '🇭🇰' && r.reading === 'oi3'));

  const gaa = CATALOG_BY_ID['U+35CE']; // Ext-A HK Cantonese 㗎
  assert.ok(gaa && getRegionalReadings(gaa).some((r) => r.flags === '🇭🇰' && r.reading === 'gaa3'));

  const mang = CATALOG_BY_CHAR['尨']; // Tier-2 UnihanCore2020 Hanzi
  assert.ok(mang && mang.tier === 2 && getRegionalReadings(mang).length >= 2);

  const tier2UnihanHanzi = CATALOG.filter(
    (g) => g.tier === 2 && g.scriptType !== 'hangul_syllable' && !g.originNote.startsWith('Unicode CJK')
  );
  let covered = 0;
  let sampled = 0;
  for (let i = 0; i < tier2UnihanHanzi.length; i += Math.max(1, Math.floor(tier2UnihanHanzi.length / 200))) {
    sampled++;
    if (getRegionalReadings(tier2UnihanHanzi[i]).length > 0) covered++;
  }
  assert.ok(covered / sampled >= 0.9, `Expected >=90% Tier-2 UnihanCore2020 Hanzi reading coverage, got ${covered}/${sampled}`);

  // Full Unihan coverage across URO, Ext A, Ext B–I, Compat NFD/NFKC, and region-filter fallback
  const jian = getRegionalReadings(CATALOG_BY_CHAR['囏']);
  assert.ok(jian.some((r) => r.flags === '🇨🇳🇹🇼' && r.reading === 'jiān'));
  assert.ok(jian.some((r) => r.flags === '🇭🇰' && r.reading === 'gaan1'));

  const biang = getRegionalReadings(CATALOG_BY_CHAR['𰻞']);
  assert.deepEqual(biang, [{ flags: '🇨🇳🇹🇼', reading: 'biáng' }]);

  const shunExtA = getRegionalReadings(CATALOG_BY_ID['U+445E']); // 䑞
  assert.ok(shunExtA.some((r) => r.flags === '🇨🇳🇹🇼' && r.reading === 'shùn'));
  assert.ok(shunExtA.some((r) => r.flags === '🇯🇵' && r.reading === 'shun'));
  assert.ok(shunExtA.some((r) => r.flags === '🇭🇰' && r.reading === 'seon3'));

  const nangUro = getRegionalReadings(CATALOG_BY_ID['U+6B1C']); // 欜
  assert.ok(nangUro.some((r) => r.flags === '🇨🇳🇹🇼' && r.reading === 'náng'));
  assert.ok(nangUro.some((r) => r.flags === '🇭🇰' && r.reading === 'nong4'));

  const jiUro = getRegionalReadings(CATALOG_BY_ID['U+4EBD']); // 亽 (URO + Korean Gugyeol K2-2153)
  assert.ok(jiUro.some((r) => r.flags === '🇨🇳🇹🇼' && r.reading === 'jí'));
  assert.ok(jiUro.some((r) => r.flags === '🇰🇷' && r.reading === 'la'));
  assert.ok(jiUro.some((r) => r.flags === '🇭🇰' && r.reading === 'zaap6'));

  // Region-filter fallback: 橽 (U+6A7D) is tagged ['kr'] but Unihan only has CN/TW/JP/HK readings
  const taFallback = getRegionalReadings(CATALOG_BY_ID['U+6A7D']);
  assert.ok(taFallback.some((r) => r.flags === '🇨🇳🇹🇼' && r.reading === 'tà'));
  assert.ok(taFallback.some((r) => r.flags === '🇯🇵' && r.reading === 'tatsu'));
  assert.ok(taFallback.some((r) => r.flags === '🇭🇰' && r.reading === 'taat3'));

  // CJK Compatibility Ideograph canonical NFD/NFKC lookup
  const compatWu = getRegionalReadings(CATALOG_BY_ID['U+FA30']); // 侮 -> 侮 (U+4FAE)
  assert.ok(compatWu.some((r) => r.flags === '🇨🇳🇹🇼' && r.reading === 'wǔ'));
  assert.ok(compatWu.some((r) => r.flags === '🇭🇰' && r.reading === 'mou5'));

  // Hangul syllables and region-specific characters still work cleanly
  assert.deepEqual(getRegionalReadings(CATALOG_BY_ID['U+D5E6']), [{ flags: '🇰🇷', reading: 'hek' }]);
  assert.deepEqual(getRegionalReadings(CATALOG_BY_ID['U+C488']), [{ flags: '🇰🇷', reading: 'sswol' }]);
  assert.deepEqual(getRegionalReadings(CATALOG_BY_ID['U+4EBC']), [{ flags: '🇭🇰', reading: 'zaap6' }]);
  // Rare Ext B character with zero Unihan readings safely returns []
  assert.deepEqual(getRegionalReadings(CATALOG_BY_ID['U+20FBC']), []);
});

test('109k Unicode 16.0 catalog covers 100% URO + Ext A–I, excludes U+F900..U+FAFF from CATALOG, and resolves Ext B–I in O(1)', () => {
  assert.ok(TOTAL_CATALOG_COUNT >= 109000, `Expected TOTAL_CATALOG_COUNT >= 109,000, got ${TOTAL_CATALOG_COUNT}`);
  assert.ok(CATALOG.length >= 40900 && CATALOG.length <= 42000, `Unexpected materialized CATALOG.length: ${CATALOG.length}`);

  // 100% of URO (0x4E00..0x9FFF = 20,992) and Ext A (0x3400..0x4DBF = 6,592) are materialized in CATALOG
  const materializedIds = new Set(CATALOG.map((g) => g.id));
  assert.ok(materializedIds.has('U+56CF'), '囏 (U+56CF) must be materialized in CATALOG');
  assert.equal(CATALOG_BY_CHAR['囏']?.id, 'U+56CF');
  assert.equal(CATALOG_BY_ID['U+56CF']?.char, '囏');

  for (let cp = 0x4E00; cp <= 0x9FFF; cp++) {
    const id = 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
    assert.ok(materializedIds.has(id), `Missing URO codepoint ${id}`);
  }
  for (let cp = 0x3400; cp <= 0x4DBF; cp++) {
    const id = 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
    assert.ok(materializedIds.has(id), `Missing Ext A codepoint ${id}`);
  }

  // Zero CJK Compatibility Ideographs (U+F900..U+FAFF) in active CATALOG, yet legacy lazy lookup still resolves
  for (const g of CATALOG) {
    const cp = g.char.codePointAt(0);
    assert.ok(!(cp >= 0xF900 && cp <= 0xFAFF), `Compat ideograph ${g.id} (${g.char}) should be excluded from CATALOG`);
  }
  assert.equal(CATALOG_BY_ID['U+F905']?.char, '串');
  assert.equal(CATALOG_BY_CHAR['串']?.id, 'U+F905');
  assert.equal(lookupGlyphById('U+F92D')?.char, '來');

  // Verify exact Unicode 16.0 Extensions B–I block totals (70,084; + 20,992 URO + 6,592 Ext A = 97,668)
  const extBlockTotal = EXTENDED_CJK_BLOCKS.reduce((s, b) => s + (b.end - b.start + 1), 0);
  assert.equal(extBlockTotal, 70084);
  assert.equal(extBlockTotal + 20992 + 6592, 97668);

  // O(1) Proxy & helper resolution across Ext B, Ext G, Ext H, Ext I
  const samples = [
    ['U+20000', '𠀀', 'Ext B'],
    ['U+30EDE', '𰻞', 'Ext G'],
    ['U+31350', '𱍐', 'Ext H'],
    ['U+2EE5D', String.fromCodePoint(0x2EE5D), 'Ext I'],
  ];
  const t0 = performance.now();
  for (const [id, ch, blockName] of samples) {
    const byId = CATALOG_BY_ID[id];
    const byChar = CATALOG_BY_CHAR[ch];
    assert.ok(byId && byChar, `Failed to resolve ${blockName} ${id} (${ch})`);
    assert.equal(byId, byChar, `Expected memoized identical object for ${id}`);
    assert.equal(byId.id, id);
    assert.equal(byId.char, ch);
    assert.equal(byId.tier, 3);
    assert.equal(byId.flags, '🇨🇳🇯🇵🇹🇼🇭🇰');
    assert.equal(lookupGlyphById(id), byId);
    assert.equal(lookupGlyphByChar(ch), byId);
    assert.ok(id in CATALOG_BY_ID);
    assert.ok(ch in CATALOG_BY_CHAR);
  }
  assert.ok(performance.now() - t0 < 5, 'O(1) lazy Ext B–I lookups should take <5ms');

  // Invalid / unassigned / prototype keys must return undefined
  for (const badId of ['U+2FFFF', 'U+0041', 'INVALID', 'toString', 'constructor', 'U+056CF']) {
    assert.equal(CATALOG_BY_ID[badId], undefined, `Expected undefined for ${badId}`);
    assert.equal(lookupGlyphById(badId), undefined);
  }
  for (const badCh of ['A', '1', String.fromCodePoint(0x2FFFF), '𰻞extra', '']) {
    assert.equal(CATALOG_BY_CHAR[badCh], undefined, `Expected undefined for ${badCh}`);
    assert.equal(lookupGlyphByChar(badCh), undefined);
  }
});

test('progressive Tier-3 Extension B–I sampling respects ownMinN>=2, tofuGuard, and <20ms speed', () => {
  const rng = makeSeededRng(20261231);
  assert.equal(canRenderGlyph('愛'), true);
  assert.equal(canRenderGlyph('𰻞'), true); // Node (non-DOM) returns true

  const extSample = sampleExtendedCjkGlyph({ rng });
  assert.ok(extSample && extSample.tier === 3, 'Expected Tier-3 Ext B–I glyph from sampleExtendedCjkGlyph');
  assert.equal(sampleExtendedCjkGlyph({ rng, renderCheck: () => false }), null, 'Tofu guard false must block Ext B–I draw');

  // Saturate all CN pool glyphs to n=3 so ownMinN>=2 triggers a Tier-3 Ext B–I frontier draw
  const cnPool = CATALOG.filter((g) => g.groups.includes('cn'));
  const atlas = Object.fromEntries(cnPool.map((g) => [g.id, 3]));

  const t0 = performance.now();
  const round = pickCrossRegionRound('cn', { atlas, rng, canRenderGlyph: () => true });
  const dt = performance.now() - t0;
  assert.ok(dt < 20, `pickCrossRegionRound with Ext B–I took ${dt.toFixed(2)}ms (>=20ms)`);
  assert.equal(round.length, 10);
  assert.equal(new Set(round.map((g) => g.id)).size, 10);
  const extPicks = round.filter((g) => g.tier === 3);
  assert.equal(extPicks.length, 1, 'Expected 1 Tier-3 Ext B–I frontier pick when ownMinN>=2 and device renders Ext B–I');
  assert.equal(extPicks[0].isCrossRegion, false);

  // If device cannot render supplementary glyphs (tofu guard returns false), round falls back cleanly with 0 tofu boxes
  const mobileRound = pickCrossRegionRound('cn', { atlas, rng, canRenderGlyph: () => false });
  assert.equal(mobileRound.length, 10);
  assert.equal(mobileRound.filter((g) => g.tier === 3).length, 0, 'Tofu-guarded device must receive 0 Tier-3 Ext B–I glyphs');

  // Drawn Tier-3 glyph ranks ahead of undrawn Tier-2 glyphs in rankCatalogForView while keeping Tier-1 first
  const biang = CATALOG_BY_ID['U+30EDE'];
  const ranked = rankCatalogForView([CATALOG_BY_CHAR['囏'], biang, CATALOG_BY_CHAR['愛']], 'all', {
    [biang.id]: { n: 3 },
  });
  assert.equal(ranked[0].char, '愛');
  assert.equal(ranked[1].id, 'U+30EDE');
  assert.equal(ranked[2].char, '囏');
});
