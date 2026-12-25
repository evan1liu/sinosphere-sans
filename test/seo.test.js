import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { TOTAL_CATALOG_COUNT } from '../shared/catalog.js';
import {
  SITEMAP_PAGE_SIZE,
  buildCharSitemapXml,
  buildCoreSitemapXml,
  buildLlmsTxt,
  buildRobotsTxt,
  buildSitemapIndexXml,
  buildSitemapXml,
  injectDynamicHtmlMeta,
} from '../worker/seo.js';
import workerDefault, { resetWorkerCachesForTest } from '../worker/index.js';
import { queryStatsSummary } from '../worker/store.js';

const INDEX_HTML = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const ORIGIN = 'https://sinosphere-sans.com';

function createMockD1() {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of ['0001_init.sql', '0002_sessions.sql', '0003_owner_idx.sql', '0004_letters_and_metrics.sql', '0005_perf_indexes.sql']) {
    sqlite.exec(fs.readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const makeStmt = (sql, params = []) => ({
    bind: (...args) => makeStmt(sql, args),
    async first() {
      const row = sqlite.prepare(sql).get(...params);
      return row === undefined ? null : row;
    },
    async all() {
      return { results: sqlite.prepare(sql).all(...params), success: true };
    },
    async run() {
      const info = sqlite.prepare(sql).run(...params);
      return { success: true, meta: { changes: Number(info.changes) || 0 } };
    },
    _sql: sql,
  });
  return {
    sqlite,
    prepare: (sql) => makeStmt(sql),
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(/^\s*SELECT\b/i.test(s._sql) ? await s.all() : await s.run());
      return out;
    },
  };
}

function extractJsonLd(html) {
  const m = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/i.exec(html);
  assert.ok(m, 'expected JSON-LD script block');
  return { raw: m[1], data: JSON.parse(m[1]) };
}

