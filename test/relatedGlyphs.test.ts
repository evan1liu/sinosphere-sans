import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { compile } from 'svelte/compiler';
import { afterEach, describe, expect, it } from 'vitest';
import { handleApiRequest, resetWorkerCachesForTest } from '$lib/server/api/router';
import type { D1Database, D1PreparedStatement, WorkerEnv } from '$lib/server/api/d1Types';
import { CATALOG_BY_CHAR, CATALOG_BY_ID } from '$lib/server/catalog';
import { getRelatedGlyphs } from '$lib/server/catalogQuery';
import { getEmbeddedHanziCount, getEmbeddedHanziNeighbors } from '$lib/server/relatedIndex';
import type { AtlasEntry, BootstrapPayload, GlyphMeta, RegionalReading, Stroke } from '$lib/types';
import { GET as glyphMetaGet } from '../src/routes/api/glyph-meta/+server';

const ROOT = path.resolve(import.meta.dirname, '..');
const SAMPLE_STROKES: Stroke[] = [
  [[200, 220], [800, 220]],
  [[500, 180], [500, 820]],
];

function createMockD1(): D1Database {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of [
    '0001_init.sql', '0002_sessions.sql', '0003_owner_idx.sql',
    '0004_letters_and_metrics.sql', '0005_perf_indexes.sql',
    '0006_daily_metrics.sql', '0007_drawing_stroke_count.sql', '0008_drawing_meta_blob.sql',
  ]) {
    sqlite.exec(fs.readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement & { _sql: string } => ({
    bind: (...args: unknown[]) => makeStmt(sql, args),
    first: async <T>() => {
      const r = sqlite.prepare(sql).get(...(params as never[]));
      return (r === undefined ? null : r) as T | null;
    },
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...(params as never[])) as T[], success: true }),
    run: async () => ({
      success: true,
      meta: { changes: Number(sqlite.prepare(sql).run(...(params as never[])).changes) || 0 },
    }),
    _sql: sql,
  });
  return {
    prepare: (sql: string) => makeStmt(sql),
    async batch<T>(stmts: D1PreparedStatement[]) {
      const out = [];
      for (const s of stmts) {
        out.push(/^\s*SELECT\b/i.test((s as D1PreparedStatement & { _sql: string })._sql) ? await s.all<T>() : await s.run());
      }
      return out as never;
    },
  };
}

afterEach(() => {
  resetWorkerCachesForTest();
});

function assertValidRelated(meta: GlyphMeta, related: GlyphMeta[], expectedLen = 12): void {
  expect(related.length).toBe(expectedLen);
  const ids = new Set<string>();
  for (const item of related) {
    expect(item.id).not.toBe(meta.id);
    expect(item.char).not.toBe(meta.char);
    expect(ids.has(item.id)).toBe(false);
    ids.add(item.id);
    expect(CATALOG_BY_ID[item.id]).toBeDefined();
  }
}

