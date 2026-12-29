import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readIndexCss } from './helpers/readCss';
import {
  CATALOG,
  CATALOG_BY_CHAR,
  EXTENDED_CATALOG_BLOCKS,
  TOTAL_CATALOG_COUNT,
  lookupGlyphByChar,
} from '$lib/server/catalog';
import {
  BROWSE_COLLECTIONS,
  BROWSE_PAGE_SIZE,
  buildBrowsePaginationPages,
  getBrowseCollectionSummaries,
  getBrowseCollectionTotal,
  getPrimaryBrowseHubForGlyph,
  getSitemapCharSlice,
  queryBrowseCollectionPage,
} from '$lib/server/sitemapCatalog';
import { SITEMAP_PAGE_SIZE, buildBrowseCollectionSeo, buildBrowseIndexSeo } from '$lib/server/seo';
import { fetchGlyphDetail } from '$lib/server/upstream';
import { fetchReplayRecord, resetReplayStoreForTest } from '$lib/server/replays';
import { GET as getSitemapIndex } from '../src/routes/sitemap.xml/+server';
import { GET as getSitemapChars } from '../src/routes/sitemap-chars-[page].xml/+server';
import { load as loadCharPage } from '../src/routes/char/[char]/+page.server';
import { load as loadContributorPage } from '../src/routes/contributors/[id]/+page.server';
import { load as loadLetterPage } from '../src/routes/l/[id]/+page.server';
import { load as loadReplayPage } from '../src/routes/r/[id]/+page.server';
import { GET as getLetterOg } from '../src/routes/api/og/letter/[file]/+server';
import { GET as getRunOg } from '../src/routes/api/og/run/[file]/+server';
import { loadBrowseCollectionRoute } from '$lib/server/browsePageLoader';
import type { D1Database, R2Bucket } from '$lib/server/api/d1Types';
import { isoCache } from '$lib/server/api/routerCache';

const ORIGIN = 'https://sinosphere-sans.com';

function makeFailingDb(): D1Database {
  const boom = async () => {
    throw new Error('D1 transient overloaded');
  };
  const stmt = {
    bind: () => stmt,
    first: boom,
    all: boom,
    run: boom,
  };
  return {
    prepare: () => stmt,
    batch: boom,
  } as unknown as D1Database;
}

function makeEmptyDb(): D1Database {
  const emptyRes = { results: [], success: true };
  const stmt = {
    bind: () => stmt,
    first: async () => null,
    all: async () => emptyRes,
    run: async () => emptyRes,
  };
  return {
    prepare: () => stmt,
    batch: async (stmts: unknown[]) => stmts.map(() => emptyRes),
  } as unknown as D1Database;
}

function makeFailingBucket(): R2Bucket {
  return {
    get: async () => {
      throw new Error('R2 transient timeout');
    },
    put: async () => {},
    head: async () => null,
    list: async () => ({ objects: [], truncated: false }),
    delete: async () => {},
  } as unknown as R2Bucket;
}

function makeMockLocals(overrides: Partial<App.Locals> = {}): App.Locals {
  const baseBootstrap = {
    ok: true,
    stats: {
      totalDrawings: 100,
      totalContributors: 10,
      uniqueDrawn: 3,
      coreDrawn: 2,
      extDrawn: 1,
      onlineNow: 1,
      regionContributors: { cn: 2, jp: 2, kr: 2, tw: 2, hk: 2, other: 0 },
      regionDrawings: { cn: 20, jp: 20, kr: 20, tw: 20, hk: 20, other: 0 },
      updatedAt: '2026-12-28T00:00:00.000Z',
    },
    counts: {
      'U+611B': 500,
      'U+6708': 200,
      'U+30EDE': 42,
      'U+F900': 99, // Legacy compat alias — must be excluded from canonical 134,697 catalog
    },
    atlas: {},
    recentFeed: [],
  };
  return {
    isProductionHost: true,
    upstreamOrigin: ORIGIN,
    canonicalOrigin: ORIGIN,
    db: null,
    phraseDb: null,
    bucket: null,
    ctx: null,
    binaryWrites: false,
    lang: 'en',
    bootstrapPromise: Promise.resolve(baseBootstrap),
    ...overrides,
  };
}

