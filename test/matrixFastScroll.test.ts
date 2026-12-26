import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { compile } from 'svelte/compiler';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ATLAS_BATCH_SIZE, ATLAS_MAX_CONCURRENT_BATCHES, ATLAS_RETRY_DELAY_MS,
  CATALOG_APPEND_LIMIT, CATALOG_INITIAL_LIMIT, CATALOG_PAGE_MAX_LIMIT,
  IDLE_PREWARM_PAGES, LOAD_AHEAD_MARGIN_PX, MAX_CONCURRENT_CATALOG_PAGES,
  OVERSCAN_PX, OVERSCAN_STROKE_LOOKAHEAD, RUNWAY_ROWS_THRESHOLD,
  computeVirtualWindowMetrics, computeWaveDelaySec, createAtlasBatchScheduler,
  createCatalogPagePump, shouldAnimateCardOnReveal, shouldAnimateInitialWave,
} from '$lib/utils/matrixScroll';
import { resetWorkerCachesForTest } from '$lib/server/api/routerCache';
import { GET as catalogPageGet } from '../src/routes/api/catalog-page/+server';
import type { D1Database, D1PreparedStatement } from '$lib/server/api/d1Types';
import type { AtlasEntry, BootstrapPayload, GlyphMeta, Stroke } from '$lib/types';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE_STROKE: Stroke[] = [[[200, 200], [800, 200]], [[500, 150], [500, 850]]];

const makeGlyph = (i: number): GlyphMeta => {
  const cp = 0x4e00 + i;
  return { id: `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`, char: String.fromCodePoint(cp), flags: '🇨🇳🇯🇵🇰🇷🇹🇼🇭🇰', groups: ['cn', 'jp', 'kr', 'tw', 'hk'], scriptType: 'hanzi_shared', tier: 1 };
};

function createMockD1(seededIds: string[]): { db: D1Database; maxInParams: () => number } {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of ['0001_init.sql', '0002_sessions.sql', '0003_owner_idx.sql', '0004_letters_and_metrics.sql', '0005_perf_indexes.sql', '0006_daily_metrics.sql', '0007_drawing_stroke_count.sql', '0008_drawing_meta_blob.sql']) {
    sqlite.exec(fs.readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const ins = sqlite.prepare(
    `INSERT INTO glyphs (glyph_id, char, drawing_count, stroke_count, dominant_group_key, mean_strokes_json, groups_json, consensus_order_json, dominant_share, order_variants_json, order_timeline_json, atlas_json, version, updated_at)
     VALUES (?, ?, ?, 2, '2', ?, '{}', '[0,1]', 100, '{}', '[]', '{}', 1, '2026-12-25T00:00:00Z')`
  );
  const strokeJson = JSON.stringify(FAKE_STROKE);
  for (let i = 0; i < seededIds.length; i++) {
    const id = seededIds[i];
    ins.run(id, String.fromCodePoint(Number.parseInt(id.slice(2), 16)), 500 - i, strokeJson);
  }
  let maxParams = 0;
  const makeHandle = (): D1Database => {
    const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement & { _sql: string } => ({
      bind: (...args: unknown[]) => {
        if (sql.includes('IN (') && args.length > maxParams) maxParams = args.length;
        return makeStmt(sql, args);
      },
      first: async <T>() => { const r = sqlite.prepare(sql).get(...(params as never[])); return (r === undefined ? null : r) as T | null; },
      all: async <T>() => ({ results: sqlite.prepare(sql).all(...(params as never[])) as T[], success: true }),
      run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...(params as never[])).changes) || 0 } }),
      _sql: sql,
    });
    return {
      prepare: (sql: string) => makeStmt(sql),
      async batch<T>(stmts: D1PreparedStatement[]) {
        const out = [];
        for (const s of stmts) out.push(/^\s*SELECT\b/i.test((s as D1PreparedStatement & { _sql: string })._sql) ? await s.all<T>() : await s.run());
        return out as never;
      },
      withSession: () => makeHandle(),
    };
  };
  return { db: makeHandle(), maxInParams: () => maxParams };
}

afterEach(() => resetWorkerCachesForTest());

