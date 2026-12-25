import { describe, expect, it } from 'vitest';
import { performance } from 'node:perf_hooks';
import {
  CATALOG,
  CATALOG_BY_CHAR,
  CATALOG_BY_ID,
  EXTENDED_CJK_BLOCKS,
  GROUPS,
  TOTAL_CATALOG_COUNT,
  getCatalogByGroup,
  getGroupCounts,
  lookupGlyphByChar,
  lookupGlyphById,
  rankCatalogForView,
  sortFlagsByPopulation,
} from '$lib/server/catalog';
import { getRegionalReadings } from '$lib/server/regionalReadings';
import { LANGUAGES, STRINGS } from '$lib/server/i18n';

describe('109k Unicode 16.0 catalog & 61,604 Unihan regionalReadings', () => {
  it('covers 40.9k+ materialized BMP/Hangul/Kana/Bopomofo/HK glyphs with zero duplicates and zero ASCII', () => {
    expect(TOTAL_CATALOG_COUNT).toBe(109141);
    expect(CATALOG.length).toBeGreaterThanOrEqual(40900);
    expect(CATALOG.length).toBeLessThanOrEqual(42000);
    expect(new Set(CATALOG.map((g) => g.char)).size).toBe(CATALOG.length);
    expect(new Set(CATALOG.map((g) => g.id)).size).toBe(CATALOG.length);

    let t1 = 0, t2 = 0;
    for (const g of CATALOG) {
      expect(/[A-Za-z0-9]/.test(g.char)).toBe(false);
      expect(g.flags.length > 0 && g.flags === sortFlagsByPopulation(g.flags)).toBe(true);
      expect(g.groups.length).toBeGreaterThan(0);
      expect(g.tier === 1 || g.tier === 2).toBe(true);
      if (g.tier === 1) t1++; else t2++;
    }
    expect(t1).toBeGreaterThanOrEqual(11500);
    expect(t2).toBeGreaterThanOrEqual(18000);

    const counts = getGroupCounts();
    expect(counts.all).toBe(CATALOG.length);
    expect(counts.cn).toBeGreaterThanOrEqual(8000);
    expect(counts.jp).toBeGreaterThanOrEqual(6500);
    expect(counts.kr).toBeGreaterThanOrEqual(16000);
    expect(counts.tw).toBeGreaterThanOrEqual(13000);
    expect(counts.hk).toBeGreaterThanOrEqual(16000);

    expect(GROUPS.map((g) => g.id)).toEqual(['all', 'cn', 'jp', 'kr', 'tw', 'hk']);
    expect(CATALOG_BY_CHAR['愛']?.flags).toBe('🇯🇵🇹🇼🇭🇰');
    expect(CATALOG_BY_CHAR['必']?.flags).toBe('🇨🇳🇯🇵🇰🇷🇹🇼🇭🇰');
    expect(CATALOG_BY_CHAR['爱']?.flags).toBe('🇨🇳');
    expect(CATALOG_BY_CHAR['ㄅ']?.flags).toBe('🇹🇼');
  });

  it('includes all 11,172 Hangul syllables (2,350 KS X 1001 T1 + 8,822 T2), Kana, Bopomofo, Jamo, Punct, HK', () => {
    let total = 0, t1 = 0, t2 = 0;
    for (let cp = 0xac00; cp <= 0xd7a3; cp++) {
      const g = CATALOG_BY_CHAR[String.fromCharCode(cp)]!;
      expect(g.scriptType).toBe('hangul_syllable');
      expect(g.flags).toBe('🇰🇷');
      expect(g.reading).toMatch(/^[a-z]+$/);
      total++;
      if (g.tier === 1) t1++; else t2++;
    }
    expect(total).toBe(11172);
    expect(t1).toBe(2350);
    expect(t2).toBe(8822);
    expect(CATALOG_BY_CHAR['한']?.tier).toBe(1);
    expect(CATALOG_BY_CHAR['한']?.reading).toBe('han');
    expect(CATALOG_BY_CHAR['뛟']?.tier).toBe(2);

    expect(CATALOG.filter((g) => g.scriptType === 'hiragana').length).toBeGreaterThanOrEqual(83);
    expect(CATALOG.filter((g) => g.scriptType === 'katakana').length).toBeGreaterThanOrEqual(86);
    expect(CATALOG.filter((g) => g.scriptType === 'hangul_jamo').length).toBe(51);
    expect(CATALOG.filter((g) => g.scriptType === 'bopomofo').length).toBe(41);
    for (const ch of ['嘅', '咗', '喺', '嘢', '冇', '佢', '啲', '靚', '嚟', '㗎']) {
      expect(CATALOG_BY_CHAR[ch]?.flags).toBe('🇭🇰');
      expect(CATALOG_BY_CHAR[ch]?.tier).toBe(1);
    }
  });

  it('ranks 愛 #1 on All, country-unique Tier-1 first per country tab, and drawn Tier-3 above undrawn Tier-2', () => {
    const kr = getCatalogByGroup('kr');
    expect(kr.slice(0, 2350).every((g) => g.scriptType === 'hangul_syllable' && g.tier === 1)).toBe(true);
    const rankedKr = rankCatalogForView(kr, 'kr', { [CATALOG_BY_CHAR['뛟']!.id]: { n: 15 }, [CATALOG_BY_CHAR['한']!.id]: 5 });
    expect(rankedKr[0].char).toBe('한');
    expect(rankedKr.slice(0, 180).every((g) => g.tier === 1 && g.flags === '🇰🇷')).toBe(true);

    const allRanked = rankCatalogForView(CATALOG, 'all', { [CATALOG_BY_CHAR['必']!.id]: { n: 500 }, [CATALOG_BY_CHAR['愛']!.id]: { n: 120 } });
    expect(allRanked[0].char).toBe('愛');
    expect(allRanked[1].char).toBe('必');

    const biang = CATALOG_BY_ID['U+30EDE']!;
    const ranked3 = rankCatalogForView([CATALOG_BY_CHAR['囏']!, biang, CATALOG_BY_CHAR['愛']!], 'all', { [biang.id]: { n: 3 } });
    expect(ranked3.map((g) => g.id)).toEqual(['U+611B', 'U+30EDE', 'U+56CF']);
  });

  it('returns accurate Unihan regionalReadings including U+4EBD (亽 -> 🇨🇳🇹🇼 jí, 🇰🇷 la, 🇭🇰 zaap6) and excludes CN on 愛', () => {
    const shan = getRegionalReadings(CATALOG_BY_CHAR['山']);
    expect(shan.some((r) => r.flags === '🇨🇳🇹🇼' && r.reading === 'shān')).toBe(true);
    expect(shan.some((r) => r.flags === '🇯🇵' && r.reading.includes('san'))).toBe(true);
    expect(shan.some((r) => r.flags === '🇰🇷' && r.reading === 'san')).toBe(true);
    expect(shan.some((r) => r.flags === '🇭🇰' && r.reading === 'saan1')).toBe(true);

    const ai = getRegionalReadings(CATALOG_BY_CHAR['愛']);
    expect(ai.some((r) => r.flags.includes('🇨🇳'))).toBe(false);
    expect(ai.some((r) => r.flags === '🇹🇼' && r.reading === 'ài')).toBe(true);
    expect(ai.some((r) => r.flags === '🇭🇰' && r.reading === 'oi3')).toBe(true);

    // Generic Unicode CJK URO glyph 亽 (U+4EBD) MUST include Korean Gugyeol reading 'la' alongside CN/TW and HK
    const jiUro = getRegionalReadings(CATALOG_BY_ID['U+4EBD']);
    expect(jiUro.some((r) => r.flags === '🇨🇳🇹🇼' && r.reading === 'jí')).toBe(true);
    expect(jiUro.some((r) => r.flags === '🇰🇷' && r.reading === 'la')).toBe(true);
    expect(jiUro.some((r) => r.flags === '🇭🇰' && r.reading === 'zaap6')).toBe(true);

    // Ext G, Ext A, URO, region-filter fallback, and Compatibility NFKC fallback
    expect(getRegionalReadings(CATALOG_BY_CHAR['𰻞'])).toEqual([{ flags: '🇨🇳🇹🇼', reading: 'biáng' }]);
    const shunExtA = getRegionalReadings(CATALOG_BY_ID['U+445E']);
    expect(shunExtA.some((r) => r.flags === '🇨🇳🇹🇼' && r.reading === 'shùn')).toBe(true);
    expect(shunExtA.some((r) => r.flags === '🇯🇵' && r.reading === 'shun')).toBe(true);
    expect(shunExtA.some((r) => r.flags === '🇭🇰' && r.reading === 'seon3')).toBe(true);

    const taFallback = getRegionalReadings(CATALOG_BY_ID['U+6A7D']);
    expect(taFallback.some((r) => r.flags === '🇨🇳🇹🇼' && r.reading === 'tà')).toBe(true);

    const compatWu = getRegionalReadings(CATALOG_BY_ID['U+FA30']);
    expect(compatWu.some((r) => r.flags === '🇨🇳🇹🇼' && r.reading === 'wǔ')).toBe(true);
    expect(compatWu.some((r) => r.flags === '🇭🇰' && r.reading === 'mou5')).toBe(true);

    expect(getRegionalReadings(CATALOG_BY_ID['U+D5E6'])).toEqual([{ flags: '🇰🇷', reading: 'hek' }]);
    expect(getRegionalReadings(CATALOG_BY_ID['U+20FBC'])).toEqual([]);
  });

  it('covers 100% URO + Ext A, resolves 70,084 Ext B–I in O(1), excludes U+F900..U+FAFF from CATALOG, and keeps 6+4 i18n copy', () => {
    const materializedIds = new Set(CATALOG.map((g) => g.id));
    for (let cp = 0x4e00; cp <= 0x9fff; cp++) expect(materializedIds.has('U+' + cp.toString(16).toUpperCase().padStart(4, '0'))).toBe(true);
    for (let cp = 0x3400; cp <= 0x4dbf; cp++) expect(materializedIds.has('U+' + cp.toString(16).toUpperCase().padStart(4, '0'))).toBe(true);

    for (const g of CATALOG) {
      const cp = g.char.codePointAt(0)!;
      expect(cp >= 0xf900 && cp <= 0xfaff).toBe(false);
    }
    expect(CATALOG_BY_ID['U+F905']?.char).toBe('串');
    expect(lookupGlyphById('U+F92D')?.char).toBe('來');

    const extBlockTotal = EXTENDED_CJK_BLOCKS.reduce((s, b) => s + (b.end - b.start + 1), 0);
    expect(extBlockTotal).toBe(70084);

    const t0 = performance.now();
    for (const [id, ch] of [['U+20000', '𠀀'], ['U+30EDE', '𰻞'], ['U+31350', '𱍐'], ['U+2EE5D', String.fromCodePoint(0x2ee5d)]] as const) {
      const byId = CATALOG_BY_ID[id]!;
      const byChar = CATALOG_BY_CHAR[ch]!;
      expect(byId).toBe(byChar);
      expect(byId.tier).toBe(3);
      expect(lookupGlyphById(id)).toBe(byId);
      expect(lookupGlyphByChar(ch)).toBe(byId);
    }
    expect(performance.now() - t0).toBeLessThan(10);

    for (const badId of ['U+2FFFF', 'U+0041', 'INVALID', 'toString', 'constructor', 'U+056CF']) {
      expect(lookupGlyphById(badId)).toBeUndefined();
    }
    for (const { code } of LANGUAGES) {
      const sub = STRINGS[code]?.gameSubtitle || '';
      expect(sub.includes('6') && sub.includes('4')).toBe(true);
    }
  });
});