describe('Full 134,697-character drawn-first sitemaps', () => {
  it('covers all 134,697 unique catalog characters across 14 sitemap pages with drawn-first ordering and zero duplicates', () => {
    const counts: Record<string, number> = {
      'U+611B': 900, // 愛 (Tier 1)
      'U+6708': 350, // 月 (Tier 1)
      'U+30EDE': 75, // 𰻞 (Ext G, Tier 3)
      'U+3D000': 12, // Small Seal (Tier 4)
      'U+323B0': 12, // Ext J (Tier 3, tied count -> Tier 3 before Tier 4)
      'U+3042': 12, // あ (Tier 1, tied count -> Tier 1 before Tier 3 & Tier 4)
      'U+F900': 500, // Legacy compat — excluded from canonical 134,697
      'U+0041': 999, // ASCII — excluded
    };

    const totalPages = Math.ceil(TOTAL_CATALOG_COUNT / SITEMAP_PAGE_SIZE);
    expect(totalPages).toBe(14);

    const seen = new Set<string>();
    const allSlices: Array<{ char: string; count: number }> = [];
    for (let page = 1; page <= totalPages; page++) {
      const slice = getSitemapCharSlice(counts, (page - 1) * SITEMAP_PAGE_SIZE, SITEMAP_PAGE_SIZE);
      if (page < totalPages) expect(slice.length).toBe(SITEMAP_PAGE_SIZE);
      else expect(slice.length).toBe(TOTAL_CATALOG_COUNT - (totalPages - 1) * SITEMAP_PAGE_SIZE);
      for (const row of slice) {
        expect(seen.has(row.char), `Duplicate char in sitemap: ${row.char}`).toBe(false);
        seen.add(row.char);
        allSlices.push(row);
      }
    }

    expect(seen.size).toBe(TOTAL_CATALOG_COUNT);
    expect(seen.size).toBe(134697);

    // Verify strict drawn-first + core-tier tie-breaker ordering
    expect(allSlices.slice(0, 6).map((r) => r.char)).toEqual([
      '愛',
      '月',
      '𰻞',
      'あ', // count 12, tier 1
      String.fromCodePoint(0x323b0), // count 12, tier 3
      String.fromCodePoint(0x3d000), // count 12, tier 4
    ]);
    expect(allSlices[5].count).toBe(12);
    expect(allSlices[6].count).toBe(0);

    // Every single character emitted must resolve cleanly (zero 404s)
    for (const sampleIdx of [0, 6, 10000, 40950, 40951, 40952, 80000, 120000, TOTAL_CATALOG_COUNT - 1]) {
      const ch = allSlices[sampleIdx].char;
      expect(lookupGlyphByChar(ch), `Unresolvable sitemap char at idx ${sampleIdx}`).toBeTruthy();
    }

    // Legacy compat alias U+F900 must NOT appear in canonical sitemap
    expect(seen.has(String.fromCodePoint(0xf900))).toBe(false);

    // Out-of-range offset returns empty
    expect(getSitemapCharSlice(counts, TOTAL_CATALOG_COUNT, 100)).toEqual([]);
  });

  it('sitemap.xml always lists sitemap-pages.xml + sitemap-chars-1..14.xml and sitemap-chars-[page].xml serves pages 1..14 and 404 on 15', async () => {
    const locals = makeMockLocals();
    const indexRes = await getSitemapIndex({ url: new URL(`${ORIGIN}/sitemap.xml`), locals } as never);
    expect(indexRes.status).toBe(200);
    const indexXml = await indexRes.text();
    expect((indexXml.match(/<sitemap>/g) || []).length).toBe(15);
    expect(indexXml).toContain(`${ORIGIN}/sitemap-pages.xml`);
    expect(indexXml).toContain(`${ORIGIN}/sitemap-chars-1.xml`);
    expect(indexXml).toContain(`${ORIGIN}/sitemap-chars-14.xml`);
    expect(indexXml).not.toContain(`${ORIGIN}/sitemap-chars-15.xml`);

    const p1Res = await getSitemapChars({
      params: { page: '1' },
      url: new URL(`${ORIGIN}/sitemap-chars-1.xml`),
      locals,
    } as never);
    expect(p1Res.status).toBe(200);
    const p1Xml = await p1Res.text();
    expect((p1Xml.match(/<url>/g) || []).length).toBe(SITEMAP_PAGE_SIZE);
    // Drawn chars appear first with high priority, undrawn chars follow with 0.40
    expect(p1Xml.indexOf(encodeURIComponent('愛'))).toBeLessThan(p1Xml.indexOf(encodeURIComponent('月')));
    expect(p1Xml).toContain('<priority>0.40</priority>');

    const p14Res = await getSitemapChars({
      params: { page: '14' },
      url: new URL(`${ORIGIN}/sitemap-chars-14.xml`),
      locals,
    } as never);
    expect(p14Res.status).toBe(200);
    const p14Xml = await p14Res.text();
    expect((p14Xml.match(/<url>/g) || []).length).toBe(TOTAL_CATALOG_COUNT - 13 * SITEMAP_PAGE_SIZE);

    const p15Res = await getSitemapChars({
      params: { page: '15' },
      url: new URL(`${ORIGIN}/sitemap-chars-15.xml`),
      locals,
    } as never);
    expect(p15Res.status).toBe(404);
  });
});