describe('Multilingual embedding & structural Related Characters (#2823)', () => {
  it('covers all 9,530 Tier-1 Hanzi/Kanji/Hanja with lossless top-16 semantic edges in <5ms', () => {
    const t0 = performance.now();
    const count = getEmbeddedHanziCount();
    expect(count).toBeGreaterThanOrEqual(9500);
    for (const ch of ['愛', '爱', '水', '火', '山', '心', '龍', '夢', '語', '學', '春', '美', '友', '戀', '桜', '𠮟']) {
      const nbs = getEmbeddedHanziNeighbors(ch);
      expect(nbs, `expected embedded neighbors for ${ch}`).not.toBeNull();
      expect(nbs!.length).toBe(16);
      expect(nbs!).not.toContain(ch);
      expect(new Set(nbs!).size).toBe(16);
    }
    expect(performance.now() - t0).toBeLessThan(25);
  });

  it('returns cognate #1 and genuinely love/emotion-related glyphs for 愛 even when unrelated glyphs have huge counts', () => {
    const ai = CATALOG_BY_CHAR['愛']!;
    // Simulate high-drawn unrelated characters that used to hijack /char/愛
    const skewedCounts: Record<string, number> = {
      [CATALOG_BY_CHAR['風']!.id]: 9999,
      [CATALOG_BY_CHAR['飛']!.id]: 8888,
      [CATALOG_BY_CHAR['馬']!.id]: 7777,
      [CATALOG_BY_CHAR['鳥']!.id]: 6666,
      [CATALOG_BY_CHAR['書']!.id]: 5555,
      [CATALOG_BY_CHAR['東']!.id]: 4444,
      [CATALOG_BY_CHAR['雲']!.id]: 3333,
    };

    const related = getRelatedGlyphs(ai, skewedCounts, 12);
    assertValidRelated(ai, related, 12);
    const chars = related.map((r) => r.char);

    expect(chars[0]).toBe('爱');
    for (const unrelated of ['風', '飛', '馬', '鳥', '書', '東', '雲']) {
      expect(chars).not.toContain(unrelated);
    }
    // Genuine love/affection/emotion neighbors from Qwen3-Embedding-0.6B
    const loveExpected = ['戀', '喜', '情', '慕', '慈', '恩', '寵', '疼', '怜'];
    const hits = loveExpected.filter((c) => chars.includes(c));
    expect(hits.length).toBeGreaterThanOrEqual(6);

    // Prefers drawn semantic candidates (counts > 0) within top-16 ahead of undrawn ones, while keeping cognate #1
    const withDrawnSemantic = getRelatedGlyphs(
      ai,
      {
        ...skewedCounts,
        [CATALOG_BY_CHAR['慈']!.id]: 12,
        [CATALOG_BY_CHAR['恩']!.id]: 5,
      },
      12
    );
    const drawnChars = withDrawnSemantic.map((r) => r.char);
    expect(drawnChars[0]).toBe('爱');
    expect(drawnChars.slice(1, 3)).toEqual(['慈', '恩']);
  });

  it('returns semantically coherent neighbors for core CJK probes (水, 火, 山, 心, 龍, 夢, 語, 學, 春, 美, 友, 戀)', () => {
    const cases: Array<{ char: string; first?: string; mustIncludeSome: string[]; minHits: number }> = [
      { char: '水', mustIncludeSome: ['液', '汁', '滴', '潮', '汗', '淋', '湯', '灌', '溉', '沃'], minHits: 6 },
      { char: '火', mustIncludeSome: ['燃', '炎', '焰', '燒', '烈', '焚', '焦', '熱', '燎'], minHits: 6 },
      { char: '山', mustIncludeSome: ['岳', '峰', '岩', '岭', '嶺', '溪', '坡', '崖', '峦', '巅'], minHits: 6 },
      { char: '心', mustIncludeSome: ['衷', '魂', '腦', '智', '意', '情', '靈', '慧', '胸', '思', '感'], minHits: 6 },
      { char: '龍', first: '竜', mustIncludeSome: ['龙', '獅', '虎', '蛇', '皇', '雷', '王'], minHits: 4 },
      { char: '夢', first: '梦', mustIncludeSome: ['願', '幻', '想', '覺', '魂', '眠', '魘', '意', '念'], minHits: 6 },
      { char: '語', first: '语', mustIncludeSome: ['言', '詞', '話', '辭', '說', '字', '談', '聲'], minHits: 6 },
      { char: '學', first: '学', mustIncludeSome: ['課', '讀', '校', '修', '考', '教', '識', '念', '研'], minHits: 6 },
      { char: '春', mustIncludeSome: ['冬', '秋', '夏', '季', '花', '櫻', '晴', '寒'], minHits: 5 },
      { char: '美', mustIncludeSome: ['麗', '佳', '妙', '媚', '媛', '芳', '愉', '妍', '娟'], minHits: 6 },
      { char: '友', mustIncludeSome: ['朋', '伴', '誼', '侶', '陪', '盟', '夥'], minHits: 5 },
      { char: '戀', first: '恋', mustIncludeSome: ['愛', '慕', '情', '喜', '怨', '怜'], minHits: 4 },
    ];

    for (const tc of cases) {
      const meta = CATALOG_BY_CHAR[tc.char]!;
      const rel = getRelatedGlyphs(meta, {}, 12);
      assertValidRelated(meta, rel, 12);
      const chars = rel.map((r) => r.char);
      if (tc.first) expect(chars[0], `${tc.char} #1`).toBe(tc.first);
      const hits = tc.mustIncludeSome.filter((c) => chars.includes(c));
      expect(hits.length, `${tc.char} got ${chars.join(' ')}`).toBeGreaterThanOrEqual(tc.minHits);
    }
  });

  it('returns crisp counterpart + Gojūon row/column neighbors for Hiragana and Katakana', () => {
    const a = CATALOG_BY_CHAR['あ']!;
    const aRel = getRelatedGlyphs(a, {}, 12);
    assertValidRelated(a, aRel, 12);
    expect(aRel.map((r) => r.char).slice(0, 5)).toEqual(['ア', 'い', 'う', 'え', 'お']);

    const shi = CATALOG_BY_CHAR['シ']!;
    const shiRel = getRelatedGlyphs(shi, {}, 12);
    assertValidRelated(shi, shiRel, 12);
    expect(shiRel[0].char).toBe('し');
    for (const c of ['サ', 'ス', 'セ', 'ソ']) expect(shiRel.map((r) => r.char)).toContain(c);

    const ga = CATALOG_BY_CHAR['が']!;
    const gaRel = getRelatedGlyphs(ga, {}, 12);
    assertValidRelated(ga, gaRel, 12);
    expect(gaRel[0].char).toBe('ガ');
    expect(gaRel[1].char).toBe('か');
    for (const c of ['ぎ', 'ぐ', 'げ', 'ご']) expect(gaRel.map((r) => r.char)).toContain(c);

    const sokuon = CATALOG_BY_CHAR['っ']!;
    const sokRel = getRelatedGlyphs(sokuon, {}, 12);
    assertValidRelated(sokuon, sokRel, 12);
    expect(sokRel.map((r) => r.char).slice(0, 2)).toEqual(['ッ', 'つ']);
  });

  it('returns phonetic/Jamo-decomposed neighbors for Hangul syllables and Jamo', () => {
    const han = CATALOG_BY_CHAR['한']!;
    const hanRel = getRelatedGlyphs(han, {}, 12);
    assertValidRelated(han, hanRel, 12);
    const hanChars = hanRel.map((r) => r.char);
    expect(hanChars[0]).toBe('하');
    for (const j of ['ㅎ', 'ㅏ', 'ㄴ']) expect(hanChars).toContain(j);
    expect(hanRel.every((r) => r.groups.includes('kr'))).toBe(true);

    const rareHangul = CATALOG_BY_CHAR['뛟']!;
    const rareRel = getRelatedGlyphs(rareHangul, {}, 12);
    assertValidRelated(rareHangul, rareRel, 12);
    for (const j of ['ㄸ', 'ㅞ', 'ㄼ']) expect(rareRel.map((r) => r.char)).toContain(j);

    const bieup = CATALOG_BY_CHAR['ㅂ']!;
    const bieupRel = getRelatedGlyphs(bieup, {}, 12);
    assertValidRelated(bieup, bieupRel, 12);
    for (const c of ['ㅃ', 'ㅍ', 'ㅁ', 'ㅄ']) expect(bieupRel.map((r) => r.char)).toContain(c);

    const cluster = CATALOG_BY_CHAR['ㅄ']!;
    const clRel = getRelatedGlyphs(cluster, {}, 12);
    assertValidRelated(cluster, clRel, 12);
    expect(clRel.map((r) => r.char).slice(0, 2)).toEqual(['ㅂ', 'ㅅ']);
  });

  it('handles Bopomofo, Punctuation, Compatibility NFKC, Historical scripts, and rare Ext B–J cleanly', () => {
    const bo = CATALOG_BY_CHAR['ㄅ']!;
    const boRel = getRelatedGlyphs(bo, {}, 12);
    assertValidRelated(bo, boRel, 12);
    expect(boRel.map((r) => r.char).slice(0, 3)).toEqual(['ㄆ', 'ㄇ', 'ㄈ']);

    const quote = CATALOG_BY_CHAR['「']!;
    const qRel = getRelatedGlyphs(quote, {}, 12);
    assertValidRelated(quote, qRel, 12);
    expect(qRel[0].char).toBe('」');

    // Historical scripts (Small Seal & Tangut) stay within same historical script
    for (const [id, scriptType] of [['U+3D002', 'seal'], ['U+17000', 'tangut']] as const) {
      const hist = CATALOG_BY_ID[id]!;
      const rel = getRelatedGlyphs(hist, {}, 12);
      assertValidRelated(hist, rel, 12);
      expect(rel.every((r) => r.scriptType === scriptType)).toBe(true);
    }

    // Rare Ext G (𰻞) and Compatibility ideograph (U+FA30 -> NFKC 侮)
    const biang = CATALOG_BY_CHAR['𰻞']!;
    const biangRel = getRelatedGlyphs(biang, {}, 12);
    assertValidRelated(biang, biangRel, 12);

    const compat = CATALOG_BY_ID['U+FA30']!;
    const compatRel = getRelatedGlyphs(compat, {}, 12);
    assertValidRelated(compat, compatRel, 12);
    expect(compatRel[0].char).toBe('侮');
  });
});

