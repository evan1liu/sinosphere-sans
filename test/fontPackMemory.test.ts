import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { FONT_PACK_KEY } from '$lib/domain/fontParts';
import { handleApiRequest, resetWorkerCachesForTest } from '$lib/server/api/router';
import {
  ISO_CACHE_MAX_ENTRY_CHARS,
  ISO_CACHE_MAX_TOTAL_CHARS,
  isoCache,
  setIsoCacheEntry,
} from '$lib/server/api/routerCache';
import { createFontPackJsonStream, queryFontPack, queryFontPackPage } from '$lib/server/api/storeQueries';
import { buildFontsToR2 } from '$lib/server/fontCron';
import type {
  D1Database, D1PreparedStatement, R2Bucket, R2MultipartUpload, R2Object, R2ObjectBody, R2UploadedPart, WorkerEnv,
} from '$lib/server/api/d1Types';
import type { Stroke } from '$lib/types';

function createTrackedD1() {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of ['0001_init.sql', '0004_letters_and_metrics.sql', '0005_perf_indexes.sql']) {
    sqlite.exec(fs.readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const sqlLog: string[] = [];
  let failAll = false;
  let failNextAllCount = 0;
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement & { _sql: string } => ({
    bind: (...args: unknown[]) => makeStmt(sql, args),
    first: async <T>() => {
      sqlLog.push(sql);
      if (failAll) throw new Error('D1_ERROR: simulated outage');
      const r = sqlite.prepare(sql).get(...(params as never[]));
      return (r === undefined ? null : r) as T | null;
    },
    all: async <T>() => {
      sqlLog.push(sql);
      if (failAll) throw new Error('D1_ERROR: simulated outage');
      if (failNextAllCount > 0) {
        failNextAllCount--;
        throw new Error('D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.');
      }
      return { results: sqlite.prepare(sql).all(...(params as never[])) as T[], success: true };
    },
    run: async () => {
      sqlLog.push(sql);
      if (failAll) throw new Error('D1_ERROR: simulated outage');
      return { success: true, meta: { changes: Number(sqlite.prepare(sql).run(...(params as never[])).changes) || 0 } };
    },
    _sql: sql,
  });
  const db: D1Database & {
    sqlite: DatabaseSync;
    sqlLog: string[];
    setFailAll: (v: boolean) => void;
    setFailNextAll: (n: number) => void;
  } = {
    sqlite,
    sqlLog,
    setFailAll: (v: boolean) => { failAll = v; },
    setFailNextAll: (n: number) => { failNextAllCount = n; },
    prepare: (sql: string) => makeStmt(sql),
    async batch<T>(stmts: D1PreparedStatement[]) {
      const out = [];
      for (const s of stmts) out.push(/^\s*SELECT\b/i.test((s as D1PreparedStatement & { _sql: string })._sql) ? await s.all<T>() : await s.run());
      return out as never;
    },
  };
  return db;
}

function createMockR2() {
  const store = new Map<string, { bytes: Uint8Array; etag: string; uploaded: Date }>();
  let seq = 1, getCalls = 0, headCalls = 0, multipartCreates = 0;
  const toBytes = (v: unknown): Uint8Array =>
    v instanceof Uint8Array ? v.slice() : typeof v === 'string' ? new TextEncoder().encode(v) : new Uint8Array(0);
  const meta = (key: string, o: { bytes: Uint8Array; etag: string; uploaded: Date }): R2Object => ({
    key, size: o.bytes.byteLength, etag: o.etag, httpEtag: `"${o.etag}"`, uploaded: o.uploaded,
  });
  const bucket: R2Bucket = {
    async head(key) { headCalls++; const o = store.get(key); return o ? meta(key, o) : null; },
    async get(key) {
      getCalls++;
      const o = store.get(key);
      if (!o) return null;
      return {
        ...meta(key, o),
        body: new ReadableStream<Uint8Array>({ start(c) { c.enqueue(o.bytes); c.close(); } }),
        async arrayBuffer() { return o.bytes.slice().buffer; },
        async text() { return new TextDecoder().decode(o.bytes); },
        async json<T>() { return JSON.parse(new TextDecoder().decode(o.bytes)) as T; },
      } as R2ObjectBody;
    },
    async put(key, value) {
      const o = { bytes: toBytes(value), etag: `e${seq++}`, uploaded: new Date('2026-12-28T00:00:00Z') };
      store.set(key, o);
      return meta(key, o);
    },
    async createMultipartUpload(key): Promise<R2MultipartUpload> {
      multipartCreates++;
      const parts = new Map<number, Uint8Array>();
      return {
        key, uploadId: `up_${seq++}`,
        async uploadPart(partNumber, value): Promise<R2UploadedPart> {
          parts.set(partNumber, toBytes(value));
          return { partNumber, etag: `p_${partNumber}_${seq++}` };
        },
        async complete(uploadedParts) {
          const ordered = uploadedParts.slice().sort((a, b) => a.partNumber - b.partNumber);
          const total = ordered.reduce((s, p) => s + parts.get(p.partNumber)!.byteLength, 0);
          const out = new Uint8Array(total);
          let off = 0;
          for (const up of ordered) { const b = parts.get(up.partNumber)!; out.set(b, off); off += b.byteLength; }
          const o = { bytes: out, etag: `mp_${seq++}`, uploaded: new Date('2026-12-28T00:00:00Z') };
          store.set(key, o);
          return meta(key, o);
        },
        async abort() { parts.clear(); },
      };
    },
  };
  return { bucket, store, counts: () => ({ getCalls, headCalls, multipartCreates }) };
}

const SAMPLE_STROKES: Stroke[] = [[[200, 260], [800, 260]], [[500, 180], [500, 820]]];

function seedGlyphs(db: ReturnType<typeof createTrackedD1>, rows: Array<[string, string, number]>) {
  const stmt = db.sqlite.prepare(
    `INSERT INTO glyphs (glyph_id, char, drawing_count, stroke_count, mean_strokes_json) VALUES (?, ?, ?, 2, ?)`
  );
  const meanJson = JSON.stringify(SAMPLE_STROKES);
  for (const [id, ch, cnt] of rows) stmt.run(id, ch, cnt, meanJson);
}

describe('/api/font-pack constant-RAM streaming, R2 fast path, fontCron artifact & isoCache caps (#3616)', () => {
  it('paginates queryFontPackPage with bounded LIMIT keyset on (drawing_count DESC, glyph_id ASC) and streams valid multi-page JSON', async () => {
    const db = createTrackedD1();
    seedGlyphs(db, [
      ['U+4E00', '一', 10],
      ['U+4E03', '七', 5],
      ['U+4E01', '丁', 5],
      ['U+4E09', '三', 5],
      ['U+4E0A', '上', 2],
      ['U+4E0B', '下', 1],
      ['U+4E0D', '不', 0], // excluded
    ]);

    const seenIds: string[] = [];
    let pages = 0;
    for (let cursor = null as Awaited<ReturnType<typeof queryFontPackPage>>['nextCursor']; ;) {
      const page = await queryFontPackPage(db, { cursor, pageSize: 2 });
      pages++;
      seenIds.push(...page.glyphs.map((g) => g.id));
      if (!page.hasMore || !page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(pages).toBe(4); // 6 rows / pageSize 2 -> 3 full pages + 1 terminating empty page
    expect(seenIds).toEqual(['U+4E00', 'U+4E01', 'U+4E03', 'U+4E09', 'U+4E0A', 'U+4E0B']);
    expect(db.sqlLog.every((q) => /\bLIMIT\s+\?/i.test(q) && q.includes('mean_strokes_json') && !q.includes('atlas_json'))).toBe(true);
    expect(db.sqlLog.some((q) => /UNION ALL/i.test(q))).toBe(false);

    // Transient D1 10s-window overload retries cleanly instead of aborting the stream
    db.setFailNextAll(1);
    const retried = await queryFontPackPage(db, { cursor: null, pageSize: 2 });
    expect(retried.glyphs.map((g) => g.id)).toEqual(['U+4E00', 'U+4E01']);

    // Pull-based ReadableStream across multiple pages produces exact {"ok":true,"glyphs":[{id,c,s}],"count":N}
    const first = await queryFontPackPage(db, { cursor: null, pageSize: 2 });
    const stream = createFontPackJsonStream(db, first, 2);
    const chunks: string[] = [];
    const dec = new TextDecoder();
    const reader = stream.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(dec.decode(value, { stream: true }));
    }
    chunks.push(dec.decode());
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    const parsed = JSON.parse(chunks.join('')) as { ok: true; glyphs: Array<{ id: string; c: string; s: Stroke[] }>; count: number };
    expect(parsed.ok).toBe(true);
    expect(parsed.count).toBe(6);
    expect(parsed.glyphs.map((g) => g.id)).toEqual(seenIds);
    expect(parsed.glyphs[0]).toEqual({ id: 'U+4E00', c: '一', s: SAMPLE_STROKES });
    expect(await queryFontPack(db, { pageSize: 2 })).toEqual({ ok: true, count: 6, glyphs: parsed.glyphs });
  });

  it('serves /api/font-pack via R2 zero-copy fast path (HEAD, 304, D1-outage resilience), builds font-pack.json in fontCron, and falls back to D1 streaming', async () => {
    resetWorkerCachesForTest();
    const db = createTrackedD1();
    const r2 = createMockR2();
    seedGlyphs(db, [
      ['U+4E00', '一', 8],
      ['U+611B', '愛', 20],
      ['U+2000B', '𠀋', 3],
      ['U+3D000', String.fromCodePoint(0x3d000), 2],
    ]);
    const env: WorkerEnv = { DB: db, FONT_BUCKET: r2.bucket };

    // 1. Before R2 artifact exists: D1 streaming fallback (X-Cache: BYPASS) and NEVER writes isoCache
    const d1Res = await handleApiRequest(new Request('https://sinosphere-sans.com/api/font-pack'), env);
    expect(d1Res.status).toBe(200);
    expect(d1Res.headers.get('x-cache')).toBe('BYPASS');
    expect(d1Res.headers.get('cache-control')).toBe('private, no-cache');
    const d1Json = (await d1Res.json()) as { ok: true; count: number; glyphs: Array<{ id: string }> };
    expect(d1Json.ok && d1Json.count === 4).toBe(true);
    expect(isoCache.has('/api/font-pack')).toBe(false);

    // 2. fontCron streams font-pack.json in the existing glyph pass (multipart with small partSize) and records manifest.fontPack
    const cron = await buildFontsToR2(env, { partSize: 512, batchSize: 2, timestampMs: 1735689600000 });
    expect(cron.skipped).toBe(false);
    expect(cron.manifest.fontPack?.key).toBe(FONT_PACK_KEY);
    expect(cron.manifest.fontPack?.sizeBytes).toBe(r2.store.get(FONT_PACK_KEY)!.bytes.byteLength);
    const r2Pack = JSON.parse(new TextDecoder().decode(r2.store.get(FONT_PACK_KEY)!.bytes)) as { ok: true; count: number; glyphs: Array<{ id: string; c: string; s: Stroke[] }> };
    expect(r2Pack.ok && r2Pack.count === 4).toBe(true);
    expect(new Set(r2Pack.glyphs.map((g) => g.id))).toEqual(new Set(['U+4E00', 'U+611B', 'U+2000B', 'U+3D000']));

    // 3. R2 zero-copy fast path survives full D1 outage, supports HEAD without bucket.get(), and honors ETag/304
    db.setFailAll(true);
    const beforeCounts = r2.counts();
    const headRes = await handleApiRequest(new Request('https://sinosphere-sans.com/api/font-pack', { method: 'HEAD' }), env);
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('x-cache')).toBe('R2-HIT');
    expect(headRes.headers.get('content-length')).toBe(String(cron.manifest.fontPack!.sizeBytes));
    expect(r2.counts().getCalls).toBe(beforeCounts.getCalls);
    const etag = headRes.headers.get('etag')!;
    expect(etag).toBeTruthy();

    const notMod = await handleApiRequest(new Request('https://sinosphere-sans.com/api/font-pack', { headers: { 'If-None-Match': etag } }), env);
    expect(notMod.status).toBe(304);
    expect(notMod.headers.get('x-cache')).toBe('R2-HIT');
    expect(r2.counts().getCalls).toBe(beforeCounts.getCalls);

    const r2Res = await handleApiRequest(new Request('https://sinosphere-sans.com/api/font-pack?download=1'), env);
    expect(r2Res.status).toBe(200);
    expect(r2Res.headers.get('x-cache')).toBe('R2-HIT');
    expect(((await r2Res.json()) as { count: number }).count).toBe(4);
    expect(isoCache.has('/api/font-pack')).toBe(false);
  });

  it('enforces isoCache 4M per-entry and 16M total character LRU ceilings', () => {
    resetWorkerCachesForTest();
    expect(ISO_CACHE_MAX_ENTRY_CHARS).toBe(4 * 1024 * 1024);
    expect(ISO_CACHE_MAX_TOTAL_CHARS).toBe(16 * 1024 * 1024);

    // Oversized single entry (> 4M chars) is rejected and clears any prior cached value for that key
    expect(setIsoCacheEntry('/api/huge', 'small', 60_000)).toBe(true);
    expect(isoCache.has('/api/huge')).toBe(true);
    expect(setIsoCacheEntry('/api/huge', 'x'.repeat(ISO_CACHE_MAX_ENTRY_CHARS + 1), 60_000)).toBe(false);
    expect(isoCache.has('/api/huge')).toBe(false);

    // Inserting 5 x 4M entries (20M > 16M) evicts the oldest LRU entry so total stays <= 16M
    const chunk = 'a'.repeat(ISO_CACHE_MAX_ENTRY_CHARS);
    for (let i = 1; i <= 5; i++) {
      expect(setIsoCacheEntry(`/api/k${i}`, chunk, 60_000)).toBe(true);
    }
    let total = 0;
    for (const e of isoCache.values()) total += e.body.length;
    expect(total).toBeLessThanOrEqual(ISO_CACHE_MAX_TOTAL_CHARS);
    expect(isoCache.has('/api/k1')).toBe(false);
    expect(isoCache.has('/api/k5')).toBe(true);
    expect(isoCache.size).toBe(4);
  });
});
