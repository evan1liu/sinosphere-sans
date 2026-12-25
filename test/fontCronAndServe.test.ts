import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { calcTableChecksum } from '$lib/domain/sfntTables';
import { buildFontsToR2, FONT_MANIFEST_KEY, FONT_REGULAR_KEY } from '$lib/server/fontCron';
import { handleExtFontRequest, handleFontBinaryRequest, handleFontManifestRequest } from '$lib/server/fontServe';
import type {
  D1Database, D1PreparedStatement, R2Bucket, R2GetOptions, R2HTTPMetadata,
  R2MultipartUpload, R2Object, R2ObjectBody, R2PutOptions, R2Range, R2UploadedPart, WorkerEnv,
} from '$lib/server/api/d1Types';
import type { Stroke } from '$lib/types';

function createMockD1(): D1Database & { sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of ['0001_init.sql', '0004_letters_and_metrics.sql']) {
    sqlite.exec(fs.readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement & { _sql: string } => ({
    bind: (...args: unknown[]) => makeStmt(sql, args),
    first: async <T>() => { const r = sqlite.prepare(sql).get(...(params as never[])); return (r === undefined ? null : r) as T | null; },
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...(params as never[])) as T[], success: true }),
    run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...(params as never[])).changes) || 0 } }),
    _sql: sql,
  });
  return {
    sqlite,
    prepare: (sql: string) => makeStmt(sql),
    async batch<T>(stmts: D1PreparedStatement[]) {
      const out = [];
      for (const s of stmts) out.push(/^\s*SELECT\b/i.test((s as D1PreparedStatement & { _sql: string })._sql) ? await s.all<T>() : await s.run());
      return out as never;
    },
  };
}

interface StoredObj { bytes: Uint8Array; etag: string; httpMetadata?: R2HTTPMetadata; customMetadata?: Record<string, string>; uploaded: Date; }

function createMockR2() {
  const store = new Map<string, StoredObj>();
  let seq = 1;
  let multipartCreates = 0;
  const toBytes = (v: unknown): Uint8Array => {
    if (v instanceof Uint8Array) return v.slice();
    if (typeof v === 'string') return new TextEncoder().encode(v);
    if (v instanceof ArrayBuffer) return new Uint8Array(v).slice();
    if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice();
    return new Uint8Array(0);
  };
  const makeMeta = (key: string, o: StoredObj, range?: R2Range): R2Object => ({
    key, size: o.bytes.byteLength, etag: o.etag, httpEtag: `"${o.etag}"`,
    uploaded: o.uploaded, httpMetadata: o.httpMetadata, customMetadata: o.customMetadata, range,
  });
  const makeBody = (key: string, o: StoredObj, slice: Uint8Array, range?: R2Range): R2ObjectBody => ({
    ...makeMeta(key, o, range),
    body: new ReadableStream<Uint8Array>({ start(c) { c.enqueue(slice); c.close(); } }),
    async arrayBuffer() { return slice.slice().buffer; },
    async text() { return new TextDecoder().decode(slice); },
    async json<T>() { return JSON.parse(new TextDecoder().decode(slice)) as T; },
  });
  const bucket: R2Bucket = {
    async head(key) { const o = store.get(key); return o ? makeMeta(key, o) : null; },
    async get(key, opts?: R2GetOptions) {
      const o = store.get(key);
      if (!o) return null;
      const r = opts?.range && !(opts.range instanceof Headers) ? opts.range : undefined;
      if (r && 'offset' in r && typeof r.offset === 'number') {
        const end = typeof r.length === 'number' ? Math.min(o.bytes.length, r.offset + r.length) : o.bytes.length;
        return makeBody(key, o, o.bytes.subarray(r.offset, end), r);
      }
      return makeBody(key, o, o.bytes);
    },
    async put(key, value, opts?: R2PutOptions) {
      const o: StoredObj = {
        bytes: toBytes(value), etag: `etag_${seq++}`, uploaded: new Date('2026-12-25T00:00:00Z'),
        httpMetadata: opts?.httpMetadata instanceof Headers ? undefined : opts?.httpMetadata,
        customMetadata: opts?.customMetadata,
      };
      store.set(key, o);
      return makeMeta(key, o);
    },
    async createMultipartUpload(key, opts): Promise<R2MultipartUpload> {
      multipartCreates++;
      const parts = new Map<number, Uint8Array>();
      return {
        key, uploadId: `up_${seq++}`,
        async uploadPart(partNumber, value): Promise<R2UploadedPart> {
          parts.set(partNumber, toBytes(value));
          return { partNumber, etag: `p_${partNumber}_${seq++}` };
        },
        async complete(uploadedParts) {
          // Enforce Cloudflare R2 rule: all non-final parts identical size, final <= partSize.
          const ordered = uploadedParts.slice().sort((a, b) => a.partNumber - b.partNumber);
          const expectedSize = parts.get(ordered[0].partNumber)!.byteLength;
          let total = 0;
          for (let i = 0; i < ordered.length; i++) {
            const p = parts.get(ordered[i].partNumber)!;
            if (i < ordered.length - 1) expect(p.byteLength).toBe(expectedSize);
            else expect(p.byteLength).toBeLessThanOrEqual(expectedSize);
            total += p.byteLength;
          }
          const out = new Uint8Array(total);
          let off = 0;
          for (const up of ordered) { const p = parts.get(up.partNumber)!; out.set(p, off); off += p.byteLength; }
          const o: StoredObj = {
            bytes: out, etag: `mp_${seq++}`, uploaded: new Date('2026-12-25T00:00:00Z'),
            httpMetadata: opts?.httpMetadata instanceof Headers ? undefined : opts?.httpMetadata,
            customMetadata: opts?.customMetadata,
          };
          store.set(key, o);
          return makeMeta(key, o);
        },
        async abort() { parts.clear(); },
      };
    },
  };
  return { bucket, store, getMultipartCreates: () => multipartCreates };
}

