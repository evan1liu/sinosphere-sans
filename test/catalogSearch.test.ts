import { describe, expect, it } from 'vitest';
import { performance } from 'node:perf_hooks';
import fs from 'node:fs';
import { buildRankedCatalog, clampSearchQuery, queryCatalogPage } from '$lib/server/catalogQuery';
import { foldReadingToken, searchRegionalReadingCodepoints, segmentPinyinCompound } from '$lib/server/regionalReadings';
import { isLegacyCompatGlyphId } from '$lib/constants';
import type { GroupId } from '$lib/types';

const FAKE_STROKE = [[[100, 100], [900, 900]]] as [[number, number][]];

function makeFakeBootstrap(counts: Record<string, number> = { 'U+30EDE': 2, 'U+611B': 2300, 'U+9762': 45, 'U+9EB5': 18 }) {
  const atlas: Record<string, { n: number; s: [[number, number][]] }> = {};
  for (const [id, n] of Object.entries(counts)) atlas[id] = { n, s: FAKE_STROKE };
  return {
    ok: true as const,
    stats: { totalDrawings: 5000, totalContributors: 500, uniqueDrawn: Object.keys(counts).length },
    counts,
    atlas,
    recentFeed: [],
  };
}

describe('Sinosphere catalog search: Ext B–J Unihan readings, tone-insensitive pinyin & cross-tab paste (#2793)', () => {
  const TABS: ReadonlyArray<GroupId> = ['all', 'tw', 'cn', 'kr', 'historical'];

  it.each(TABS)('finds 𰻞, 𰻝, 𰻞𰻞麵, biang, biáng, and U+30EDE on %s tab', async (tab) => {
    const boot = makeFakeBootstrap();

    // 1. Exact Ext G Traditional biáng (𰻞 U+30EDE)
    const trad = await queryCatalogPage('https://sinosphere-sans.com', { group: tab, q: '𰻞', bootstrapInput: boot });
    expect(trad.items.map((g) => g.id)).toEqual(['U+30EDE']);
    expect(trad.atlas['U+30EDE']?.n).toBe(2);

    // 2. Exact Ext G Simplified biáng (𰻝 U+30EDD)
    const simp = await queryCatalogPage('https://sinosphere-sans.com', { group: tab, q: '𰻝', bootstrapInput: boot });
    expect(simp.items.map((g) => g.id)).toEqual(['U+30EDD']);

    // 3. Multi-character paste 𰻞𰻞麵 (deduplicated, both 𰻞 & 麵 present across ALL tabs!)
    const phrase = await queryCatalogPage('https://sinosphere-sans.com', { group: tab, q: '𰻞𰻞麵', bootstrapInput: boot });
    expect(phrase.total).toBe(2);
    expect(new Set(phrase.items.map((g) => g.id))).toEqual(new Set(['U+30EDE', 'U+9EB5']));
    if (tab !== 'kr') expect(phrase.items[0].id).toBe('U+30EDE');

    // 4. Toneless pinyin "biang" finds all Unihan biang/biàng glyphs with drawn U+30EDE ranked #1
    const biang = await queryCatalogPage('https://sinosphere-sans.com', { group: tab, q: 'biang', bootstrapInput: boot });
    expect(biang.items[0]?.id).toBe('U+30EDE');
    expect(biang.items.map((g) => g.id)).toContain('U+30EDD');
    expect(biang.items.map((g) => g.id)).toContain('U+31FD7');
    expect(biang.items.map((g) => g.id)).toContain('U+32053');

    // 5. Tone-marked pinyin "biáng" (tone 2) matches tone-2 glyphs & excludes tone-4 U+32053
    const biangToned = await queryCatalogPage('https://sinosphere-sans.com', { group: tab, q: 'biáng', bootstrapInput: boot });
    expect(biangToned.items[0]?.id).toBe('U+30EDE');
    expect(biangToned.items.map((g) => g.id)).toContain('U+30EDD');
    expect(biangToned.items.map((g) => g.id)).toContain('U+31FD7');
    expect(biangToned.items.map((g) => g.id)).not.toContain('U+32053');

    // 6. Codepoint lookup U+30EDE (plus lowercase, 0x, and bare 5-digit astral hex)
    for (const token of ['U+30EDE', 'u+30ede', '0x30EDE', '30EDE']) {
      const cpRes = await queryCatalogPage('https://sinosphere-sans.com', { group: tab, q: token, bootstrapInput: boot });
      expect(cpRes.items.map((g) => g.id), `${tab}:${token}`).toEqual(['U+30EDE']);
    }
  });

  it('handles Historical sub-script pills cleanly: keeps script aliases while falling back for pasted/pinyin queries', async () => {
    const boot = makeFakeBootstrap();

    // Searching 𰻞 or biang while on Historical -> Small Seal sub-pill still resolves 𰻞!
    const onSeal = await queryCatalogPage('https://sinosphere-sans.com', { group: 'historical', script: 'seal', q: '𰻞', bootstrapInput: boot });
    expect(onSeal.items.map((g) => g.id)).toEqual(['U+30EDE']);

    const tangutOnSeal = await queryCatalogPage('https://sinosphere-sans.com', { group: 'historical', script: 'seal', q: '𗀀', bootstrapInput: boot });
    expect(tangutOnSeal.items.map((g) => g.id)).toEqual(['U+17000']);

    // Historical aliases (小篆, tangut, 女書) still browse those historical scripts!
    const sealAlias = await queryCatalogPage('https://sinosphere-sans.com', { group: 'historical', script: 'all', q: '小篆', bootstrapInput: boot });
    expect(sealAlias.items.length).toBeGreaterThan(10);
    expect(sealAlias.items[0].scriptType).toBe('seal');

    const tangutAlias = await queryCatalogPage('https://sinosphere-sans.com', { group: 'historical', script: 'all', q: 'tangut', bootstrapInput: boot });
    expect(tangutAlias.items.length).toBeGreaterThan(10);
    expect(tangutAlias.items[0].scriptType).toBe('tangut');
  });

  it('supports compound, reduplicated, spaced, numbered-tone, and mixed CJK+pinyin queries via DP segmentation', () => {
    const counts = { 'U+30EDE': 2, 'U+9762': 45, 'U+9EB5': 18 };

    expect(segmentPinyinCompound('biangbiang')).toEqual(['biang', 'biang']);
    expect(segmentPinyinCompound('biángbiángmiàn')).toEqual(['biang2', 'biang2', 'mian4']);
    expect(segmentPinyinCompound('nihao')).toEqual(['ni', 'hao']);
    expect(segmentPinyinCompound('nonexistentxyz')).toBeNull();

    for (const q of ['biangbiang', 'biángbiáng', 'biang biang', 'biang2']) {
      const hits = buildRankedCatalog('all', q, counts);
      expect(hits[0]?.id, q).toBe('U+30EDE');
      expect(hits.map((g) => g.id), q).toContain('U+30EDD');
    }

    // "biangbiangmian" and "biang biang mian" surface BOTH 𰻞 AND 面/麵 right near the top!
    for (const q of ['biangbiangmian', 'biang biang mian', 'biángbiángmiàn']) {
      const hits = buildRankedCatalog('all', q, counts).slice(0, 12).map((g) => g.id);
      expect(hits, q).toContain('U+30EDE');
      expect(hits.some((id) => id === 'U+9762' || id === 'U+9EB5'), q).toBe(true);
    }

    // Mixed Latin + Hanzi paste: "biangbiang麵" & wrapped punctuation "(U+30EDE)" / "biang?"
    const mixed = buildRankedCatalog('all', 'biangbiang麵', counts);
    expect(mixed[0]?.id).toBe('U+9EB5');
    expect(mixed.slice(1, 5).map((g) => g.id)).toContain('U+30EDE');
    expect(buildRankedCatalog('all', '(U+30EDE)', counts).map((g) => g.id)).toEqual(['U+30EDE']);
    expect(buildRankedCatalog('all', 'biang?', counts)[0]?.id).toBe('U+30EDE');

    // Tone-4 specific query "biàng" / "biang4"
    expect(buildRankedCatalog('all', 'biàng', counts).map((g) => g.id)).toEqual(['U+32053']);
    expect(buildRankedCatalog('all', 'biang4', counts).map((g) => g.id)).toEqual(['U+32053']);
  });

  it('fixes tone-insensitive core & Unihan search (mian, ai, shan, long, lv/lü, JP/KR/HK) and ranks exact readings above incidental substrings', () => {
    const counts = { 'U+611B': 2300, 'U+5FC5': 1500, 'U+5C71': 1400, 'U+7231': 800, 'U+9762': 45, 'U+9EB5': 18, 'U+9F8D': 500, 'U+9F99': 400 };

    // "mian" previously returned 0 results! Now returns 面, 麵, etc.
    const mian = buildRankedCatalog('all', 'mian', counts).slice(0, 15).map((g) => g.char);
    expect(mian).toContain('面');
    expect(mian).toContain('麵');

    // "ai" returns BOTH 愛 and Simplified 爱 above incidental substrings (必 "certain", 山 "mountain")
    const ai = buildRankedCatalog('all', 'ai', counts);
    const idxAiSimp = ai.findIndex((g) => g.char === '爱');
    const idxBi = ai.findIndex((g) => g.char === '必');
    expect(ai[0]?.char).toBe('愛');
    expect(idxAiSimp).toBeGreaterThan(-1);
    expect(idxAiSimp).toBeLessThan(15);
    if (idxBi !== -1) expect(idxAiSimp).toBeLessThan(idxBi);

    // Tab filtering stays respected when in-tab hits exist (CN "ai" keeps 爱 and excludes TW/HK/JP-only 愛)
    const cnAi = buildRankedCatalog('cn', 'ai', counts).map((g) => g.char);
    expect(cnAi).toContain('爱');
    expect(cnAi).not.toContain('愛');

    // Exact cross-tab paste still finds 愛 even on CN tab
    expect(buildRankedCatalog('cn', '愛', counts).map((g) => g.char)).toEqual(['愛']);

    // Tone-insensitive core readings: shan -> 山, long -> 龍/龙/長, lv/lǜ -> 綠/绿, JP yama -> 山, KR myeon -> 면/面/麵, HK oi3 -> 愛
    expect(buildRankedCatalog('all', 'shan', counts).slice(0, 10).map((g) => g.char)).toContain('山');
    expect(buildRankedCatalog('all', 'long', counts).slice(0, 10).map((g) => g.char)).toEqual(expect.arrayContaining(['龍', '龙']));
    expect(buildRankedCatalog('all', 'lv', counts).slice(0, 20).map((g) => g.char)).toEqual(expect.arrayContaining(['绿', '綠']));
    expect(buildRankedCatalog('all', 'lǜ', counts).slice(0, 20).map((g) => g.char)).toEqual(expect.arrayContaining(['绿', '綠']));
    expect(buildRankedCatalog('jp', 'yama', counts).slice(0, 10).map((g) => g.char)).toContain('山');
    expect(buildRankedCatalog('kr', 'myeon', counts).slice(0, 15).map((g) => g.char)).toEqual(expect.arrayContaining(['면', '面', '麵']));
    expect(buildRankedCatalog('hk', 'oi3', counts).slice(0, 10).map((g) => g.char)).toContain('愛');
    expect(buildRankedCatalog('all', 'love', counts).slice(0, 5).map((g) => g.char)).toEqual(expect.arrayContaining(['愛', '爱']));

    // Never leaks decomposing legacy compatibility aliases into reading searches
    const regWu = searchRegionalReadingCodepoints('wu').exact;
    for (const cp of regWu) {
      expect(isLegacyCompatGlyphId('U+' + cp.toString(16).toUpperCase().padStart(4, '0'))).toBe(false);
    }

    // Gibberish returns 0 results cleanly on all tabs
    for (const tab of ['all', 'cn', 'kr'] as const) {
      expect(buildRankedCatalog(tab, 'zzzzzz', counts)).toEqual([]);
    }
  });

  it('safely clamps surrogate-pair queries, keeps warm search <5ms, and protects mobile IME/autocorrect in SpecimenHero', () => {
    // 63 ASCII chars + astral 𰻞 (2 UTF-16 code units -> raw .slice(0, 64) would split surrogate pair!)
    const longQuery = 'a'.repeat(63) + '𰻞' + '麵';
    const clamped = clampSearchQuery(longQuery, 64);
    expect(Array.from(clamped).length).toBe(64);
    expect(clamped.endsWith('𰻞')).toBe(true);
    expect(foldReadingToken('biáng')).toEqual({ plain: 'biang', tone: 2, vForm: '' });

    // Warm search performance budget (<5ms per query)
    buildRankedCatalog('all', 'biang', {});
    const t0 = performance.now();
    for (const q of ['biang', 'biáng', '𰻞', '𰻞𰻞麵', 'mian', 'biangbiangmian', 'U+30EDE']) {
      buildRankedCatalog('all', q, { 'U+30EDE': 2 });
    }
    expect(performance.now() - t0).toBeLessThan(20);

    // SpecimenHero search input protects CJK IME commits and disables mobile autocorrect on pinyin
    const heroSrc = fs.readFileSync(new URL('../src/lib/components/SpecimenHero.svelte', import.meta.url), 'utf8');
    expect(heroSrc).toContain('oncompositionend');
    expect(heroSrc).toContain('autocorrect="off"');
    expect(heroSrc).toContain('autocapitalize="off"');
    expect(heroSrc).toContain('enterkeyhint="search"');
  });
});