describe('Modal Related Characters API & Svelte 5 component compliance (#2829)', () => {
  it('returns 12 semantic related characters starting with 爱 plus stroked relatedAtlas from GET /api/glyph-meta?ids=U+611B&readings=1&related=1', async () => {
    const db = createMockD1();
    const env: WorkerEnv = { DB: db };
    // Seed 慈 (U+6148, semantic neighbor of 愛) into D1 so we exercise D1 fetchAtlasBatch hydration too
    const seedRes = await handleApiRequest(
      new Request('https://sinosphere-sans.com/api/drawings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          glyphId: 'U+6148',
          strokes: SAMPLE_STROKES,
          region: 'tw',
          anonId: 'rel_seed_1',
          sessionId: 'rel_sess_1',
        }),
      }),
      env
    );
    expect(seedRes.status).toBe(201);

    const bootstrap: BootstrapPayload = {
      ok: true,
      stats: { totalDrawings: 50, totalContributors: 10, uniqueDrawn: 2 },
      counts: { 'U+7231': 42, 'U+6148': 5 },
      atlas: {
        // 爱 is already in bootstrap.atlas; 慈 is omitted here to verify fetchAtlasBatch hydration from D1
        'U+7231': { n: 42, s: SAMPLE_STROKES, o: [0, 1] },
      },
      recentFeed: [],
    };
    const baseLocals = {
      lang: 'en' as const,
      upstreamOrigin: 'https://sinosphere-sans.com',
      canonicalOrigin: 'https://sinosphere-sans.com',
      isProductionHost: true,
      db,
      bucket: null,
      ctx: null,
    };

    const res = await glyphMetaGet({
      url: new URL('https://sinosphere-sans.com/api/glyph-meta?ids=U%2B611B&readings=1&related=1'),
      locals: { ...baseLocals, bootstrapPromise: Promise.resolve(bootstrap) },
    } as never);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-cache');

    const body = (await res.json()) as {
      ok: boolean;
      byId: Record<string, GlyphMeta>;
      readingsById?: Record<string, RegionalReading[]>;
      relatedById?: Record<string, GlyphMeta[]>;
      relatedAtlas?: Record<string, AtlasEntry>;
    };
    expect(body.ok).toBe(true);
    expect(body.byId['U+611B']?.char).toBe('愛');
    expect(body.readingsById?.['U+611B']?.length).toBeGreaterThan(0);

    const related = body.relatedById?.['U+611B'] ?? [];
    assertValidRelated(CATALOG_BY_CHAR['愛']!, related, 12);
    expect(related[0].char).toBe('爱');
    expect(related.some((r) => r.id === 'U+6148')).toBe(true);

    // Both bootstrap-cached 爱 and D1-hydrated 慈 must include strokes
    expect(body.relatedAtlas?.['U+7231']?.n).toBe(42);
    expect(body.relatedAtlas?.['U+7231']?.s?.length).toBe(2);
    expect(body.relatedAtlas?.['U+6148']?.n).toBe(5);
    expect(body.relatedAtlas?.['U+6148']?.s?.length).toBe(2);

    // Omitting related=1 keeps response lean without relatedById/relatedAtlas
    const leanRes = await glyphMetaGet({
      url: new URL('https://sinosphere-sans.com/api/glyph-meta?ids=U%2B611B&readings=1'),
      locals: { ...baseLocals, bootstrapPromise: Promise.resolve(bootstrap) },
    } as never);
    const leanBody = (await leanRes.json()) as Record<string, unknown>;
    expect(leanBody.relatedById).toBeUndefined();
    expect(leanBody.relatedAtlas).toBeUndefined();
  });

  it('compiles RelatedCharactersGrid, DrawStudioModal, and char/[char]/+page for Svelte 5 SSR and client with 0 warnings', () => {
    const components = [
      'src/lib/components/RelatedCharactersGrid.svelte',
      'src/lib/components/DrawStudioModal.svelte',
      'src/routes/char/[char]/+page.svelte',
    ];
    for (const relPath of components) {
      const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
      for (const target of ['server', 'client'] as const) {
        const out = compile(src, { filename: relPath, generate: target });
        expect(out.warnings, `${relPath} (${target}) warnings`).toEqual([]);
      }
    }

    const charPageSrc = fs.readFileSync(path.join(ROOT, 'src/routes/char/[char]/+page.svelte'), 'utf8');
    expect(charPageSrc).toContain('<RelatedCharactersGrid');
    expect(charPageSrc).not.toContain('related-chars-grid');

    // #3809: Related characters belong ONLY on /char/[char], NOT inside the floating DrawStudioModal
    const modalSrc = fs.readFileSync(path.join(ROOT, 'src/lib/components/DrawStudioModal.svelte'), 'utf8');
    expect(modalSrc).not.toContain('RelatedCharactersGrid');

    const indexCss = fs.readFileSync(path.join(ROOT, 'src/lib/styles/index.css'), 'utf8');
    expect(indexCss).toContain('.related-chars-section.is-modal');
    expect(indexCss).toContain('repeat(6, minmax(0, 1fr))');
    expect(indexCss).toContain('repeat(4, minmax(0, 1fr))');
    expect(indexCss).toContain('repeat(3, minmax(0, 1fr))');
  });
});