function verifySfntIntegrity(ttf: Uint8Array) {
  expect(ttf.byteLength % 4).toBe(0);
  expect(calcTableChecksum(ttf)).toBe(0xb1b0afba);
  const dv = new DataView(ttf.buffer, ttf.byteOffset, ttf.byteLength);
  const numTables = dv.getUint16(4, false);
  expect(numTables).toBe(10);
  const tags: string[] = [];
  for (let i = 0; i < numTables; i++) {
    const p = 12 + i * 16;
    const tag = String.fromCharCode(ttf[p], ttf[p + 1], ttf[p + 2], ttf[p + 3]);
    tags.push(tag);
    const checksum = dv.getUint32(p + 4, false), offset = dv.getUint32(p + 8, false), length = dv.getUint32(p + 12, false);
    const slice = ttf.slice(offset, offset + length);
    if (tag === 'head') new DataView(slice.buffer).setUint32(8, 0, false);
    expect(calcTableChecksum(slice)).toBe(checksum);
  }
  expect(tags).toEqual(['OS/2', 'cmap', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'name', 'post']);
}

const SAMPLE_STROKES: Stroke[] = [[[200, 260], [800, 260]], [[500, 180], [500, 820]]];
const insertGlyph = (db: D1Database & { sqlite: DatabaseSync }, glyphId: string, char: string, count = 5) => {
  const meanJson = JSON.stringify(SAMPLE_STROKES);
  const atlas = JSON.stringify({ n: count, s: SAMPLE_STROKES, o: [0, 1], sh: 100, vc: 1, v: 7 });
  db.sqlite
    .prepare(`INSERT INTO glyphs (glyph_id, char, drawing_count, stroke_count, mean_strokes_json, atlas_json) VALUES (?, ?, ?, 2, ?, ?)`)
    .run(glyphId, char, count, meanJson, atlas);
};

