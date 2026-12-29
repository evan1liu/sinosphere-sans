import { describe, expect, it } from 'vitest';
import { performance } from 'node:perf_hooks';
import { readCssWithImports } from './helpers/readCss';
import {
  CATALOG,
  CATALOG_BY_CHAR,
  CATALOG_BY_ID,
  EXTENDED_CATALOG_BLOCKS,
  EXTENDED_CJK_BLOCKS,
  GROUPS,
  TOTAL_CATALOG_COUNT,
  getCatalogByGroup,
  getGroupCounts,
  isDrawableUnicode18,
  lookupExtendedRange,
  lookupGlyphByChar,
  lookupGlyphById,
  rankCatalogForView,
  sortFlagsByPopulation,
} from '$lib/server/catalog';
import {
  CORE_CATALOG_COUNT,
  EXT_CATALOG_COUNT,
  TOTAL_CATALOG_COUNT as CONSTANTS_TOTAL_COUNT,
  isLegacyCompatGlyphId,
} from '$lib/constants';
import {
  HISTORICAL_SCRIPT_IDS,
  HISTORICAL_SCRIPT_ORDER,
  NON_DECOMPOSING_COMPAT_CODEPOINTS,
  countBlockCodepoints,
  countExtendedPool,
  matchesHistoricalScript,
  normalizeHistoricalScript,
} from '$lib/domain/catalogRanges';
import { isKnownMissingV2Glyph } from '$lib/domain/tofuGuard';
import { queryCatalogPage } from '$lib/server/catalogQuery';
import fs from 'node:fs';
import { getRegionalReadings } from '$lib/server/regionalReadings';
import { LANGUAGES, STRINGS } from '$lib/server/i18n';

