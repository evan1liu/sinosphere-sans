import { formatCount } from '$lib/utils/formatNumber';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CATALOG_BY_CHAR, CATALOG_BY_ID, TOTAL_CATALOG_COUNT } from '$lib/server/catalog';
import { getRegionalReadings } from '$lib/server/regionalReadings';
import {
  DEFAULT_OG_IMAGE_HEIGHT,
  DEFAULT_OG_IMAGE_PATH,
  DEFAULT_OG_IMAGE_WIDTH,
  DONATIONS_OG_IMAGE_HEIGHT,
  DONATIONS_OG_IMAGE_PATH,
  DONATIONS_OG_IMAGE_WIDTH,
  SITEMAP_PAGE_SIZE,
  buildCharSeo,
  buildCharSitemapXml,
  buildContributorSeo,
  buildCoreSitemapXml,
  buildHomeSeo,
  buildLetterSeo,
  buildReplaySeo,
  buildLlmsTxt,
  buildRobotsTxt,
  buildSitemapIndexXml,
  buildStaticPageSeo,
} from '$lib/server/seo';
import { handle } from '../src/hooks.server';

const ORIGIN = 'https://sinosphere-sans.com';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseJpegInfo(buf: Buffer): { width: number; height: number; markers: number[] } {
  expect(buf[0]).toBe(0xff);
  expect(buf[1]).toBe(0xd8);
  expect(buf[2]).toBe(0xff);
  const markers: number[] = [];
  let width = 0;
  let height = 0;
  let i = 2;
  while (i < buf.length) {
    while (i < buf.length && buf[i] === 0xff) i++;
    if (i >= buf.length) break;
    const marker = buf[i++];
    markers.push(marker);
    if (marker === 0xd9 || marker === 0xda) break;
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
    const len = buf.readUInt16BE(i);
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      height = buf.readUInt16BE(i + 3);
      width = buf.readUInt16BE(i + 5);
    }
    i += len;
  }
  return { width, height, markers };
}