test('buildRobotsTxt welcomes search and AI crawlers, blocks /api/admin/, and links sitemap + llms.txt', () => {
  const txt = buildRobotsTxt('https://sinosphere-sans.com/');
  for (const bot of ['Googlebot', 'Bingbot', 'Yeti', 'Baiduspider', 'OAI-SearchBot', 'ChatGPT-User', 'PerplexityBot', 'Claude-SearchBot', 'ClaudeBot', 'Applebot']) {
    assert.match(txt, new RegExp(`User-agent: ${bot}\\b`));
  }
  assert.match(txt, /Disallow: \/api\/admin\//);
  assert.match(txt, /Sitemap: https:\/\/sinosphere-sans\.com\/sitemap\.xml/);
  assert.match(txt, /https:\/\/sinosphere-sans\.com\/llms\.txt/);
  assert.doesNotMatch(txt, /com\/\/sitemap/);
});

test('buildLlmsTxt emits crisp llmstxt.org spec with live stats, licenses, and machine endpoints', () => {
  const txt = buildLlmsTxt(ORIGIN, { totalDrawings: 12345, totalContributors: 678, uniqueDrawn: 910 });
  assert.match(txt, /^# Sinosphere Sans \(漢字圈共書\)/);
  assert.match(txt, /^> /m);
  assert.match(txt, /12,345/);
  assert.match(txt, /678/);
  assert.match(txt, /910 \/ 109,141/);
  assert.equal(TOTAL_CATALOG_COUNT, 109141);
  assert.match(txt, /MIT License/);
  assert.match(txt, /CC0 1\.0 Public Domain/);
  assert.match(txt, /\.ttf/);
  for (const ep of ['/api/bootstrap', '/api/glyphs/{glyphId}', '/api/font-pack', '/char/{char}']) {
    assert.ok(txt.includes(`${ORIGIN}${ep}`), `missing endpoint ${ep}`);
  }
  assert.ok(txt.includes(`${ORIGIN}/char/${encodeURIComponent('月')}`));
  for (const p of ['/letter', '/history', '/contributors', '/about', '/donations']) {
    assert.ok(txt.includes(`${ORIGIN}${p}`), `missing view URL ${p}`);
  }
  assert.ok(!txt.includes('/#'), 'llms.txt must not use legacy #hash URLs');
  assert.ok(!txt.includes('/?char='), 'llms.txt must not use legacy ?char= URLs');
});

test('buildSitemapXml emits valid XML, /char/ encoding, priority weighting, 1000-char cap, and XML escaping', () => {
  const rows = [
    { char: '月', drawing_count: 135, updated_at: '2026-12-24T12:00:00Z' },
    { char: '보', drawing_count: 42, updated_at: '2026-12-23T08:00:00Z' },
    { char: '𰻞', drawing_count: 3, updated_at: '2026-12-22T01:00:00Z' },
  ];
  const xml = buildSitemapXml(ORIGIN, rows);
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  for (const core of [`${ORIGIN}/`, `${ORIGIN}/letter`, `${ORIGIN}/history`, `${ORIGIN}/contributors`, `${ORIGIN}/about`, `${ORIGIN}/donations`]) {
    assert.ok(xml.includes(`<loc>${core}</loc>`), `missing core URL ${core}`);
  }
  assert.ok(!xml.includes('#'), 'sitemap must contain zero # fragments');
  assert.ok(xml.includes(`<loc>${ORIGIN}/char/${encodeURIComponent('月')}</loc>`));
  assert.ok(xml.includes(`<loc>${ORIGIN}/char/${encodeURIComponent('보')}</loc>`));
  assert.ok(xml.includes(`<loc>${ORIGIN}/char/${encodeURIComponent('𰻞')}</loc>`));
  assert.ok(xml.includes('<lastmod>2026-12-24</lastmod>'));

  const prioOf = (ch) => {
    const m = new RegExp(`<loc>[^<]*${encodeURIComponent(ch)}</loc>[\\s\\S]*?<priority>([0-9.]+)</priority>`).exec(xml);
    return Number(m?.[1]);
  };
  assert.ok(prioOf('月') > prioOf('보') && prioOf('보') > prioOf('𰻞'), 'priority must scale with drawing count');

  // Cap at 1,000 character entries (+ 6 core URLs = 1,006 total) and keep highest-drawn rows
  const bulk = Array.from({ length: 1200 }, (_, i) => ({ char: String.fromCodePoint(0x4E00 + i), drawing_count: i + 1 }));
  const capped = buildSitemapXml(ORIGIN, bulk);
  assert.equal((capped.match(/<url>/g) || []).length, 1006);
  assert.ok(capped.includes(encodeURIComponent(String.fromCodePoint(0x4E00 + 1199))));
  assert.ok(!capped.includes(encodeURIComponent(String.fromCodePoint(0x4E00))));

  // XML escaping on '&', '<', '>' in origin
  const escaped = buildSitemapXml('https://example.com/a?x=1&y=2', [{ char: '月', drawing_count: 5 }]);
  assert.ok(escaped.includes('&amp;y=2'));
  assert.doesNotMatch(escaped, /&(?!(amp|lt|gt|quot|apos);)/);
});

test('buildSitemapIndexXml generates core + chunked char sitemaps for 0, 10k, 36,504, and full catalog counts', () => {
  assert.equal(SITEMAP_PAGE_SIZE, 10000);

  // 36,504 drawn chars -> core sitemap + 4 char sitemaps (5 total)
  const idx = buildSitemapIndexXml(`${ORIGIN}/`, 36504);
  assert.ok(idx.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(idx.includes('<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'));
  assert.equal((idx.match(/<sitemap>/g) || []).length, 5);
  assert.ok(idx.includes(`<loc>${ORIGIN}/sitemap-pages.xml</loc>`));
  for (let p = 1; p <= 4; p++) {
    assert.ok(idx.includes(`<loc>${ORIGIN}/sitemap-chars-${p}.xml</loc>`), `missing chunk ${p}`);
  }
  assert.ok(!idx.includes('sitemap-chars-5.xml'));

  // Edge counts: 0 -> core only; 10,000 -> 1 char chunk; 10,001 -> 2 char chunks; 109,141 -> 11 char chunks
  assert.equal((buildSitemapIndexXml(ORIGIN, 0).match(/<sitemap>/g) || []).length, 1);
  assert.equal((buildSitemapIndexXml(ORIGIN, 10000).match(/<sitemap>/g) || []).length, 2);
  assert.equal((buildSitemapIndexXml(ORIGIN, 10001).match(/<sitemap>/g) || []).length, 3);
  assert.equal((buildSitemapIndexXml(ORIGIN, TOTAL_CATALOG_COUNT).match(/<sitemap>/g) || []).length, 12);

  // XML escaping on special characters in origin
  const escaped = buildSitemapIndexXml('https://example.com/a?x=1&y=<2>', 50);
  assert.ok(escaped.includes('&amp;y=&lt;2&gt;/sitemap-pages.xml'));
  assert.ok(escaped.includes('&amp;y=&lt;2&gt;/sitemap-chars-1.xml'));
  assert.doesNotMatch(escaped, /&(?!(amp|lt|gt|quot|apos);)/);
});

test('buildCoreSitemapXml emits real core paths with zero # fragments and valid XML escaping', () => {
  const xml = buildCoreSitemapXml(`${ORIGIN}/`);
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(xml.includes('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'));
  assert.equal((xml.match(/<url>/g) || []).length, 6);
  for (const core of [`${ORIGIN}/`, `${ORIGIN}/letter`, `${ORIGIN}/history`, `${ORIGIN}/contributors`, `${ORIGIN}/about`, `${ORIGIN}/donations`]) {
    assert.ok(xml.includes(`<loc>${core}</loc>`), `missing core URL ${core}`);
  }
  assert.ok(!xml.includes('#'), 'sitemap-pages.xml must contain zero # fragments');
  assert.ok(!xml.includes('/char/'));

  const escaped = buildCoreSitemapXml('https://example.com/p?a=1&b=2');
  assert.ok(escaped.includes('&amp;b=2/letter'));
  assert.doesNotMatch(escaped, /&(?!(amp|lt|gt|quot|apos);)/);
});

test('buildCharSitemapXml encodes /char/ CJK + 4-byte Ext G, excludes n=0 thin pages, weights priority, and escapes XML', () => {
  const rows = [
    { glyph_id: 'U+6708', char: '月', drawing_count: 135, updated_at: '2026-12-24T12:00:00Z' },
    { glyph_id: 'U+BCF4', char: '보', drawing_count: 42, updated_at: '2026-12-23T08:00:00Z' },
    { glyph_id: 'U+30EDE', char: '𰻞', drawing_count: 3, updated_at: '2026-12-22T01:00:00Z' },
    { glyph_id: 'U+4E00', char: '一', drawing_count: 0, updated_at: '2026-12-21T00:00:00Z' }, // thin n=0 must be excluded
    { glyph_id: 'U+6708', char: '月', drawing_count: 10, updated_at: '2026-12-20T00:00:00Z' }, // duplicate char skipped
  ];
  const xml = buildCharSitemapXml(ORIGIN, rows);
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.equal((xml.match(/<url>/g) || []).length, 3);
  assert.ok(!xml.includes(`${ORIGIN}/about`), 'char sitemap must not duplicate core pages');
  assert.ok(xml.includes(`<loc>${ORIGIN}/char/${encodeURIComponent('月')}</loc>`));
  assert.ok(xml.includes(`<loc>${ORIGIN}/char/${encodeURIComponent('보')}</loc>`));
  assert.ok(xml.includes(`<loc>${ORIGIN}/char/${encodeURIComponent('𰻞')}</loc>`));
  assert.ok(!xml.includes(encodeURIComponent('一')), 'empty n=0 character must be excluded');
  assert.ok(xml.includes('<lastmod>2026-12-24</lastmod>'));

  const prioOf = (ch) => {
    const m = new RegExp(`<loc>[^<]*${encodeURIComponent(ch)}</loc>[\\s\\S]*?<priority>([0-9.]+)</priority>`).exec(xml);
    return Number(m?.[1]);
  };
  assert.ok(prioOf('月') > prioOf('보') && prioOf('보') > prioOf('𰻞'), 'priority must scale with drawing count');

  // Tail chunk with only n=1 chars must stay modest (~0.54), not inflate to 0.90
  const tailXml = buildCharSitemapXml(ORIGIN, [{ glyph_id: 'U+30EDE', char: '𰻞', drawing_count: 1 }]);
  const tailPrio = Number(/<priority>([0-9.]+)<\/priority>/.exec(tailXml)?.[1]);
  assert.ok(tailPrio >= 0.5 && tailPrio < 0.6, `expected modest priority for n=1 tail char, got ${tailPrio}`);

  // XML escaping on '&', '<', '>' in origin
  const escaped = buildCharSitemapXml('https://example.com/a?x=1&y=<2>', [{ glyph_id: 'U+6708', char: '月', drawing_count: 5 }]);
  assert.ok(escaped.includes('&amp;y=&lt;2&gt;/char/%E6%9C%88'));
  assert.doesNotMatch(escaped, /&(?!(amp|lt|gt|quot|apos);)/);
});

test('Worker SEO endpoints serve chunked sitemap index, live /llms.txt uniqueDrawn, homepage JSON-LD stats, and 404 invalid chunks', async () => {
  resetWorkerCachesForTest();
  const db = createMockD1();
  const insertGlyph = db.sqlite.prepare(
    'INSERT INTO glyphs (glyph_id, char, drawing_count, stroke_count, updated_at) VALUES (?, ?, ?, ?, ?)'
  );
  insertGlyph.run('U+6708', '月', 120, 4, '2026-12-24T12:00:00Z');
  insertGlyph.run('U+30EDE', '𰻞', 5, 58, '2026-12-23T08:00:00Z');
  insertGlyph.run('U+BCF4', '보', 5, 6, '2026-12-22T06:00:00Z');
  insertGlyph.run('U+4E00', '一', 0, 1, '2026-12-21T00:00:00Z'); // n=0 must not be counted or listed
  db.sqlite
    .prepare('INSERT INTO wall_credits (id, display_name, is_anonymous, region, drawing_count, updated_at) VALUES (?, ?, 0, ?, ?, ?)')
    .run('anon_u1', 'Mina', 'jp', 130, '2026-12-24T12:00:00Z');

  // 1. queryStatsSummary returns real uniqueDrawn (3, excluding n=0 row)
  const summary = await queryStatsSummary(db);
  assert.equal(summary.totalDrawings, 130);
  assert.equal(summary.totalContributors, 1);
  assert.equal(summary.uniqueDrawn, 3);

  const env = {
    DB: db,
    CANONICAL_ORIGIN: ORIGIN,
    ASSETS: {
      async fetch() {
        return new Response(INDEX_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      },
    },
  };

  // 2. /llms.txt reports real uniqueDrawn (3 / 109,141) instead of 0
  const llmsRes1 = await workerDefault.fetch(new Request(`${ORIGIN}/llms.txt`), env);
  assert.equal(llmsRes1.status, 200);
  assert.equal(llmsRes1.headers.get('X-Cache'), 'MISS');
  const llmsTxt = await llmsRes1.text();
  assert.match(llmsTxt, /Total drawings: 130/);
  assert.match(llmsTxt, /Total contributors: 1/);
  assert.match(llmsTxt, /Unique characters drawn: 3 \/ 109,141/);

  const llmsRes2 = await workerDefault.fetch(new Request(`${ORIGIN}/llms.txt`), env);
  assert.equal(llmsRes2.headers.get('X-Cache'), 'ISO-HIT');

  // 3. Homepage HTML JSON-LD & description show real live stats even on a cold isolate
  resetWorkerCachesForTest();
  const homeRes = await workerDefault.fetch(new Request(`${ORIGIN}/`), env);
  assert.equal(homeRes.status, 200);
  const homeHtml = await homeRes.text();
  assert.ok(homeHtml.includes('130 drawings by 1 contributors across 3 characters'));
  const { data: homeLd } = extractJsonLd(homeHtml);
  const ds = homeLd['@graph'].find((n) => n['@type'] === 'Dataset');
  const dsProps = Object.fromEntries(ds.additionalProperty.map((p) => [p.name, p.value]));
  assert.equal(dsProps['Unique Characters Drawn'], 3);
  assert.equal(dsProps['Total Drawings'], 130);

  // 4. /sitemap.xml returns Sitemap Index with core + 1 char chunk
  const idxRes = await workerDefault.fetch(new Request(`${ORIGIN}/sitemap.xml`), env);
  assert.equal(idxRes.status, 200);
  assert.match(idxRes.headers.get('Content-Type') || '', /application\/xml/);
  assert.equal(idxRes.headers.get('X-Cache'), 'MISS');
  const idxXml = await idxRes.text();
  assert.ok(idxXml.includes('<sitemapindex'));
  assert.ok(idxXml.includes(`<loc>${ORIGIN}/sitemap-pages.xml</loc>`));
  assert.ok(idxXml.includes(`<loc>${ORIGIN}/sitemap-chars-1.xml</loc>`));
  assert.ok(!idxXml.includes('sitemap-chars-2.xml'));

  // 5. /sitemap-pages.xml returns real core pages cached 1h (zero #)
  const pagesRes = await workerDefault.fetch(new Request(`${ORIGIN}/sitemap-pages.xml`), env);
  assert.equal(pagesRes.status, 200);
  assert.match(pagesRes.headers.get('Cache-Control') || '', /max-age=3600/);
  const pagesXml = await pagesRes.text();
  assert.ok(pagesXml.includes(`<loc>${ORIGIN}/letter</loc>`));
  assert.ok(pagesXml.includes(`<loc>${ORIGIN}/donations</loc>`));
  assert.ok(!pagesXml.includes('#'));

  // 5b. 301 Permanent Redirects from legacy /?char= and /?g= preserving extra query params
  for (const method of ['GET', 'HEAD']) {
    const redir1 = await workerDefault.fetch(new Request(`${ORIGIN}/?char=${encodeURIComponent('愛')}&region=kr&utm_source=x`, { method }), env);
    assert.equal(redir1.status, 301);
    assert.equal(redir1.headers.get('Location'), `${ORIGIN}/char/%E6%84%9B?region=kr&utm_source=x`);
  }
  const redirG = await workerDefault.fetch(new Request(`${ORIGIN}/?g=U%2B6708&tab=jp`), env);
  assert.equal(redirG.status, 301);
  assert.equal(redirG.headers.get('Location'), `${ORIGIN}/char/%E6%9C%88?tab=jp`);
  const redirExt = await workerDefault.fetch(new Request(`${ORIGIN}/?char=${encodeURIComponent('𰻞')}`), env);
  assert.equal(redirExt.status, 301);
  assert.equal(redirExt.headers.get('Location'), `${ORIGIN}/char/${encodeURIComponent('𰻞')}`);
  const noRedirBad = await workerDefault.fetch(new Request(`${ORIGIN}/?char=NOT_A_GLYPH`), env);
  assert.equal(noRedirBad.status, 200);

  // 5c. Worker serves /char/:token (char & U+XXXX) and core view routes with distinct canonicals & <noscript> crawl links
  const charRes = await workerDefault.fetch(new Request(`${ORIGIN}/char/%E6%9C%88`), env);
  assert.equal(charRes.status, 200);
  const charHtml = await charRes.text();
  assert.ok(charHtml.includes(`<link rel="canonical" href="${ORIGIN}/char/%E6%9C%88" />`));
  assert.match(charHtml, /<title>月 \(U\+6708\) Stroke Order/);
  assert.ok(charHtml.includes('120 drawings'));
  assert.ok(charHtml.includes('<a href="/">'));
  assert.ok(charHtml.includes('<a href="/letter">'));
  assert.ok(charHtml.includes('<a href="/about">'));
  assert.ok(charHtml.includes(`/char/${encodeURIComponent('𰻞')}`));

  const charByCodeRes = await workerDefault.fetch(new Request(`${ORIGIN}/char/U+6708`), env);
  assert.equal(charByCodeRes.status, 200);
  assert.ok((await charByCodeRes.text()).includes(`<link rel="canonical" href="${ORIGIN}/char/%E6%9C%88" />`));

  for (const [path, titleFrag] of [['/letter', 'Write a Letter'], ['/history', 'Recent Drawing History'], ['/contributors', 'Top Contributors'], ['/about', 'About &amp; Method'], ['/donations', 'Support &amp; Donations']]) {
    const viewRes = await workerDefault.fetch(new Request(`${ORIGIN}${path}`), env);
    assert.equal(viewRes.status, 200, `GET ${path}`);
    const viewHtml = await viewRes.text();
    assert.ok(viewHtml.includes(`<link rel="canonical" href="${ORIGIN}${path}" />`), `canonical for ${path}`);
    assert.ok(viewHtml.includes(titleFrag), `title for ${path}`);
  }
  assert.ok(homeHtml.includes('<a href="/letter">'));
  assert.ok(homeHtml.includes('<a href="/char/%E6%9C%88">'));

  // 6. /sitemap-chars-1.xml returns 3 drawn chars ordered by drawing_count DESC, glyph_id ASC, cached 15m
  const c1Res1 = await workerDefault.fetch(new Request(`${ORIGIN}/sitemap-chars-1.xml`), env);
  assert.equal(c1Res1.status, 200);
  assert.match(c1Res1.headers.get('Cache-Control') || '', /max-age=900/);
  assert.equal(c1Res1.headers.get('X-Cache'), 'MISS');
  const c1Xml = await c1Res1.text();
  assert.equal((c1Xml.match(/<url>/g) || []).length, 3);
  assert.ok(!c1Xml.includes(encodeURIComponent('一')), 'n=0 row must be excluded');
  // U+30EDE ('3') sorts before U+BCF4 ('B') on tied drawing_count=5
  assert.ok(c1Xml.indexOf(encodeURIComponent('月')) < c1Xml.indexOf(encodeURIComponent('𰻞')));
  assert.ok(c1Xml.indexOf(encodeURIComponent('𰻞')) < c1Xml.indexOf(encodeURIComponent('보')));

  const c1Res2 = await workerDefault.fetch(new Request(`${ORIGIN}/sitemap-chars-1.xml`), env);
  assert.equal(c1Res2.status, 200);
  assert.equal(c1Res2.headers.get('X-Cache'), 'ISO-HIT');

  // 7. Empty chunk beyond total & invalid page params return 404 (never SPA index.html)
  for (const badPath of [
    '/sitemap-chars-2.xml',
    '/sitemap-chars-0.xml',
    '/sitemap-chars-16.xml',
    '/sitemap-chars-01.xml',
    '/sitemap-chars-abc.xml',
    '/sitemap-chars-.xml',
  ]) {
    const res = await workerDefault.fetch(new Request(`${ORIGIN}${badPath}`), env);
    assert.equal(res.status, 404, `expected 404 for ${badPath}, got ${res.status}`);
  }

  // 8. HEAD requests on all SEO endpoints return matching status & Content-Type with empty body (no SPA HTML fallback)
  const headChecks = [
    ['/robots.txt', 200, /text\/plain/],
    ['/llms.txt', 200, /text\/plain/],
    ['/sitemap.xml', 200, /application\/xml/],
    ['/sitemap-pages.xml', 200, /application\/xml/],
    ['/sitemap-chars-1.xml', 200, /application\/xml/],
    ['/sitemap-chars-99.xml', 404, /text\/plain/],
  ];
  for (const [path, expectedStatus, expectedCt] of headChecks) {
    const res = await workerDefault.fetch(new Request(`${ORIGIN}${path}`, { method: 'HEAD' }), env);
    assert.equal(res.status, expectedStatus, `HEAD ${path} status`);
    assert.match(res.headers.get('Content-Type') || '', expectedCt, `HEAD ${path} content-type`);
    assert.equal(await res.text(), '', `HEAD ${path} body must be empty`);
  }
});

test('injectDynamicHtmlMeta renders homepage WebApplication + Dataset JSON-LD, OG/Twitter tags, and noscript', () => {
  const out = injectDynamicHtmlMeta(INDEX_HTML, {
    origin: ORIGIN,
    url: '/',
    stats: { totalDrawings: 25000, totalContributors: 1400, uniqueDrawn: 3200 },
  });
  assert.equal((out.match(/<title>/gi) || []).length, 1);
  assert.equal((out.match(/name="description"/gi) || []).length, 1);
  assert.ok(out.includes(`<link rel="canonical" href="${ORIGIN}/" />`));
  assert.ok(out.includes('property="og:title"'));
  assert.ok(out.includes('property="og:site_name"'));
  assert.ok(out.includes('name="twitter:card" content="summary"'));
  assert.ok(out.includes('25,000 drawings'));
  assert.ok(out.includes('109,141'));

  const { data } = extractJsonLd(out);
  const app = data['@graph'].find((n) => n['@type'] === 'WebApplication');
  const ds = data['@graph'].find((n) => n['@type'] === 'Dataset');
  assert.ok(app && ds, 'expected both WebApplication and Dataset');
  assert.equal(ds.license, 'https://creativecommons.org/publicdomain/zero/1.0/');
  assert.ok(ds.sameAs.includes('https://github.com/evan1liu/sinosphere-sans'));
  for (const kw of ['stroke order', '筆順', '笔顺', '書き順', '획순']) {
    assert.ok(ds.keywords.includes(kw), `missing multilingual keyword ${kw}`);
  }
  assert.match(out, /<noscript>[\s\S]*CC0 1\.0 Public Domain[\s\S]*<\/noscript>/);
  assert.ok(out.includes('<a href="/letter">'));
  assert.ok(out.includes('<a href="/donations">'));
  assert.ok(out.includes('<a href="/char/%E6%84%9B">'));
});

test('injectDynamicHtmlMeta renders dynamic character metadata for /char/月, /char/보, 4-byte /char/𰻞, /char/U+611B, core views, and /l/:id letters', () => {
  const moonHtml = injectDynamicHtmlMeta(INDEX_HTML, {
    origin: ORIGIN,
    url: '/char/%E6%9C%88',
    glyphState: { glyphId: 'U+6708', char: '月', drawingCount: 135, strokeCount: 4, consensusOrder: [0, 1, 2, 3], dominantShare: 100 },
    readings: { cn: 'yuè', jp: 'tsuki', kr: 'wol', tw: 'yuè', hk: 'jyut6' },
  });
  assert.match(moonHtml, /<title>月 \(U\+6708\) Stroke Order/);
  assert.ok(moonHtml.includes(`<link rel="canonical" href="${ORIGIN}/char/%E6%9C%88" />`));
  assert.ok(moonHtml.includes('property="og:type" content="article"'));
  assert.ok(moonHtml.includes('1 → 2 → 3 → 4'));
  assert.ok(moonHtml.includes('100%'));
  assert.ok(moonHtml.includes('135 drawings'));
  assert.ok(moonHtml.includes('Hong Kong: jyut6'));

  const { data: moonLd } = extractJsonLd(moonHtml);
  const term = moonLd['@graph'].find((n) => n['@type'] === 'DefinedTerm');
  const work = moonLd['@graph'].find((n) => n['@type'] === 'CreativeWork');
  assert.equal(term.termCode, 'U+6708');
  const propMap = Object.fromEntries(work.additionalProperty.map((p) => [p.name, p.value]));
  assert.equal(propMap['Unicode Codepoint'], 'U+6708');
  assert.equal(propMap['Stroke Count'], 4);
  assert.equal(propMap['Consensus Stroke Order'], '1 → 2 → 3 → 4');
  assert.equal(propMap['Dominant Order Share'], '100%');
  assert.equal(propMap['Community Drawings'], 135);
  assert.match(propMap['Active Regions'], /China.*Japan.*Korea.*Taiwan.*Hong Kong/);
  assert.match(moonHtml, /<noscript><main><h1>月 \(U\+6708\)[\s\S]*1 → 2 → 3 → 4[\s\S]*135 drawings[\s\S]*<\/noscript>/);
  assert.ok(moonHtml.includes('<a href="/">'));
  assert.ok(moonHtml.includes('<a href="/char/%E6%84%9B">'));

  // Hangul syllable 보 and U+611B codepoint URL canonicalizing to /char/%E6%84%9B
  const boHtml = injectDynamicHtmlMeta(INDEX_HTML, { origin: ORIGIN, url: '/char/%EB%B3%B4', glyphState: { drawingCount: 12, strokeCount: 6, consensusOrder: [0, 1, 2, 3, 4, 5], dominantShare: 83 } });
  assert.match(boHtml, /<title>보 \(U\+BCF4\)/);
  assert.ok(boHtml.includes('Korea'));

  const codepointHtml = injectDynamicHtmlMeta(INDEX_HTML, { origin: ORIGIN, url: '/char/U+611B' });
  assert.match(codepointHtml, /<title>愛 \(U\+611B\)/);
  assert.ok(codepointHtml.includes(`<link rel="canonical" href="${ORIGIN}/char/%E6%84%9B" />`));

  // 4-byte Unicode 16.0 Extension G character 𰻞 (U+30EDE)
  const biangHtml = injectDynamicHtmlMeta(INDEX_HTML, { origin: ORIGIN, url: `/char/${encodeURIComponent('𰻞')}`, glyphState: { drawingCount: 7, strokeCount: 58, dominantShare: 71 } });
  assert.match(biangHtml, /<title>𰻞 \(U\+30EDE\)/);
  assert.ok(biangHtml.includes(`href="${ORIGIN}/char/${encodeURIComponent('𰻞')}"`));
  const { data: biangLd } = extractJsonLd(biangHtml);
  assert.equal(biangLd['@graph'][0].termCode, 'U+30EDE');

  // Legacy ?char= fallback still emits canonical /char/%E6%9C%88
  const legacyHtml = injectDynamicHtmlMeta(INDEX_HTML, { origin: ORIGIN, url: '/?char=%E6%9C%88' });
  assert.ok(legacyHtml.includes(`<link rel="canonical" href="${ORIGIN}/char/%E6%9C%88" />`));

  // Core static pages emit distinct canonicals & titles
  for (const [path, titlePart] of [['/letter', 'Write a Letter'], ['/history', 'Recent Drawing History'], ['/contributors', 'Top Contributors'], ['/about', 'About &amp; Method'], ['/donations', 'Support &amp; Donations']]) {
    const html = injectDynamicHtmlMeta(INDEX_HTML, { origin: ORIGIN, url: path, stats: { totalDrawings: 500, totalContributors: 40, uniqueDrawn: 120 } });
    assert.ok(html.includes(`<link rel="canonical" href="${ORIGIN}${path}" />`), path);
    assert.ok(html.includes(titlePart), path);
  }

  // Letter permalink /l/:id
  const letterHtml = injectDynamicHtmlMeta(INDEX_HTML, { origin: ORIGIN, url: '/l/abc12345', letter: { to: 'Mina', from: 'Ken', text: '月が綺麗ですね' } });
  assert.ok(letterHtml.includes(`<link rel="canonical" href="${ORIGIN}/l/abc12345" />`));
  assert.ok(letterHtml.includes('Mina'));
  assert.ok(letterHtml.includes('月が綺麗ですね'));
});

test('injectDynamicHtmlMeta safely escapes HTML, attributes, JSON-LD </script> breakouts, and $-tokens', () => {
  const xss = '"></script><script>alert(1)</script><img src=x onerror=alert(1)>&$&$1';
  const htmlChar = injectDynamicHtmlMeta(INDEX_HTML, {
    origin: ORIGIN,
    url: '/?char=%E6%9C%88',
    glyphState: { char: '月', drawingCount: 5, strokeCount: 4, consensusOrder: [0, 1, 2, 3], dominantShare: 100 },
    readings: { cn: xss },
  });
  assert.doesNotMatch(htmlChar, /<script>alert\(1\)<\/script>/i);
  assert.doesNotMatch(htmlChar, /<img\s+src=x/i);
  const { raw, data } = extractJsonLd(htmlChar);
  assert.ok(!raw.includes('</script>'), 'JSON-LD must escape </script>');
  assert.ok(raw.includes('\\u003c/script\\u003e'));
  const readingProp = data['@graph'][1].additionalProperty.find((p) => p.name === 'Readings');
  assert.ok(readingProp.value.includes('$&$1'), 'String.replace $ patterns must remain literal');

  // Invalid XSS char query falls back safely to homepage
  const badQuery = injectDynamicHtmlMeta(INDEX_HTML, { origin: ORIGIN, url: `/?char=${encodeURIComponent(xss)}` });
  assert.ok(badQuery.includes(`<link rel="canonical" href="${ORIGIN}/" />`));
  assert.doesNotMatch(badQuery, /<script>alert\(1\)<\/script>/i);

  // Letter fields escaped cleanly
  const badLetter = injectDynamicHtmlMeta(INDEX_HTML, { origin: ORIGIN, url: '/l/abcd1234', letter: { to: xss, from: xss, text: xss } });
  assert.doesNotMatch(badLetter, /<script>alert\(1\)<\/script>/i);
  assert.doesNotMatch(badLetter, /<img\s+src=x/i);
  assert.ok(extractJsonLd(badLetter).data.name.includes(xss));
});