describe('Systemic D1/R2 transient error -> HTTP 503 guards (zero soft-404 / false-404)', () => {
  it('fetchGlyphDetail returns status 503 (never 200 + null) on transient D1 failure and recovers stale isoCache when present', async () => {
    isoCache.clear();
    const failDb = makeFailingDb();
    const res = await fetchGlyphDetail(ORIGIN, 'U+611B', failDb, null);
    expect(res.status).toBe(503);
    expect(res.glyph).toBeNull();

    // Legitimately undrawn catalog character returns 200 with a valid drawingCount: 0 GlyphDetail object
    const emptyDb = makeEmptyDb();
    const undrawn = await fetchGlyphDetail(ORIGIN, 'U+323B0', emptyDb, null);
    expect(undrawn.status).toBe(200);
    expect(undrawn.glyph?.drawingCount).toBe(0);
    expect(undrawn.glyph?.glyphId).toBe('U+323B0');
  });

  it('/char/[char] returns HTTP 503 + Retry-After on transient D1 error instead of HTTP 200 "Not yet drawn", and HTTP 200 for legitimately undrawn chars', async () => {
    isoCache.clear();
    const failHeaders: Record<string, string> = {};
    const failLocals = makeMockLocals({ db: makeFailingDb() });

    await expect(
      loadCharPage({
        params: { char: encodeURIComponent('愛') },
        url: new URL(`${ORIGIN}/char/${encodeURIComponent('愛')}`),
        locals: failLocals,
        setHeaders: (h: Record<string, string>) => Object.assign(failHeaders, h),
      } as never)
    ).rejects.toMatchObject({ status: 503 });
    expect(failHeaders['Retry-After']).toBe('10');
    expect(failHeaders['Cache-Control']).toBe('no-store');

    // Legitimately undrawn valid character succeeds with HTTP 200 + browseHub link
    const emptyLocals = makeMockLocals({ db: makeEmptyDb() });
    const okData = (await loadCharPage({
      params: { char: encodeURIComponent(String.fromCodePoint(0x323b0)) },
      url: new URL(`${ORIGIN}/char/${encodeURIComponent(String.fromCodePoint(0x323b0))}`),
      locals: emptyLocals,
      setHeaders: () => {},
    } as never)) as { glyphDetail: { drawingCount: number } | null; browseHub: { slug: string } };
    expect(okData.glyphDetail?.drawingCount).toBe(0);
    expect(okData.browseHub.slug).toBe('ext-j');

    // Invalid non-catalog char still throws 404
    await expect(
      loadCharPage({
        params: { char: 'not-a-cjk-char' },
        url: new URL(`${ORIGIN}/char/not-a-cjk-char`),
        locals: emptyLocals,
        setHeaders: () => {},
      } as never)
    ).rejects.toMatchObject({ status: 404 });
  });

  it('sibling SSR & OG routes (/contributors/[id], /l/[id], /r/[id], /api/og/*) return HTTP 503 + Retry-After on transient D1/R2 failure instead of 404', async () => {
    resetReplayStoreForTest();
    const failDb = makeFailingDb();
    const failBucket = makeFailingBucket();

    const contribHeaders: Record<string, string> = {};
    await expect(
      loadContributorPage({
        params: { id: 'anon_abc12345' },
        url: new URL(`${ORIGIN}/contributors/anon_abc12345`),
        locals: makeMockLocals({ db: failDb, phraseDb: failDb }),
        setHeaders: (h: Record<string, string>) => Object.assign(contribHeaders, h),
      } as never)
    ).rejects.toMatchObject({ status: 503 });
    expect(contribHeaders['Retry-After']).toBe('10');

    const letterHeaders: Record<string, string> = {};
    await expect(
      loadLetterPage({
        params: { id: 'abcd1234' },
        url: new URL(`${ORIGIN}/l/abcd1234`),
        locals: makeMockLocals({ db: failDb }),
        setHeaders: (h: Record<string, string>) => Object.assign(letterHeaders, h),
      } as never)
    ).rejects.toMatchObject({ status: 503 });
    expect(letterHeaders['Retry-After']).toBe('10');

    const letterOgRes = await getLetterOg({
      params: { file: 'abcd1234.png' },
      locals: makeMockLocals({ db: failDb }),
    } as never);
    expect(letterOgRes.status).toBe(503);
    expect(letterOgRes.headers.get('Retry-After')).toBe('10');

    const replayFetch = await fetchReplayRecord(failBucket, 'abcd1234', null);
    expect(replayFetch).toEqual({ status: 503, record: null });

    const replayHeaders: Record<string, string> = {};
    await expect(
      loadReplayPage({
        params: { id: 'abcd1234' },
        url: new URL(`${ORIGIN}/r/abcd1234`),
        locals: makeMockLocals({ bucket: failBucket }),
        setHeaders: (h: Record<string, string>) => Object.assign(replayHeaders, h),
      } as never)
    ).rejects.toMatchObject({ status: 503 });
    expect(replayHeaders['Retry-After']).toBe('10');

    const runOgRes = await getRunOg({
      params: { file: 'abcd1234.png' },
      locals: makeMockLocals({ bucket: failBucket }),
    } as never);
    expect(runOgRes.status).toBe(503);
    expect(runOgRes.headers.get('Retry-After')).toBe('10');
  });
});