describe('MatrixGrid fast-scroll pipeline, zero Loading text, scrolled-card stroke animations & 240-page pump (#2812, #2830)', () => {
  it('compiles MatrixGrid & +page cleanly (SSR + client, 0 warnings) and enforces fast-scroll + viewport-reveal invariants', () => {
    const matrixSrc = fs.readFileSync(path.join(ROOT, 'src/lib/components/MatrixGrid.svelte'), 'utf8');
    const pageSrc = fs.readFileSync(path.join(ROOT, 'src/routes/+page.svelte'), 'utf8');
    for (const [name, src] of [['MatrixGrid.svelte', matrixSrc], ['+page.svelte', pageSrc]] as const) {
      expect(compile(src, { filename: name, generate: 'server' }).warnings, `${name} server`).toEqual([]);
      expect(compile(src, { filename: name, generate: 'client' }).warnings, `${name} client`).toEqual([]);
    }

    // MatrixGrid: SvelteMap/SvelteSet (no O(N) spread), zero visible Loading... text, generous overscan & lookahead,
    // proactive stroke prefetch, and universal viewport-entry stroke animation (never gated off on scroll!)
    expect(matrixSrc).toContain("import { SvelteMap, SvelteSet } from 'svelte/reactivity'");
    expect(matrixSrc).toContain('new SvelteMap<string, number>()');
    expect(matrixSrc).toContain('new SvelteSet<string>()');
    expect(matrixSrc).not.toMatch(/\.\.\.revealedMap\b/);
    expect(matrixSrc).not.toContain("t(dict, 'loading')");
    expect(matrixSrc).not.toContain('feed-load-more-status');
    expect(matrixSrc).toContain('aria-hidden="true"');
    expect(matrixSrc).toContain('onEnsureBuffer');
    expect(matrixSrc).toContain('OVERSCAN_STROKE_LOOKAHEAD');
    expect(matrixSrc).toContain('shouldAnimateCardOnReveal');
    expect(matrixSrc).not.toContain('INITIAL_WAVE_MAX_IDX');
    expect(matrixSrc).not.toContain('hasScrolledPastTop');
    expect(matrixSrc).toContain('threshold: 0.01');
    expect(matrixSrc).toContain('showStrokes');
    expect(matrixSrc).toContain('animateWave={liveTick > 0 || waveDelay !== undefined}');
    const registerBody = matrixSrc.match(/function registerCard\([\s\S]*?\n  \}/)?.[0] ?? '';
    expect(registerBody).toContain('sharedCardObs?.observe(node)');
    expect(registerBody).not.toMatch(/if\s*\([^)]*(?:idx|scroll)/i);
    expect(OVERSCAN_PX).toBeGreaterThanOrEqual(2400);
    expect(LOAD_AHEAD_MARGIN_PX).toBeGreaterThanOrEqual(5000);
    expect(RUNWAY_ROWS_THRESHOLD).toBeGreaterThanOrEqual(60);
    expect(OVERSCAN_STROKE_LOOKAHEAD).toBeGreaterThanOrEqual(120);

    // +page.svelte: $state.raw + sliceGen + concurrent pump + idle pre-warm + zero 450ms artificial delay + clean aborts
    expect(pageSrc).toContain('$state.raw');
    expect(pageSrc).toContain('createCatalogPagePump');
    expect(pageSrc).toContain('createAtlasBatchScheduler');
    expect(pageSrc).toContain('sliceGen');
    expect(pageSrc).toContain('scheduleIdlePrewarm');
    expect(pageSrc).toContain('abortInFlightCatalogFetches');
    expect(pageSrc).not.toContain('maxAttempt === 1 ? 450');
    expect([CATALOG_INITIAL_LIMIT, CATALOG_APPEND_LIMIT, CATALOG_PAGE_MAX_LIMIT]).toEqual([72, 240, 240]);
    expect([IDLE_PREWARM_PAGES, MAX_CONCURRENT_CATALOG_PAGES]).toEqual([2, 3]);
  });

  it('animates EVERY homepage card stroke-by-stroke on viewport entry at ANY scroll position and computes virtual runway metrics', () => {
    // Top-of-page AND deeply scrolled cards (idx = 120, 500, 2000 at scrollY = 3000, 12000) all animate on entry
    expect(shouldAnimateCardOnReveal(0, 0, false)).toBe(true);
    expect(shouldAnimateCardOnReveal(47, 80, false)).toBe(true);
    expect(shouldAnimateCardOnReveal(48, 0, false)).toBe(true);
    expect(shouldAnimateCardOnReveal(120, 3000, true)).toBe(true);
    expect(shouldAnimateCardOnReveal(500, 3000, true)).toBe(true);
    expect(shouldAnimateCardOnReveal(2000, 12000, true)).toBe(true);
    expect(shouldAnimateInitialWave(120, 3000, true)).toBe(true);
    expect(shouldAnimateInitialWave(500, 12000, true)).toBe(true);
    expect(shouldAnimateInitialWave(2000, 12000, true)).toBe(true);
    expect(shouldAnimateCardOnReveal(-1, 0, false)).toBe(false);
    expect(shouldAnimateCardOnReveal(Number.NaN, 0, false)).toBe(false);
    expect(computeWaveDelaySec(0, 0)).toBe(0);
    expect(computeWaveDelaySec(3, 2)).toBeCloseTo(0.335, 3);
    expect(computeWaveDelaySec(6, 10)).toBeCloseTo(0.67, 3);

    const lowRunway = computeVirtualWindowMetrics({ itemCount: 552, cols: 7, cardH: 146, gap: 14, gridRectTop: -5000, viewportHeight: 900 });
    expect(lowRunway.remainingRows).toBeLessThan(60);
    expect(lowRunway.needsMoreBuffer).toBe(true);
    expect(lowRunway.endRow - lowRunway.visibleEndRow).toBeGreaterThanOrEqual(14);

    const deepRunway = computeVirtualWindowMetrics({ itemCount: 1500, cols: 7, cardH: 146, gap: 14, gridRectTop: -16, viewportHeight: 900 });
    expect(deepRunway.remainingRows).toBeGreaterThan(60);
    expect(deepRunway.remainingPx).toBeGreaterThan(6000);
    expect(deepRunway.needsMoreBuffer).toBe(false);
  });

  it('schedules canonical 240-step concurrent pages (72, 312, 552, ...), merges out-of-order deterministically, retries failures & resets cleanly', () => {
    const pump = createCatalogPagePump({ initialOffset: 72, total: 1000, hasMore: true });

    expect(pump.takeNextOffsets(2, 1000)).toEqual([72, 312]); // idle pre-warm -> 72 + 480 = 552 glyphs
    expect(pump.takeNextOffsets(3, 1000)).toEqual([552]);     // 3rd concurrent slot in parallel
    expect(pump.takeNextOffsets(3, 1000)).toEqual([]);        // capped at maxConcurrent=3

    // Out-of-order resolution: 552 then 312 resolve before 72 -> buffered cleanly
    expect(pump.resolvePage(552, { items: Array.from({ length: 240 }, (_, i) => makeGlyph(552 + i)), hasMore: true, total: 1000 }).flushedItems).toEqual([]);
    expect(pump.resolvePage(312, { items: Array.from({ length: 240 }, (_, i) => makeGlyph(312 + i)), hasMore: true, total: 1000 }).flushedItems).toEqual([]);

    // 72 resolves -> all 3 contiguous pages flush in exact order (72..791)
    const r72 = pump.resolvePage(72, { items: Array.from({ length: 240 }, (_, i) => makeGlyph(72 + i)), hasMore: true, total: 1000 });
    expect(r72.flushedItems.length).toBe(720);
    expect([r72.flushedItems[0].id, r72.flushedItems[240].id, r72.flushedItems[719].id]).toEqual([makeGlyph(72).id, makeGlyph(312).id, makeGlyph(791).id]);
    expect(pump.state.nextCommitOffset).toBe(792);

    // Final page caps cleanly at total=1000; failed page cools down then retries
    expect(pump.takeNextOffsets(3, 2000)).toEqual([792]);
    pump.markFailed(792, 2000);
    expect(pump.takeNextOffsets(3, 2500)).toEqual([]);
    expect(pump.takeNextOffsets(3, 3300)).toEqual([792]);
    const r792 = pump.resolvePage(792, { items: Array.from({ length: 208 }, (_, i) => makeGlyph(792 + i)), hasMore: false, total: 1000 });
    expect(r792.flushedItems.length).toBe(208);
    expect(r792.hasMore).toBe(false);

    // Early terminal page cancels speculative higher-offset fetches & reset clears state cleanly
    pump.reset({ initialOffset: 72, total: 0, hasMore: true });
    expect(pump.takeNextOffsets(3, 4000)).toEqual([72, 312, 552]);
    const earlyEnd = pump.resolvePage(72, { items: [makeGlyph(72)], hasMore: false });
    expect(earlyEnd.hasMore).toBe(false);
    expect(earlyEnd.cancelOffsets).toEqual([312, 552]);
  });

  it('hydrates missing strokes with 0ms delay on attempt 1, 2 concurrent 120-ID batches & 900ms retry backoff', async () => {
    const ids = Array.from({ length: 250 }, (_, i) => makeGlyph(i).id);
    let atlas: Record<string, AtlasEntry> = Object.fromEntries(ids.map((id) => [id, { n: 5 }]));
    const delays: number[] = [];
    const batchSizes: number[] = [];
    let maxConcurrent = 0, activeNow = 0;
    const resolvers: Array<() => void> = [];

    const scheduler = createAtlasBatchScheduler({
      getAtlas: () => atlas,
      delay: async (ms) => { delays.push(ms); },
      fetchBatch: (batch) => new Promise((resolve) => {
        batchSizes.push(batch.length);
        activeNow++;
        if (activeNow > maxConcurrent) maxConcurrent = activeNow;
        resolvers.push(() => {
          activeNow--;
          const out: Record<string, AtlasEntry> = {};
          for (const id of batch) if (id !== ids[0]) out[id] = { n: 5, s: FAKE_STROKE };
          resolve(out);
        });
      }),
      onMerged: (incoming) => { atlas = { ...atlas, ...incoming }; },
    });

    scheduler.enqueue(ids);
    scheduler.enqueue(ids); // strictly deduplicated
    expect(batchSizes).toEqual([ATLAS_BATCH_SIZE, ATLAS_BATCH_SIZE]);
    expect(maxConcurrent).toBe(ATLAS_MAX_CONCURRENT_BATCHES);
    expect(delays).toEqual([]); // 0ms artificial delay on attempt 1!

    while (resolvers.length > 0) { resolvers.shift()!(); await Promise.resolve(); await Promise.resolve(); }
    expect(batchSizes).toEqual([120, 120, 10]);

    // Retry ids[0] -> attempt 2 applies 900ms backoff; attempt 3 is capped at maxAttempts=2
    scheduler.enqueue([ids[0]]);
    await Promise.resolve();
    expect(delays).toEqual([ATLAS_RETRY_DELAY_MS]);
    while (resolvers.length > 0) { resolvers.shift()!(); await Promise.resolve(); }
    const callsBefore = batchSizes.length;
    scheduler.enqueue([ids[0]]);
    await Promise.resolve();
    expect(batchSizes.length).toBe(callsBefore);
  });

  it('serves /api/catalog-page with limit=240, chunked D1 IN params (<=60), private no-cache wire header & ISO-HIT caching', async () => {
    const seededIds = Array.from({ length: 320 }, (_, i) => makeGlyph(i).id);
    const { db, maxInParams } = createMockD1(seededIds);
    const counts = Object.fromEntries(seededIds.map((id, i) => [id, 500 - i]));
    const fakeBoot: BootstrapPayload = { ok: true, stats: { totalDrawings: 50000, totalContributors: 1000, uniqueDrawn: 320 }, counts, atlas: {}, recentFeed: [] };
    const locals = { lang: 'en' as const, upstreamOrigin: 'https://sinosphere-sans.com', canonicalOrigin: 'https://sinosphere-sans.com', isProductionHost: true, db, bucket: null, ctx: null, bootstrapPromise: Promise.resolve(fakeBoot) };

    const res1 = await catalogPageGet({ url: new URL('https://sinosphere-sans.com/api/catalog-page?group=all&offset=72&limit=240'), locals } as never);
    expect(res1.status).toBe(200);
    expect(res1.headers.get('cache-control')).toBe('private, no-cache');
    const body1 = (await res1.json()) as { ok: boolean; items: GlyphMeta[]; atlas: Record<string, AtlasEntry>; limit: number; hasMore: boolean; incomplete: boolean };
    expect(body1.ok && body1.limit === 240 && body1.items.length === 240 && !body1.incomplete && body1.hasMore).toBe(true);
    expect(maxInParams()).toBeLessThanOrEqual(60);
    const drawnInPage = body1.items.filter((it) => (counts[it.id] || 0) > 0);
    expect(drawnInPage.length).toBeGreaterThan(100);
    expect(drawnInPage.every((it) => (body1.atlas[it.id]?.s?.length || 0) > 0)).toBe(true);

    const res2 = await catalogPageGet({ url: new URL('https://sinosphere-sans.com/api/catalog-page?group=all&offset=72&limit=240'), locals } as never);
    expect([res2.headers.get('x-cache'), res2.headers.get('cache-control')]).toEqual(['ISO-HIT', 'private, no-cache']);
  });
});
