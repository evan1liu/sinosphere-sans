import { describe, expect, it } from 'vitest';
import { CATALOG_BY_CHAR, CATALOG_BY_ID, TOTAL_CATALOG_COUNT } from '$lib/server/catalog';
import { getRegionalReadings } from '$lib/server/regionalReadings';
import {
  SITEMAP_PAGE_SIZE,
  buildCharSeo,
  buildCharSitemapXml,
  buildContributorSeo,
  buildCoreSitemapXml,
  buildHomeSeo,
  buildLetterSeo,
  buildLlmsTxt,
  buildRobotsTxt,
  buildSitemapIndexXml,
  buildStaticPageSeo,
} from '$lib/server/seo';
import { handle } from '../src/hooks.server';

const ORIGIN = 'https://sinosphere-sans.com';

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
    expect(llms).toContain('12,345');
    expect(llms).toContain('678');
    expect(llms).toContain(`910 / ${TOTAL_CATALOG_COUNT.toLocaleString('en-US')}`);
    expect(llms).toContain('MIT License');
    expect(llms).toContain('CC0 1.0 Public Domain');
    expect(llms).not.toContain('/#');
    expect(llms).not.toContain('/?char=');

    expect(SITEMAP_PAGE_SIZE).toBe(10000);
    expect((buildSitemapIndexXml(ORIGIN, 36504).match(/<sitemap>/g) || []).length).toBe(5);
    expect((buildSitemapIndexXml(ORIGIN, 0).match(/<sitemap>/g) || []).length).toBe(1);
    expect((buildSitemapIndexXml(ORIGIN, TOTAL_CATALOG_COUNT).match(/<sitemap>/g) || []).length).toBe(12);

    const core = buildCoreSitemapXml(ORIGIN);
    expect((core.match(/<url>/g) || []).length).toBe(6);
    for (const p of ['/', '/letter', '/history', '/contributors', '/about', '/donations']) {
      expect(core).toContain(`<loc>${ORIGIN}${p}</loc>`);
    }
    expect(core).not.toContain('#');

    const charXml = buildCharSitemapXml(ORIGIN, [
      { char: '月', count: 135, lastmod: '2026-12-24' },
      { char: '보', count: 42, lastmod: '2026-12-23' },
      { char: '𰻞', count: 3, lastmod: '2026-12-22' },
    ]);
    expect(charXml).toContain(`<loc>${ORIGIN}/char/${encodeURIComponent('月')}</loc>`);
    expect(charXml).toContain(`<loc>${ORIGIN}/char/${encodeURIComponent('𰻞')}</loc>`);
    expect(charXml).toContain('<lastmod>2026-12-24</lastmod>');
  });

  it('emits structured JSON-LD & canonical metadata for Home, Char, Letter, Static Pages, and Contributor', () => {
    const home = buildHomeSeo(ORIGIN, { totalDrawings: 25000, totalContributors: 1400, uniqueDrawn: 3200 });
    expect(home.canonical).toBe(`${ORIGIN}/`);
    expect(home.description).toContain('25,000 drawings');
    const homeLd = parseJsonLd(home.jsonLdScript);
    expect(homeLd['@graph'].some((n: { '@type': string }) => n['@type'] === 'Dataset')).toBe(true);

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
});