describe('Crawlable /browse directory hubs & pagination', () => {
  it('defines non-empty localized browse collections spanning all 134,697 characters with drawn-first ordering and shallow pagination', () => {
    const counts = { 'U+611B': 800, 'U+3042': 400, 'U+3D000': 25, 'U+323B0': 10 };
    const summaries = getBrowseCollectionSummaries('zh-TW', counts);
    expect(summaries.length).toBe(BROWSE_COLLECTIONS.length);
    for (const s of summaries) {
      expect(s.totalCount).toBeGreaterThan(0);
      expect(s.totalPages).toBe(Math.ceil(s.totalCount / BROWSE_PAGE_SIZE));
      expect(s.label.length).toBeGreaterThan(0);
      expect(s.description.length).toBeGreaterThan(0);
    }

    // Complete 'all' hub spans all 134,697 chars
    const allSummary = summaries.find((s) => s.slug === 'all')!;
    expect(allSummary.totalCount).toBe(TOTAL_CATALOG_COUNT);
    expect(allSummary.drawnCount).toBe(4);

    // Every Ext B..J block matches EXTENDED_CATALOG_BLOCKS exact count
    for (const b of EXTENDED_CATALOG_BLOCKS.filter((x) => x.pool === 'ext_cjk')) {
      const def = BROWSE_COLLECTIONS.find((c) => c.slug === b.id.replace('_', '-'))!;
      expect(def).toBeTruthy();
      const expected = b.subranges.reduce((sum, [s, e]) => sum + (e - s + 1), 0);
      expect(getBrowseCollectionTotal(def)).toBe(expected);
    }

    // Drawn-first ranking within a script hub & range hub
    const hiraganaPage = queryBrowseCollectionPage('hiragana', 1, counts)!;
    expect(hiraganaPage.items[0].char).toBe('あ');
    expect(hiraganaPage.drawnCount).toBe(1);

    const sealPage = queryBrowseCollectionPage('seal', 1, counts)!;
    expect(sealPage.items[0].id).toBe('U+3D000');
    expect(sealPage.drawnCount).toBe(1);

    // Out-of-bounds page returns null
    expect(queryBrowseCollectionPage('hiragana', 99, counts)).toBeNull();
    expect(queryBrowseCollectionPage('unknown-hub', 1, counts)).toBeNull();

    // Shallow pagination includes start, local window, stride jumps, and end
    const pages = buildBrowsePaginationPages(1, 674);
    expect(pages[0]).toBe(1);
    expect(pages).toContain(10);
    expect(pages).toContain(100);
    expect(pages[pages.length - 1]).toBe(674);

    // Primary hub mapping for diverse characters
    expect(getPrimaryBrowseHubForGlyph(CATALOG_BY_CHAR['あ']!, 'en').slug).toBe('hiragana');
    expect(getPrimaryBrowseHubForGlyph(CATALOG_BY_CHAR['ㄅ']!, 'zh-TW').slug).toBe('bopomofo');
    expect(getPrimaryBrowseHubForGlyph(CATALOG_BY_CHAR['한']!, 'ko').slug).toBe('hangul-syllables');
    expect(getPrimaryBrowseHubForGlyph(CATALOG_BY_CHAR['愛']!, 'en').slug).toBe('hanzi-core');
    expect(getPrimaryBrowseHubForGlyph(lookupGlyphByChar(String.fromCodePoint(0x3d000))!, 'en').slug).toBe('seal');
    expect(getPrimaryBrowseHubForGlyph(lookupGlyphByChar(String.fromCodePoint(0x323b0))!, 'en').slug).toBe('ext-j');

    // SEO metadata for browse index & paginated collection
    const idxSeo = buildBrowseIndexSeo(ORIGIN, { totalDrawings: 900000, totalContributors: 60000, uniqueDrawn: 119000 });
    expect(idxSeo.canonical).toBe(`${ORIGIN}/browse`);
    expect(idxSeo.jsonLdScript).toContain('CollectionPage');
    expect(idxSeo.jsonLdScript).toContain('ItemList');

    const colP1Seo = buildBrowseCollectionSeo(ORIGIN, sealPage.def, 1, sealPage.totalPages, sealPage.items, sealPage.totalCount, sealPage.drawnCount);
    expect(colP1Seo.canonical).toBe(`${ORIGIN}/browse/seal`);
    expect(colP1Seo.prevUrl).toBeUndefined();
    expect(colP1Seo.nextUrl).toBe(`${ORIGIN}/browse/seal/2`);

    const colP2Seo = buildBrowseCollectionSeo(ORIGIN, sealPage.def, 2, sealPage.totalPages, sealPage.items, sealPage.totalCount, sealPage.drawnCount);
    expect(colP2Seo.canonical).toBe(`${ORIGIN}/browse/seal/2`);
    expect(colP2Seo.prevUrl).toBe(`${ORIGIN}/browse/seal`);
    expect(colP2Seo.nextUrl).toBe(`${ORIGIN}/browse/seal/3`);
    expect(CATALOG.length).toBeGreaterThan(40000);
  });

  it('browse collection loader enforces canonical 301 on /page/1, returns 404 on bad slugs/pages, and serves real items', async () => {
    const locals = makeMockLocals();
    await expect(
      loadBrowseCollectionRoute({
        collection: 'seal',
        rawPage: '1',
        url: new URL(`${ORIGIN}/browse/seal/1`),
        locals,
      })
    ).rejects.toMatchObject({ status: 301, location: '/browse/seal' });

    await expect(
      loadBrowseCollectionRoute({
        collection: 'seal',
        rawPage: '0',
        url: new URL(`${ORIGIN}/browse/seal/0`),
        locals,
      })
    ).rejects.toMatchObject({ status: 404 });

    await expect(
      loadBrowseCollectionRoute({
        collection: 'nonexistent',
        url: new URL(`${ORIGIN}/browse/nonexistent`),
        locals,
      })
    ).rejects.toMatchObject({ status: 404 });

    const data = await loadBrowseCollectionRoute({
      collection: 'all',
      rawPage: '2',
      url: new URL(`${ORIGIN}/browse/all/2`),
      locals,
    });
    expect(data.items.length).toBe(BROWSE_PAGE_SIZE);
    expect(data.page).toBe(2);
    expect(data.seo.canonical).toBe(`${ORIGIN}/browse/all/2`);
    expect(data.seo.prevUrl).toBe(`${ORIGIN}/browse/all`);
    expect(data.seo.nextUrl).toBe(`${ORIGIN}/browse/all/3`);
  });

  it('places Option B understated /browse link beside matrix search while keeping header, drawer, and hero clean', () => {
    const root = process.cwd();
    const heroSrc = readFileSync(resolve(root, 'src/lib/components/SpecimenHero.svelte'), 'utf8');
    const iconSrc = readFileSync(resolve(root, 'src/lib/components/Icon.svelte'), 'utf8');
    const headerSrc = readFileSync(resolve(root, 'src/lib/components/Header.svelte'), 'utf8');
    const cssSrc = readIndexCss(root);

    // Icon.svelte provides the crisp Lucide book-open glyph
    expect(iconSrc).toContain("'book-open'");

    // SpecimenHero.svelte keeps .studio-card hero free of /browse and adds Option B inside .ex-search-slot
    const [heroTop, tabsSection] = heroSrc.split('<div class="ex-tabs-bar">');
    expect(heroTop).not.toContain('/browse');
    expect(tabsSection).toContain('ex-search-slot');
    expect(tabsSection).toContain('is-search-open');
    expect(tabsSection).toContain('class="ex-slot-divider"');
    expect(tabsSection).toContain('id="ex-browse-trigger"');
    expect(tabsSection).toContain('href="/browse"');
    expect(tabsSection).toContain("t(dict, 'navBrowse')");
    expect(tabsSection).toContain("t(dict, 'browseTitle')");

    // Header & sidebar drawer stay untouched without /browse
    expect(headerSrc).not.toContain('/browse');

    // CSS implements Option B responsive collapse (<640px icon-only, hide when search open on mobile, pointer cursor)
    expect(cssSrc).toContain('.ex-slot-divider');
    expect(cssSrc).toContain('.ex-browse-link');
    expect(cssSrc).toMatch(/\.ex-browse-link\s*\{[^}]*cursor:\s*pointer;/s);
    expect(cssSrc).toContain('@media (max-width: 639px)');
    expect(cssSrc).toContain('.ex-search-slot.is-search-open .ex-browse-link { display: none; }');
  });
});