describe('Unicode 18.0 Sinosphere catalog & 61,604 Unihan regionalReadings', () => {
  it('covers 40.95k materialized core + Unicode 18.0 extended/historical glyphs dynamically with zero duplicates and zero ASCII', () => {
    const expectedExt = countExtendedPool();
    const expectedTotal = CORE_CATALOG_COUNT + expectedExt;
    expect(EXT_CATALOG_COUNT).toBe(expectedExt);
    expect(TOTAL_CATALOG_COUNT).toBe(expectedTotal);
    expect(CONSTANTS_TOTAL_COUNT).toBe(expectedTotal);
    expect(CATALOG.length).toBe(CORE_CATALOG_COUNT);
    expect(CORE_CATALOG_COUNT + EXT_CATALOG_COUNT).toBe(TOTAL_CATALOG_COUNT);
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

    expect(GROUPS.map((g) => g.id)).toEqual(['all', 'cn', 'jp', 'kr', 'tw', 'hk', 'historical']);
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

  it('covers 100% URO + Ext A, resolves all Unicode 18.0 chars in O(1) with zero overlaps/holes, and keeps 6+4 i18n copy', () => {
    const materializedIds = new Set(CATALOG.map((g) => g.id));
    for (let cp = 0x4e00; cp <= 0x9fff; cp++) expect(materializedIds.has('U+' + cp.toString(16).toUpperCase().padStart(4, '0'))).toBe(true);
    for (let cp = 0x3400; cp <= 0x4dbf; cp++) expect(materializedIds.has('U+' + cp.toString(16).toUpperCase().padStart(4, '0'))).toBe(true);

    // Zero decomposing legacy compat in CATALOG; all 12 non-decomposing unified ideographs resolve and are NOT legacy compat!
    for (const g of CATALOG) {
      expect(isLegacyCompatGlyphId(g.id)).toBe(false);
    }
    for (const cp of NON_DECOMPOSING_COMPAT_CODEPOINTS) {
      const id = 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
      expect(isLegacyCompatGlyphId(id)).toBe(false);
      expect(lookupGlyphById(id)?.char).toBe(String.fromCodePoint(cp));
      expect(isDrawableUnicode18(cp)).toBe(true);
    }
    expect(lookupGlyphById('U+FA11')?.char).toBe('﨑');
    expect(CATALOG_BY_ID['U+F905']?.char).toBe('串');
    expect(lookupGlyphById('U+F92D')?.char).toBe('來');
    expect(isLegacyCompatGlyphId('U+F905')).toBe(true);

    // Zero overlapping subranges across all EXTENDED_CATALOG_BLOCKS & exact Ext B-J count (74,401)
    const seenExtCps = new Set<number>();
    for (const b of EXTENDED_CATALOG_BLOCKS) {
      for (const [a, e] of b.subranges) {
        expect(a).toBeLessThanOrEqual(e);
        for (let cp = a; cp <= e; cp++) {
          expect(seenExtCps.has(cp)).toBe(false);
          seenExtCps.add(cp);
        }
      }
      expect(countBlockCodepoints(b)).toBeGreaterThan(0);
    }
    const extBlockTotal = EXTENDED_CJK_BLOCKS.reduce((s, b) => s + (b.end - b.start + 1), 0);
    expect(extBlockTotal).toBe(74401); // 70,084 + 19 (Ext C/D/E tails) + 4,298 (Ext J)

    // Verify Ext C/D/E tails, Ext J, Historical scripts (Tangut, Khitan, Nushu, Jurchen, Small Seal), Hentaigana, Old Hangul
    const t0 = performance.now();
    const checks: ReadonlyArray<readonly [string, number, number, string]> = [
      ['U+20000', 0x20000, 3, 'hanzi_shared'],
      ['U+2B73F', 0x2b73f, 3, 'hanzi_shared'], // Ext C U17 tail
      ['U+2B81E', 0x2b81e, 3, 'hanzi_shared'], // Ext D U18 tail
      ['U+2CEAD', 0x2cead, 3, 'hanzi_shared'], // Ext E U17 tail
      ['U+30EDE', 0x30ede, 3, 'hanzi_shared'],
      ['U+323B0', 0x323b0, 3, 'hanzi_shared'], // Ext J
      ['U+33479', 0x33479, 3, 'hanzi_shared'], // Ext J end
      ['U+1B000', 0x1b000, 3, 'hentaigana'],
      ['U+1100', 0x1100, 3, 'old_hangul'],
      ['U+17000', 0x17000, 4, 'tangut'],
      ['U+18B00', 0x18b00, 4, 'khitan'],
      ['U+1B170', 0x1b170, 4, 'nushu'],
      ['U+18E00', 0x18e00, 4, 'jurchen'],
      ['U+191D2', 0x191d2, 4, 'jurchen'],
      ['U+3D000', 0x3d000, 4, 'seal'],
      ['U+3FC3F', 0x3fc3f, 4, 'seal'],
    ];
    for (const [id, cp, tier, scriptType] of checks) {
      const ch = String.fromCodePoint(cp);
      const byId = CATALOG_BY_ID[id]!;
      const byChar = CATALOG_BY_CHAR[ch]!;
      expect(byId).toBe(byChar);
      expect(byId.tier).toBe(tier);
      expect(byId.scriptType).toBe(scriptType);
      expect(lookupGlyphById(id)).toBe(byId);
      expect(lookupGlyphByChar(ch)).toBe(byId);
      expect(lookupExtendedRange(cp)).not.toBeNull();
    }
    expect(performance.now() - t0).toBeLessThan(15);

    // Blank Khitan U+18CFF, unassigned holes (3097, 16FE5, 115F, 3347A), ASCII, and invalid IDs MUST be excluded!
    expect(isDrawableUnicode18(0x18cff)).toBe(false);
    expect(lookupGlyphById('U+18CFF')).toBeUndefined();
    for (const badId of ['U+18CFF', 'U+3097', 'U+16FE5', 'U+115F', 'U+3347A', 'U+2FFFF', 'U+0041', 'INVALID', 'toString', 'constructor', 'U+056CF']) {
      expect(lookupGlyphById(badId)).toBeUndefined();
    }
    for (const { code } of LANGUAGES) {
      const sub = STRINGS[code]?.gameSubtitle || '';
      expect(sub.includes('6') && sub.includes('4')).toBe(true);
      for (const k of [
        'historicalTab', 'drawHistoricalTen', 'smallSealAncestor', 'modernHanziCognate', 'aboutExtFontCreditPrefix',
        ...HISTORICAL_SCRIPT_IDS.map((sid) => `histScript_${sid}`),
      ]) {
        const val = STRINGS[code]?.[k] || '';
        expect(val.length).toBeGreaterThan(0);
        expect(val).not.toContain('·');
      }
    }
  });

  it('excludes IDC dashed boxes, technical/postal symbols & combining marks while keeping 〇/Suzhou and genuine Historical scripts (#2771)', () => {
    // 1. All 16 IDC structural layout operators (U+2FF0..U+2FFF) + U+31EF IDC Subtraction MUST be excluded
    for (let cp = 0x2ff0; cp <= 0x2fff; cp++) {
      expect(isDrawableUnicode18(cp)).toBe(false);
      expect(lookupExtendedRange(cp)).toBeNull();
    }
    expect(isDrawableUnicode18(0x2ff0)).toBe(false);
    expect(isDrawableUnicode18(0x2ff3)).toBe(false);
    expect(isDrawableUnicode18(0x2fff)).toBe(false);
    expect(isDrawableUnicode18(0x31ef)).toBe(false);
    expect(lookupGlyphById('U+2FF0')).toBeUndefined();
    expect(lookupGlyphById('U+31EF')).toBeUndefined();

    // 2. Technical/postal/logo/bracket/combining symbols in U+3003..U+303F, U+3099..309A & U+16FE4/16FF0..16FF1 MUST be excluded
    for (const badCp of [0x3003, 0x3004, 0x3012, 0x3013, 0x3014, 0x3018, 0x301b, 0x301f, 0x3020, 0x302a, 0x302f, 0x3030, 0x3036, 0x3037, 0x303b, 0x303c, 0x303e, 0x303f, 0x3099, 0x309a, 0x16fe4, 0x16ff0, 0x16ff1]) {
      expect(isDrawableUnicode18(badCp), `U+${badCp.toString(16).toUpperCase()} should be excluded`).toBe(false);
      expect(lookupExtendedRange(badCp)).toBeNull();
    }

    // 3. Genuine handwritten Ideographic Zero (〇) & Suzhou Numerals MUST remain drawable & resolvable
    for (const goodCp of [0x3007, 0x3021, 0x3025, 0x3029, 0x3038, 0x3039, 0x303a]) {
      expect(isDrawableUnicode18(goodCp)).toBe(true);
      expect(lookupGlyphById('U+' + goodCp.toString(16).toUpperCase().padStart(4, '0'))?.char).toBe(String.fromCodePoint(goodCp));
    }

    // 4. Historical tab ONLY lists genuine historical scripts (NO 'radicals' pill or radical/stroke/symbol blocks!)
    expect(HISTORICAL_SCRIPT_IDS).toEqual(['all', 'seal', 'tangut', 'jurchen', 'khitan', 'nushu', 'hentaigana', 'old_hangul']);
    expect(HISTORICAL_SCRIPT_ORDER).toEqual(['seal', 'tangut', 'jurchen', 'khitan', 'nushu', 'hentaigana', 'old_hangul']);
    expect((HISTORICAL_SCRIPT_IDS as ReadonlyArray<string>).includes('radicals')).toBe(false);
    expect(normalizeHistoricalScript('radicals')).toBe('all');

    // Modern extended blocks remain searchable/drawable under extended_modern, NOT classified as Historical
    for (const modernCp of [0x2e80, 0x3007, 0x3021, 0x3190, 0x31a0, 0x31c0, 0x16fe0, 0x1d360]) {
      expect(isDrawableUnicode18(modernCp)).toBe(true);
      expect(matchesHistoricalScript(modernCp, 'all')).toBe(false);
      expect(lookupExtendedRange(modernCp)?.historicalScript).toBeUndefined();
    }
  });

  it('paginates Historical tab & all 8 script sub-pills in <5ms without sorting 135k entries', async () => {
    const stroke = [[[100, 100], [900, 900]]] as [[number, number][]];
    const fakeBoot = {
      ok: true as const,
      stats: { totalDrawings: 10, totalContributors: 2, uniqueDrawn: 3 },
      counts: { 'U+3D002': 7, 'U+18E01': 5, 'U+17000': 3 },
      atlas: {
        'U+3D002': { n: 7, s: stroke },
        'U+18E01': { n: 5, s: stroke },
        'U+17000': { n: 3, s: stroke },
      },
      recentFeed: [],
    };
    for (const sid of HISTORICAL_SCRIPT_IDS) {
      const t0 = performance.now();
      const page = await queryCatalogPage('https://sinosphere-sans.com', {
        group: 'historical', script: sid, offset: 0, limit: 24, bootstrapInput: fakeBoot,
      });
      expect(performance.now() - t0).toBeLessThan(5);
      expect(page.items.length).toBe(24);
      expect(page.total).toBeGreaterThan(24);
      for (const item of page.items) {
        expect(isKnownMissingV2Glyph(item.char.codePointAt(0)!)).toBe(false);
      }
      if (sid === 'seal') expect(page.items[0].id).toBe('U+3D002');
      if (sid === 'jurchen') expect(page.items[0].id).toBe('U+18E01');
      if (sid === 'tangut') expect(page.items[0].id).toBe('U+17000');
      if (sid === 'hentaigana') expect(page.items[0].id).toBe('U+1B000');
    }

    // Zero overlap across paginated pages & zero known-missing glyphs in Small Seal
    const sealP1 = await queryCatalogPage('https://sinosphere-sans.com', { group: 'historical', script: 'seal', offset: 0, limit: 30, bootstrapInput: fakeBoot });
    const sealP2 = await queryCatalogPage('https://sinosphere-sans.com', { group: 'historical', script: 'seal', offset: 30, limit: 30, bootstrapInput: fakeBoot });
    const p1Ids = new Set(sealP1.items.map((g) => g.id));
    expect(sealP2.items.every((g) => !p1Ids.has(g.id))).toBe(true);
    expect([...sealP1.items, ...sealP2.items].every((g) => !isKnownMissingV2Glyph(g.char.codePointAt(0)!))).toBe(true);

    // Mobile tablist horizontal-scroll safety (prevents Historical tab clipping on 390px/360px)
    const css = readCssWithImports(new URL('../src/lib/styles/index.css', import.meta.url));
    expect(css).toMatch(/\.ex-tab-list\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-width:\s*0;[^}]*overflow-x:\s*auto;[^}]*-webkit-overflow-scrolling:\s*touch;/);
    expect(css).toMatch(/\.ex-tab\s*\{[^}]*white-space:\s*nowrap;[^}]*flex-shrink:\s*0;/);
  });
});