function parsePngInfo(buf: Buffer): { width: number; height: number; chunks: string[] } {
  expect(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
  const chunks: string[] = [];
  let width = 0;
  let height = 0;
  let i = 8;
  while (i + 12 <= buf.length) {
    const len = buf.readUInt32BE(i);
    const type = buf.subarray(i + 4, i + 8).toString('ascii');
    chunks.push(type);
    if (type === 'IHDR') {
      width = buf.readUInt32BE(i + 8);
      height = buf.readUInt32BE(i + 12);
    }
    i += 12 + len;
    if (type === 'IEND') break;
  }
  return { width, height, chunks };
}

function parseJsonLd(scriptHtml: string) {
  const m = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/i.exec(scriptHtml);
  expect(m).toBeTruthy();
  return JSON.parse(m![1]);
}

function runHandle(rawUrl: string, method = 'GET') {
  const url = new URL(rawUrl);
  const request = new Request(url, { method });
  const locals = {} as App.Locals;
  return handle({
    event: {
      url,
      request,
      locals,
      cookies: { get: () => undefined } as never,
      platform: undefined,
    } as never,
    resolve: async () => new Response('<html><body>ok</body></html>', { headers: { 'Content-Type': 'text/html' } }),
  });
}

describe('SEO builders, sitemaps, llms.txt & hooks.server.ts 301/noindex rules', () => {
  it('builds robots.txt, llms.txt, sitemap index, core sitemap, and char sitemap accurately', () => {
    const robots = buildRobotsTxt(`${ORIGIN}/`);
    for (const bot of ['Googlebot', 'Bingbot', 'Yeti', 'Baiduspider', 'OAI-SearchBot', 'ChatGPT-User', 'PerplexityBot', 'Claude-SearchBot', 'ClaudeBot', 'Applebot']) {
      expect(robots).toContain(`User-agent: ${bot}`);
    }
    expect(robots).toContain('Disallow: /api/admin/');
    expect(robots).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`);
    expect(robots).toContain(`${ORIGIN}/llms.txt`);
    expect(robots).not.toContain('com//sitemap');

    const llms = buildLlmsTxt(ORIGIN, { totalDrawings: 12345, totalContributors: 678, uniqueDrawn: 910 });
    expect(llms).toContain('1,2345');
    expect(llms).toContain('678');
    expect(llms).toContain(`910 / ${formatCount(TOTAL_CATALOG_COUNT)}`);
    expect(llms).toContain('MIT License');
    expect(llms).toContain('CC0 1.0 Public Domain');
    expect(llms).not.toContain('/#');
    expect(llms).not.toContain('/?char=');

    expect(SITEMAP_PAGE_SIZE).toBe(10000);
    expect((buildSitemapIndexXml(ORIGIN, 36504).match(/<sitemap>/g) || []).length).toBe(5);
    expect((buildSitemapIndexXml(ORIGIN, 0).match(/<sitemap>/g) || []).length).toBe(1);
    expect((buildSitemapIndexXml(ORIGIN, TOTAL_CATALOG_COUNT).match(/<sitemap>/g) || []).length).toBe(15);

    const core = buildCoreSitemapXml(ORIGIN);
    expect((core.match(/<url>/g) || []).length).toBeGreaterThanOrEqual(30);
    for (const p of ['/', '/browse', '/play', '/contributors', '/about', '/donations', '/browse/all', '/browse/cn', '/browse/hiragana', '/browse/ext-j', '/browse/seal']) {
      expect(core).toContain(`<loc>${ORIGIN}${p}</loc>`);
    }
    expect(core).not.toContain(`<loc>${ORIGIN}/my-font</loc>`);
    expect(core).not.toContain(`<loc>${ORIGIN}/history</loc>`);
    expect(core).not.toContain(`<loc>${ORIGIN}/letter</loc>`);
    expect(core).not.toContain('#');

    const stagingCore = buildCoreSitemapXml(ORIGIN, { includeMyFont: true });
    expect(stagingCore).toContain(`<loc>${ORIGIN}/my-font</loc>`);

    const charXml = buildCharSitemapXml(ORIGIN, [
      { char: '月', count: 135, lastmod: '2026-12-24' },
      { char: '보', count: 42, lastmod: '2026-12-23' },
      { char: '𰻞', count: 3, lastmod: '2026-12-22' },
      { char: '𲎰', count: 0 },
    ]);
    expect(charXml).toContain(`<loc>${ORIGIN}/char/${encodeURIComponent('月')}</loc>`);
    expect(charXml).toContain(`<loc>${ORIGIN}/char/${encodeURIComponent('𰻞')}</loc>`);
    expect(charXml).toContain(`<loc>${ORIGIN}/char/${encodeURIComponent('𲎰')}</loc>`);
    expect(charXml).toContain('<lastmod>2026-12-24</lastmod>');
    expect(charXml).toContain('<priority>0.40</priority>');
    expect(charXml).toContain('<changefreq>monthly</changefreq>');
  });

  it('emits structured JSON-LD & canonical metadata for Home, Char, Letter, Static Pages, and Contributor', () => {
    const home = buildHomeSeo(ORIGIN, { totalDrawings: 25000, totalContributors: 1400, uniqueDrawn: 3200 });
    expect(home.canonical).toBe(`${ORIGIN}/`);
    expect(home.description).toContain('2,5000 drawings');
    const homeLd = parseJsonLd(home.jsonLdScript);
    const appNode = homeLd['@graph'].find((n: { '@type': string }) => n['@type'] === 'WebApplication');
    const datasetNode = homeLd['@graph'].find((n: { '@type': string }) => n['@type'] === 'Dataset');
    expect(appNode?.inLanguage).toEqual(['en', 'zh-CN', 'ja', 'ko', 'zh-TW', 'zh-HK']);
    expect(datasetNode).toBeTruthy();
    expect(datasetNode.inLanguage).toEqual(['en', 'zh-CN', 'ja', 'ko', 'zh-TW', 'zh-HK']);
    expect(datasetNode.creator).toEqual({
      '@type': 'Person',
      name: 'Evan Liu',
      url: 'https://github.com/evan1liu',
      sameAs: ['https://github.com/evan1liu', 'https://x.com/evan123liu'],
    });
    expect(datasetNode.distribution?.map((d: { encodingFormat: string }) => d.encodingFormat)).toEqual([
      'font/ttf',
      'application/json',
    ]);

    const ji = CATALOG_BY_ID['U+4EBD']!;
    const jiReadings = getRegionalReadings(ji);
    const jiSeo = buildCharSeo(ORIGIN, ji, {
      glyphId: 'U+4EBD', char: '亽', drawingCount: 14, strokeCount: 3, meanStrokes: [], consensusOrder: [0, 1, 2], dominantShare: 86, orderVariants: {}, orderTimeline: [],
    }, jiReadings);
    expect(jiSeo.canonical).toBe(`${ORIGIN}/char/${encodeURIComponent('亽')}`);
    expect(jiSeo.description).toContain('la');
    expect(jiSeo.description).toContain('zaap6');

    const biang = CATALOG_BY_CHAR['𰻞']!;
    const biangSeo = buildCharSeo(ORIGIN, biang, null, getRegionalReadings(biang));
    expect(biangSeo.canonical).toBe(`${ORIGIN}/char/${encodeURIComponent('𰻞')}`);
    expect(parseJsonLd(biangSeo.jsonLdScript)['@graph'][0].termCode).toBe('U+30EDE');

    const letterSeo = buildLetterSeo(ORIGIN, 'ab12cd34', { text: '平安喜樂', to: 'Mina', from: 'Evan', paper: 'washi', ink: 'sumi', dir: 'h', seal: 'gong' });
    expect(letterSeo.canonical).toBe(`${ORIGIN}/l/ab12cd34`);
    expect(letterSeo.title).toContain('Mina');

    for (const [p, titleFrag] of [['/letter', 'Write a Letter'], ['/history', 'Recent Drawing History'], ['/contributors', 'Top Contributors'], ['/about', 'About & Method'], ['/donations', 'Support & Donations']] as const) {
      const s = buildStaticPageSeo(ORIGIN, p, { totalDrawings: 500, totalContributors: 40, uniqueDrawn: 120 });
      expect(s.canonical).toBe(`${ORIGIN}${p}`);
      expect(s.title).toContain(titleFrag);
      expect(parseJsonLd(s.jsonLdScript).url).toBe(`${ORIGIN}${p}`);
    }
    expect(buildStaticPageSeo(ORIGIN, '/donations', null).description).toContain('solo college student');

    const cSeo = buildContributorSeo(ORIGIN, 'anon_abc123', 'Mina', 42);
    expect(cSeo.canonical).toBe(`${ORIGIN}/contributors/anon_abc123`);
    expect(cSeo.description).toContain('42');
  });

  it('hooks.server.ts enforces 301 canonical & legacy redirects while keeping staging noindex and never redirecting staging', async () => {
    // Legacy /?char= and /?g= -> 301 /char/:char preserving extra query params
    for (const method of ['GET', 'HEAD']) {
      const r1 = await runHandle(`${ORIGIN}/?char=${encodeURIComponent('愛')}&region=kr&utm_source=x`, method);
      expect(r1.status).toBe(301);
      expect(r1.headers.get('Location')).toBe(`${ORIGIN}/char/%E6%84%9B?region=kr&utm_source=x`);
    }
    const rG = await runHandle(`${ORIGIN}/?g=U%2B6708&tab=jp`);
    expect(rG.status).toBe(301);
    expect(rG.headers.get('Location')).toBe(`${ORIGIN}/char/%E6%9C%88?tab=jp`);

    const rContrib = await runHandle(`${ORIGIN}/contributors?contributor=anon_abc12345`);
    expect(rContrib.status).toBe(301);
    expect(rContrib.headers.get('Location')).toBe(`${ORIGIN}/contributors/anon_abc12345`);

    // www & legacy sinosphere-sans.pages.dev -> 301 sinosphere-sans.com
    const rPages = await runHandle('https://sinosphere-sans.pages.dev/about');
    expect(rPages.status).toBe(301);
    expect(rPages.headers.get('Location')).toBe(`${ORIGIN}/about`);

    const rWww = await runHandle('https://www.sinosphere-sans.com/letter');
    expect(rWww.status).toBe(301);
    expect(rWww.headers.get('Location')).toBe(`${ORIGIN}/letter`);
    expect(rWww.headers.get('X-Robots-Tag')).toBeNull();

    // workers.dev page routes -> 301 sinosphere-sans.com with noindex
    const rWorkersDev = await runHandle('https://sinosphere-sans.evanliu.workers.dev/char/%E6%84%9B?region=jp');
    expect(rWorkersDev.status).toBe(301);
    expect(rWorkersDev.headers.get('Location')).toBe(`${ORIGIN}/char/%E6%84%9B?region=jp`);
    expect(rWorkersDev.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');

    // Staging sinosphere-sans-svelte.pages.dev MUST NOT redirect and MUST set X-Robots-Tag: noindex, nofollow
    const rStaging = await runHandle('https://sinosphere-sans-svelte.pages.dev/about');
    expect(rStaging.status).toBe(200);
    expect(rStaging.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');

    // Production host must NOT emit noindex
    const rProd = await runHandle(`${ORIGIN}/about`);
    expect(rProd.status).toBe(200);
    expect(rProd.headers.get('X-Robots-Tag')).toBeNull();
  });

  it('emits valid OG/Twitter preview images for /donations and every route backed by metadata-free static assets [R290]', () => {
    // 1. /donations uses Evan's crisp EXIF-free square Starship portrait with summary card
    const donationsSeo = buildStaticPageSeo(ORIGIN, '/donations', null);
    expect(donationsSeo.ogImage).toBe(`${ORIGIN}${DONATIONS_OG_IMAGE_PATH}`);
    expect(donationsSeo.ogImage).toBe('https://sinosphere-sans.com/evan-starship-og.jpg');
    expect(donationsSeo.ogImageType).toBe('image/jpeg');
    expect(donationsSeo.ogImageWidth).toBe(DONATIONS_OG_IMAGE_WIDTH);
    expect(donationsSeo.ogImageHeight).toBe(DONATIONS_OG_IMAGE_HEIGHT);
    expect(donationsSeo.ogImageAlt).toBe('Evan Liu — creator of Sinosphere Sans');
    expect(donationsSeo.twitterCard).toBe('summary');

    // Verify static/evan-starship-og.jpg binary format, dimensions >= 400x400, size < 80 KB, and zero EXIF/XMP/ICC bytes
    const jpgPath = path.join(ROOT, 'static', DONATIONS_OG_IMAGE_PATH.replace(/^\/+/, ''));
    const jpgBuf = fs.readFileSync(jpgPath);
    expect(jpgBuf.length).toBeGreaterThan(5000);
    expect(jpgBuf.length).toBeLessThan(80 * 1024);
    const jpgInfo = parseJpegInfo(jpgBuf);
    expect(jpgInfo.width).toBe(DONATIONS_OG_IMAGE_WIDTH);
    expect(jpgInfo.height).toBe(DONATIONS_OG_IMAGE_HEIGHT);
    expect(jpgInfo.width).toBeGreaterThanOrEqual(400);
    expect(jpgInfo.height).toBeGreaterThanOrEqual(400);
    // No APP1 (EXIF/XMP), APP2 (ICC), APP13 (IPTC/Photoshop), or COM markers
    for (const forbiddenMarker of [0xe1, 0xe2, 0xed, 0xfe]) {
      expect(jpgInfo.markers).not.toContain(forbiddenMarker);
    }
    for (const forbiddenMeta of ['EXIF', 'Exif', 'XMP', 'ICC', 'iPhone', 'Apple', 'Photoshop', 'GPS']) {
      expect(jpgBuf.includes(Buffer.from(forbiddenMeta))).toBe(false);
    }

    // 2. Verify static/og-sinosphere.png binary format, 1200x630 dimensions, and zero metadata chunks
    const pngPath = path.join(ROOT, 'static', DEFAULT_OG_IMAGE_PATH.replace(/^\/+/, ''));
    const pngBuf = fs.readFileSync(pngPath);
    expect(pngBuf.length).toBeGreaterThan(10000);
    const pngInfo = parsePngInfo(pngBuf);
    expect(pngInfo.width).toBe(DEFAULT_OG_IMAGE_WIDTH);
    expect(pngInfo.height).toBe(DEFAULT_OG_IMAGE_HEIGHT);
    for (const forbiddenChunk of ['eXIf', 'iCCP', 'tEXt', 'iTXt', 'zTXt']) {
      expect(pngInfo.chunks).not.toContain(forbiddenChunk);
    }

    // 3. Verify every other SEO builder emits an absolute URL backed by an existing file in static/
    const ai = CATALOG_BY_ID['U+611B']!;
    const allOtherSeo = [
      buildHomeSeo(ORIGIN, { totalDrawings: 1000, totalContributors: 50, uniqueDrawn: 400 }),
      buildStaticPageSeo(ORIGIN, '/about', null),
      buildStaticPageSeo(ORIGIN, '/contributors', null),
      buildStaticPageSeo(ORIGIN, '/letter', null),
      buildStaticPageSeo(ORIGIN, '/history', null),
      buildCharSeo(ORIGIN, ai, null, getRegionalReadings(ai)),
      buildContributorSeo(ORIGIN, 'anon_abc123', 'Mina', 42),
    ];
    for (const seo of allOtherSeo) {
      expect(seo.ogImage).toBe(`${ORIGIN}${DEFAULT_OG_IMAGE_PATH}`);
      expect(seo.ogImageType).toBe('image/png');
      expect(seo.ogImageWidth).toBe(DEFAULT_OG_IMAGE_WIDTH);
      expect(seo.ogImageHeight).toBe(DEFAULT_OG_IMAGE_HEIGHT);
      expect(seo.ogImageAlt.length).toBeGreaterThan(10);
      expect(seo.twitterCard).toBe('summary_large_image');
      const assetRel = new URL(seo.ogImage).pathname.replace(/^\/+/, '');
      expect(fs.existsSync(path.join(ROOT, 'static', assetRel))).toBe(true);
    }

    // 3b. Dynamic handwritten OG PNGs for /l/[id] letters and /r/[id] replays
    const dynamicLetterSeo = buildLetterSeo(ORIGIN, 'ab12cd34', { text: '平安喜樂', to: 'Mina', from: 'Evan', paper: 'washi', ink: 'sumi', dir: 'h', seal: 'gong' });
    expect(dynamicLetterSeo.ogImage).toBe(`${ORIGIN}/api/og/letter/ab12cd34.png`);
    expect(dynamicLetterSeo.ogImageType).toBe('image/png');
    expect(dynamicLetterSeo.ogImageWidth).toBe(DEFAULT_OG_IMAGE_WIDTH);
    expect(dynamicLetterSeo.ogImageHeight).toBe(DEFAULT_OG_IMAGE_HEIGHT);
    expect(dynamicLetterSeo.twitterCard).toBe('summary_large_image');

    const dynamicReplaySeo = buildReplaySeo(ORIGIN, 'k9m2p4x7', {
      originId: 'jp',
      nickname: 'Yuki',
      items: [{ char: '愛', glyphId: 'U+611B' }, { char: '心', glyphId: 'U+5FC3' }],
    });
    expect(dynamicReplaySeo.canonical).toBe(`${ORIGIN}/r/k9m2p4x7`);
    expect(dynamicReplaySeo.title).toContain('Yuki');
    expect(dynamicReplaySeo.description).toContain('愛');
    expect(dynamicReplaySeo.description).toContain('心');
    expect(dynamicReplaySeo.ogImage).toBe(`${ORIGIN}/api/og/run/k9m2p4x7.png`);
    expect(dynamicReplaySeo.ogImageType).toBe('image/png');
    expect(dynamicReplaySeo.ogImageWidth).toBe(DEFAULT_OG_IMAGE_WIDTH);
    expect(dynamicReplaySeo.ogImageHeight).toBe(DEFAULT_OG_IMAGE_HEIGHT);
    expect(dynamicReplaySeo.twitterCard).toBe('summary_large_image');

    // 4. Verify shared SeoHead renders every required OG & Twitter image tag and every route mounts it
    const seoHeadSrc = fs.readFileSync(path.join(ROOT, 'src/lib/components/SeoHead.svelte'), 'utf8');
    for (const tag of [
      'property="og:image"',
      'property="og:image:type"',
      'property="og:image:width"',
      'property="og:image:height"',
      'property="og:image:alt"',
      'name="twitter:card"',
      'name="twitter:image"',
      'name="twitter:image:alt"',
    ]) {
      expect(seoHeadSrc).toContain(tag);
    }

    const pageRoutes = [
      'src/routes/+page.svelte',
      'src/routes/about/+page.svelte',
      'src/routes/browse/+page.svelte',
      'src/routes/char/[char]/+page.svelte',
      'src/routes/contributors/+page.svelte',
      'src/routes/contributors/[id]/+page.svelte',
      'src/routes/donations/+page.svelte',
      'src/routes/letter/+page.svelte',
      'src/routes/l/[id]/+page.svelte',
      'src/routes/r/[id]/+page.svelte',
    ];
    for (const rel of pageRoutes) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      expect(src, `${rel} must render <SeoHead>`).toContain('<SeoHead');
    }
  });

  it('never emits meta robots noindex on transient 5xx error pages (+error.svelte)', () => {
    const errorSrc = fs.readFileSync(path.join(ROOT, 'src/routes/+error.svelte'), 'utf8');
    expect(errorSrc).toContain('name="robots" content="noindex, nofollow"');
    expect(errorSrc).toMatch(
      /\{#if\s+page\.status\s*>=\s*400\s*&&\s*page\.status\s*<\s*500\s*\}\s*<meta\s+name="robots"\s+content="noindex,\s*nofollow"\s*\/>/
    );
  });
});
