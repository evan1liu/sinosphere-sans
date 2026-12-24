import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import {
  CATALOG,
  CATALOG_BY_CHAR,
  CATALOG_BY_ID,
  sortFlagsByPopulation,
  getCatalogByGroup,
  getGroupCounts,
  rankCatalogForView,
} from '../shared/catalog.js';
import { getRegionalReadings } from '../shared/regionalReadings.js';
import { pickCrossRegionRound } from '../src/utils/shareSession.js';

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
    for (const g of pickCrossRegionRound('cn', { rng }).slice(0, 7)) {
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
  assert.ok(tail1500 >= 250, `Expected steady tail coverage, got ${tail1500}`);

  // Fresh KR atlas: KS X 1001 Tier-1 Hangul leads; once Tier-1 saturates (n=60), Tier-2 smoothly rises
  let krFreshT1 = 0;
  let krFreshTotal = 0;
  for (let i = 0; i < 80; i++) {
    for (const g of pickCrossRegionRound('kr', { rng }).slice(0, 7)) {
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
    for (const g of pickCrossRegionRound('kr', { atlas: krSatAtlas, rng }).slice(0, 7)) {
      if (g.scriptType === 'hangul_syllable') {
        krSatSyll++;
        if (g.tier === 2) krSatT2++;
      }
    }
  }
  assert.ok(krSatT2 / krSatSyll >= 0.75, `Expected Tier-2 Hangul to rise once Tier-1 hits n=60: ${krSatT2}/${krSatSyll}`);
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

  const tier2Hanzi = CATALOG.filter((g) => g.tier === 2 && g.scriptType !== 'hangul_syllable');
  let covered = 0;
  let sampled = 0;
  for (let i = 0; i < tier2Hanzi.length; i += Math.max(1, Math.floor(tier2Hanzi.length / 200))) {
    sampled++;
    if (getRegionalReadings(tier2Hanzi[i]).length > 0) covered++;
  }
  assert.ok(covered / sampled >= 0.9, `Expected >=90% Tier-2 Hanzi reading coverage, got ${covered}/${sampled}`);
});