describe('Streaming R2 Multipart font Cron & zero-copy /api/font.ttf delivery', () => {
  it('streams valid multi-part SFNT .ttf into R2, handles >65k splitting, skips unchanged builds, and serves /api/font.ttf', async () => {
    const db = createMockD1();
    const r2 = createMockR2();
    insertGlyph(db, 'U+3042', 'あ', 10);
    insertGlyph(db, 'U+4E00', '一', 8);
    insertGlyph(db, 'U+611B', '愛', 20);
    insertGlyph(db, 'U+AC00', '가', 6);
    insertGlyph(db, 'U+2000B', '𠀋', 2);
    insertGlyph(db, 'U+30EDE', '𰻞', 3);

    const env: WorkerEnv = { DB: db, FONT_BUCKET: r2.bucket };
    // Force real 3+ part multipart upload with tiny partSize=512 bytes
    const res1 = await buildFontsToR2(env, { partSize: 512, batchSize: 2, timestampMs: 1735689600000 });
    expect(res1.skipped).toBe(false);
    expect(r2.getMultipartCreates()).toBe(1);
    expect(res1.manifest.glyphCount).toBe(6);
    expect(res1.manifest.uniqueDrawn).toBe(6);
    expect(res1.manifest.totalDrawings).toBe(49);
    expect(res1.manifest.files.length).toBe(1);
    verifySfntIntegrity(r2.store.get(FONT_REGULAR_KEY)!.bytes);
    expect(r2.store.has(FONT_MANIFEST_KEY)).toBe(true);

    // Unchanged run skips cleanly without rebuilding
    const skipped = await buildFontsToR2(env, { partSize: 512 });
    expect(skipped.skipped).toBe(true);
    expect(skipped.reason).toBe('unchanged');

    // Multi-file split (Regular + Ext) when exceeding maxGlyphsPerFont
    const splitRes = await buildFontsToR2(env, { force: true, maxGlyphsPerFont: 4, partSize: 64 * 1024, timestampMs: 1735689600000 });
    expect(splitRes.skipped).toBe(false);
    expect(splitRes.manifest.files.map((f) => f.filename)).toEqual(['SinosphereSans-Regular.ttf', 'SinosphereSans-Ext.ttf']);
    verifySfntIntegrity(r2.store.get('SinosphereSans-Regular.ttf')!.bytes);
    verifySfntIntegrity(r2.store.get('SinosphereSans-Ext.ttf')!.bytes);

    // Serve /api/font-manifest
    const manRes = await handleFontManifestRequest(new Request('https://sinosphere-sans.com/api/font-manifest'), env);
    expect(manRes.status).toBe(200);
    expect((await manRes.json() as { glyphCount: number }).glyphCount).toBe(6);

    // HEAD /api/font.ttf (must NOT increment font_downloads)
    const headRes = await handleFontBinaryRequest(new Request('https://sinosphere-sans.com/api/font.ttf', { method: 'HEAD' }), env);
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-type')).toBe('font/ttf');
    expect(headRes.headers.get('content-disposition')).toBe('attachment; filename="SinosphereSans-Regular.ttf"');
    expect(headRes.headers.get('accept-ranges')).toBe('bytes');
    expect(headRes.headers.get('cache-control')).toBe('public, max-age=300, s-maxage=3600');
    const etag = headRes.headers.get('etag')!;
    expect(etag).toBeTruthy();

    // Conditional 304 (must NOT increment font_downloads)
    const res304 = await handleFontBinaryRequest(new Request('https://sinosphere-sans.com/api/font.ttf', { headers: { 'If-None-Match': etag } }), env);
    expect(res304.status).toBe(304);

    // Partial 206 Range probe (must NOT increment font_downloads)
    const res206 = await handleFontBinaryRequest(new Request('https://sinosphere-sans.com/api/font.ttf', { headers: { Range: 'bytes=0-15' } }), env);
    expect(res206.status).toBe(206);
    expect(res206.headers.get('content-range')).toMatch(/^bytes 0-15\/\d+$/);
    expect((await res206.arrayBuffer()).byteLength).toBe(16);

    // Unsatisfiable 416 Range
    const res416 = await handleFontBinaryRequest(new Request('https://sinosphere-sans.com/api/font.ttf', { headers: { Range: 'bytes=9999999-99999999' } }), env);
    expect(res416.status).toBe(416);

    const beforeCount = db.sqlite.prepare("SELECT count FROM site_metrics WHERE key = 'font_downloads'").get() as { count: number } | undefined;
    expect(beforeCount).toBeUndefined();

    // Full GET 200 streams exact bytes and increments font_downloads once
    const getRes = await handleFontBinaryRequest(new Request('https://sinosphere-sans.com/api/font.ttf'), env);
    expect(getRes.status).toBe(200);
    const body = new Uint8Array(await getRes.arrayBuffer());
    verifySfntIntegrity(body);
    const afterCount = db.sqlite.prepare("SELECT count FROM site_metrics WHERE key = 'font_downloads'").get() as { count: number };
    expect(afterCount.count).toBe(1);
  });

  it('strictly allowlists /api/ext-font/v1/[file], returns immutable headers, and hits caches.default', async () => {
    const r2 = createMockR2();
    await r2.bucket.put('ext-font/v1/20000.woff2', new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01]));
    await r2.bucket.put('ext-font/v1/ext.css', '@font-face { font-family: "SinosphereExt"; }');
    await r2.bucket.put('ext-font/v1/OFL.txt', 'SIL OPEN FONT LICENSE Version 1.1');

    const origCaches = (globalThis as { caches?: unknown }).caches;
    const edgeStore = new Map<string, Response>();
    let r2Reads = 0;
    const origGet = r2.bucket.get.bind(r2.bucket);
    r2.bucket.get = (k, o) => { r2Reads++; return origGet(k, o); };
    (globalThis as { caches?: unknown }).caches = {
      default: {
        async match(req: Request) { return edgeStore.get(req.url)?.clone(); },
        async put(req: Request, res: Response) { edgeStore.set(req.url, res.clone()); },
        async delete(req: Request) { return edgeStore.delete(req.url); },
      },
    };
    try {
      const bg: Promise<unknown>[] = [];
      const ctx = { waitUntil(p: Promise<unknown>) { bg.push(p); } };
      const env: WorkerEnv = { FONT_BUCKET: r2.bucket };

      for (const bad of ['../secret', '20000.ttf', '2000A.woff2', '2000.woff2', 'evil.js', 'ofl.txt']) {
        expect((await handleExtFontRequest(new Request(`https://sinosphere-sans.com/api/ext-font/v1/${bad}`), env, ctx, bad)).status).toBe(404);
      }
      expect(r2Reads).toBe(0);

      const woff = await handleExtFontRequest(new Request('https://sinosphere-sans.com/api/ext-font/v1/20000.woff2'), env, ctx, '20000.woff2');
      expect(woff.status).toBe(200);
      expect(woff.headers.get('content-type')).toBe('font/woff2');
      expect(woff.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
      expect(woff.headers.get('access-control-allow-origin')).toBe('*');
      expect(new Uint8Array(await woff.arrayBuffer())).toEqual(new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01]));
      await Promise.all(bg);
      expect(r2Reads).toBe(1);

      const woffHit = await handleExtFontRequest(new Request('https://sinosphere-sans.com/api/ext-font/v1/20000.woff2'), env, ctx, '20000.woff2');
      expect(woffHit.status).toBe(200);
      expect(woffHit.headers.get('x-cache')).toBe('EDGE-HIT');
      expect(r2Reads).toBe(1);

      const css = await handleExtFontRequest(new Request('https://sinosphere-sans.com/api/ext-font/v1/ext.css'), env, ctx, 'ext.css');
      expect(css.status).toBe(200);
      expect(css.headers.get('content-type')).toBe('text/css; charset=utf-8');

      const ofl = await handleExtFontRequest(new Request('https://sinosphere-sans.com/api/ext-font/v1/OFL.txt'), env, ctx, 'OFL.txt');
      expect(ofl.status).toBe(200);
      expect(ofl.headers.get('content-type')).toBe('text/plain; charset=utf-8');

      const opt = await handleExtFontRequest(new Request('https://sinosphere-sans.com/api/ext-font/v1/ext.css', { method: 'OPTIONS' }), env, ctx, 'ext.css');
      expect(opt.status).toBe(204);
      expect((await handleExtFontRequest(new Request('https://sinosphere-sans.com/api/ext-font/v1/20900.woff2'), env, ctx, '20900.woff2')).status).toBe(404);
    } finally {
      (globalThis as { caches?: unknown }).caches = origCaches;
    }
  });
});
