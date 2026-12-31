import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { crc32 as nodeCrc32 } from 'node:zlib';
import { crc32Bytes, crc32Combine } from '$lib/domain/crc32';
import { calcTableChecksum } from '$lib/domain/sfntTables';
import {
  FONT_BUILD_LOCK_KEY, FONT_CSS_KEY, FONT_MANIFEST_KEY, FONT_REGULAR_KEY, FONT_ZIP_KEY,
  R2ZipStream, buildFontsToR2, classifyFontPart, runHourlyFontCron,
} from '$lib/server/fontCron';
import {
  MAX_EDGE_CACHE_BYTES, handleExtFontRequest, handleFontBinaryRequest, handleFontCssRequest,
  handleFontFileRequest, handleFontManifestRequest, handleFontZipRequest,
} from '$lib/server/fontServe';
import { handleScheduled } from '$lib/server/scheduled';
import type {
  D1Database, D1PreparedStatement, R2Bucket, R2GetOptions, R2HTTPMetadata,
  R2MultipartUpload, R2Object, R2ObjectBody, R2PutOptions, R2Range, R2UploadedPart, WorkerEnv,
} from '$lib/server/api/d1Types';
import type { Stroke } from '$lib/types';

function createMockD1(): D1Database & { sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of ['0001_init.sql', '0004_letters_and_metrics.sql', '0007_drawing_stroke_count.sql', '0008_drawing_meta_blob.sql']) {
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

function parseCmap12(ttf: Uint8Array): (cp: number) => number {
  const dv = new DataView(ttf.buffer, ttf.byteOffset, ttf.byteLength);
  let cmapOff = -1;
  for (let i = 0, n = dv.getUint16(4, false); i < n; i++) {
    const p = 12 + i * 16;
    if (String.fromCharCode(ttf[p], ttf[p + 1], ttf[p + 2], ttf[p + 3]) === 'cmap') { cmapOff = dv.getUint32(p + 8, false); break; }
  }
  expect(cmapOff).toBeGreaterThan(0);
  let f12 = -1;
  for (let i = 0, n = dv.getUint16(cmapOff + 2, false); i < n; i++) {
    const off = cmapOff + dv.getUint32(cmapOff + 8 + i * 8, false);
    if (dv.getUint16(off, false) === 12) { f12 = off; break; }
  }
  expect(f12).toBeGreaterThan(0);
  return (cp: number) => {
    for (let i = 0, n = dv.getUint32(f12 + 12, false); i < n; i++) {
      const p = f12 + 16 + i * 12, s = dv.getUint32(p, false), e = dv.getUint32(p + 4, false);
      if (cp >= s && cp <= e) return dv.getUint32(p + 8, false) + (cp - s);
    }
    return 0;
  };
}

function parseAndVerifyStoreZip(zip: Uint8Array): Map<string, Uint8Array> {
  const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const eocdOff = zip.byteLength - 22;
  expect(dv.getUint32(eocdOff, true)).toBe(0x06054b50);
  const entryCount = dv.getUint16(eocdOff + 10, true);
  const cdSize = dv.getUint32(eocdOff + 12, true), cdOff = dv.getUint32(eocdOff + 16, true);
  expect(cdOff + cdSize).toBe(eocdOff);
  const out = new Map<string, Uint8Array>(), dec = new TextDecoder();
  let pos = cdOff;
  for (let i = 0; i < entryCount; i++) {
    expect(dv.getUint32(pos, true)).toBe(0x02014b50);
    const flags = dv.getUint16(pos + 8, true), method = dv.getUint16(pos + 10, true);
    const crc = dv.getUint32(pos + 16, true), comp = dv.getUint32(pos + 20, true), uncomp = dv.getUint32(pos + 24, true);
    const nameLen = dv.getUint16(pos + 28, true), extraLen = dv.getUint16(pos + 30, true), cmtLen = dv.getUint16(pos + 32, true);
    const localOff = dv.getUint32(pos + 42, true);
    const name = dec.decode(zip.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + cmtLen;
    expect(method).toBe(0);
    expect(comp).toBe(uncomp);
    expect(dv.getUint32(localOff, true)).toBe(0x04034b50);
    const lNameLen = dv.getUint16(localOff + 26, true), lExtraLen = dv.getUint16(localOff + 28, true);
    expect(dec.decode(zip.subarray(localOff + 30, localOff + 30 + lNameLen))).toBe(name);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const data = zip.subarray(dataStart, dataStart + comp);
    if ((flags & 0x0008) === 0) {
      expect([dv.getUint32(localOff + 14, true), dv.getUint32(localOff + 18, true), dv.getUint32(localOff + 22, true)]).toEqual([crc, comp, uncomp]);
    } else {
      const dd = dataStart + comp;
      expect([dv.getUint32(dd, true), dv.getUint32(dd + 4, true), dv.getUint32(dd + 8, true), dv.getUint32(dd + 12, true)]).toEqual([0x08074b50, crc, comp, uncomp]);
    }
    expect(nodeCrc32(data) >>> 0).toBe(crc);
    out.set(name, data);
  }
  expect(pos).toBe(cdOff + cdSize);
  return out;
}

const SAMPLE_STROKES: Stroke[] = [[[200, 260], [800, 260]], [[500, 180], [500, 820]]];
const insertGlyph = (db: D1Database & { sqlite: DatabaseSync }, glyphId: string, char: string, count = 5) => {
  const meanJson = JSON.stringify(SAMPLE_STROKES);
  const atlas = JSON.stringify({ n: count, s: SAMPLE_STROKES, o: [0, 1], sh: 100, vc: 1, v: 7 });
  db.sqlite
    .prepare(`INSERT INTO glyphs (glyph_id, char, drawing_count, stroke_count, mean_strokes_json, atlas_json) VALUES (?, ?, ?, 2, ?, ?)`)
    .run(glyphId, char, count, meanJson, atlas);
};

describe('Streaming R2 Multipart semantic 4-part font Cron, STORE ZIP & serving endpoints', () => {
  it('builds deterministic 4-part semantic .ttf files + valid STORE .zip, excludes non-Unicode IDs, skips unchanged builds, and serves all endpoints', async () => {
    const db = createMockD1();
    const r2 = createMockR2();
    insertGlyph(db, 'U+3042', 'あ', 10);
    insertGlyph(db, 'U+4E00', '一', 8);
    insertGlyph(db, 'U+611B', '愛', 20);
    insertGlyph(db, 'U+AC00', '가', 6);
    insertGlyph(db, 'U+FA11', '﨑', 4);
    insertGlyph(db, 'U+2000B', '𠀋', 2);
    insertGlyph(db, 'U+2F800', '丽', 1);
    insertGlyph(db, 'U+30EDE', '𰻞', 3);
    insertGlyph(db, 'U+323B0', String.fromCodePoint(0x323b0), 2);
    insertGlyph(db, 'U+17000', String.fromCodePoint(0x17000), 3);
    insertGlyph(db, 'U+18E00', String.fromCodePoint(0x18e00), 2);
    insertGlyph(db, 'U+3D000', String.fromCodePoint(0x3d000), 5);
    insertGlyph(db, 'JGW-0001', '甲', 99); // Future non-Unicode Oracle Bone row -> must be excluded

    const env: WorkerEnv = { DB: db, FONT_BUCKET: r2.bucket };
    const res1 = await runHourlyFontCron(env, { partSize: 512, batchSize: 2, timestampMs: 1735689600000 });
    expect(res1.skipped).toBe(false);
    expect(r2.getMultipartCreates()).toBeGreaterThanOrEqual(5);
    expect(res1.manifest.glyphCount).toBe(12);
    expect(res1.manifest.uniqueDrawn).toBe(12);
    expect(res1.manifest.totalDrawings).toBe(66);
    expect(res1.manifest.parts.map((p) => [p.id, p.filename, p.glyphCount])).toEqual([
      ['regular', 'SinosphereSans-Regular.ttf', 5],
      ['ext-a', 'SinosphereSans-ExtA.ttf', 2],
      ['ext-b', 'SinosphereSans-ExtB.ttf', 2],
      ['historical', 'SinosphereSans-Historical.ttf', 3],
    ]);
    expect(res1.manifest.parts.every((p) => p.unicodeRangeCss.startsWith('U+'))).toBe(true);
    expect(res1.manifest.files).toEqual(res1.manifest.parts);
    expect(res1.manifest.zip?.filename).toBe(FONT_ZIP_KEY);
    expect(r2.store.has(FONT_MANIFEST_KEY) && r2.store.has(FONT_CSS_KEY) && r2.store.has(FONT_ZIP_KEY)).toBe(true);

    for (const part of res1.manifest.parts) verifySfntIntegrity(r2.store.get(part.key)!.bytes);
    expect(parseCmap12(r2.store.get('SinosphereSans-Regular.ttf')!.bytes)(0xfa11)).toBeGreaterThan(1);
    expect(parseCmap12(r2.store.get('SinosphereSans-Regular.ttf')!.bytes)(0x7532)).toBe(0);
    expect(parseCmap12(r2.store.get('SinosphereSans-ExtA.ttf')!.bytes)(0x2000b)).toBeGreaterThan(1);
    expect(parseCmap12(r2.store.get('SinosphereSans-ExtA.ttf')!.bytes)(0x2f800)).toBeGreaterThan(1);
    expect(parseCmap12(r2.store.get('SinosphereSans-ExtB.ttf')!.bytes)(0x30ede)).toBeGreaterThan(1);
    expect(parseCmap12(r2.store.get('SinosphereSans-ExtB.ttf')!.bytes)(0x323b0)).toBeGreaterThan(1);
    expect(parseCmap12(r2.store.get('SinosphereSans-Historical.ttf')!.bytes)(0x17000)).toBeGreaterThan(1);
    expect(parseCmap12(r2.store.get('SinosphereSans-Historical.ttf')!.bytes)(0x18e00)).toBeGreaterThan(1);
    expect(parseCmap12(r2.store.get('SinosphereSans-Historical.ttf')!.bytes)(0x3d000)).toBeGreaterThan(1);

    const zipBytes = r2.store.get(FONT_ZIP_KEY)!.bytes;
    const zipEntries = parseAndVerifyStoreZip(zipBytes);
    expect(Array.from(zipEntries.keys())).toEqual([
      'README.txt', 'LICENSE-CC0.txt', 'sinosphere-sans.css',
      'SinosphereSans-Regular.ttf', 'SinosphereSans-ExtA.ttf', 'SinosphereSans-ExtB.ttf', 'SinosphereSans-Historical.ttf',
    ]);
    const zipCss = new TextDecoder().decode(zipEntries.get('sinosphere-sans.css')!);
    expect(zipCss).toContain("font-family: 'Sinosphere Sans';");
    expect(zipCss).toContain("url('./SinosphereSans-Historical.ttf') format('truetype')");
    expect(new TextDecoder().decode(zipEntries.get('LICENSE-CC0.txt')!)).toContain('CC0 1.0 Universal');
    for (const part of res1.manifest.parts) {
      expect(zipEntries.get(part.filename)!).toEqual(r2.store.get(part.key)!.bytes);
      verifySfntIntegrity(zipEntries.get(part.filename)!);
    }

    const skipped = await buildFontsToR2(env, { partSize: 512 });
    expect(skipped.skipped).toBe(true);
    expect(skipped.reason).toBe('unchanged');

    // Only non-empty semantic parts are emitted
    const db2 = createMockD1(), r2b = createMockR2();
    insertGlyph(db2, 'U+4E00', '一', 5);
    insertGlyph(db2, 'U+3D000', String.fromCodePoint(0x3d000), 3);
    const partialRes = await runHourlyFontCron({ DB: db2, FONT_BUCKET: r2b.bucket }, { partSize: 64 * 1024, timestampMs: 1735689600000 });
    expect(partialRes.manifest.parts.map((p) => p.id)).toEqual(['regular', 'historical']);
    expect(r2b.store.has('SinosphereSans-ExtA.ttf') || r2b.store.has('SinosphereSans-ExtB.ttf')).toBe(false);

    // /api/font-manifest + backward-compatible /api/font.ttf (HEAD/304/206/416/GET)
    const manRes = await handleFontManifestRequest(new Request('https://sinosphere-sans.com/api/font-manifest'), env);
    expect(manRes.status).toBe(200);
    expect((await manRes.json() as { glyphCount: number }).glyphCount).toBe(12);

    const headRes = await handleFontBinaryRequest(new Request('https://sinosphere-sans.com/api/font.ttf', { method: 'HEAD' }), env);
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-type')).toBe('font/ttf');
    expect(headRes.headers.get('content-disposition')).toBe('attachment; filename="SinosphereSans-Regular.ttf"');
    const etag = headRes.headers.get('etag')!;
    expect((await handleFontBinaryRequest(new Request('https://sinosphere-sans.com/api/font.ttf', { headers: { 'If-None-Match': etag } }), env)).status).toBe(304);
    const res206 = await handleFontBinaryRequest(new Request('https://sinosphere-sans.com/api/font.ttf', { headers: { Range: 'bytes=0-15' } }), env);
    expect(res206.status).toBe(206);
    expect((await res206.arrayBuffer()).byteLength).toBe(16);
    expect((await handleFontBinaryRequest(new Request('https://sinosphere-sans.com/api/font.ttf', { headers: { Range: 'bytes=9999999-99999999' } }), env)).status).toBe(416);
    expect(db.sqlite.prepare("SELECT count FROM site_metrics WHERE key = 'font_downloads'").get()).toBeUndefined();

    const getRes = await handleFontBinaryRequest(new Request('https://sinosphere-sans.com/api/font.ttf'), env);
    expect(getRes.status).toBe(200);
    expect(new Uint8Array(await getRes.arrayBuffer())).toEqual(r2.store.get(FONT_REGULAR_KEY)!.bytes);

    // /api/font.zip, /api/font.css, /api/font/[file]
    const zipRes = await handleFontZipRequest(new Request('https://sinosphere-sans.com/api/font.zip'), env);
    expect(zipRes.status).toBe(200);
    expect(zipRes.headers.get('content-type')).toBe('application/zip');
    expect(zipRes.headers.get('content-disposition')).toBe('attachment; filename="SinosphereSans-Complete.zip"');
    expect(new Uint8Array(await zipRes.arrayBuffer())).toEqual(zipBytes);

    const cssRes = await handleFontCssRequest(new Request('https://sinosphere-sans.com/api/font.css'), env);
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get('content-type')).toBe('text/css; charset=utf-8');
    const hostedCss = await cssRes.text();
    expect(hostedCss).toContain("url('/api/font/SinosphereSans-Regular.ttf') format('truetype')");
    expect(hostedCss).toContain("url('/api/font/SinosphereSans-Historical.ttf') format('truetype')");

    const histRes = await handleFontFileRequest(new Request('https://sinosphere-sans.com/api/font/SinosphereSans-Historical.ttf'), env, null, 'SinosphereSans-Historical.ttf');
    expect(histRes.status).toBe(200);
    expect(histRes.headers.get('content-type')).toBe('font/ttf');
    expect(histRes.headers.get('content-disposition')).toBe('attachment; filename="SinosphereSans-Historical.ttf"');
    verifySfntIntegrity(new Uint8Array(await histRes.arrayBuffer()));

    expect((await handleFontFileRequest(new Request('https://sinosphere-sans.com/api/font/manifest.json'), env, null, 'manifest.json')).status).toBe(200);
    expect((await handleFontFileRequest(new Request('https://sinosphere-sans.com/api/font/sinosphere-sans.css'), env, null, 'sinosphere-sans.css')).status).toBe(200);
    for (const bad of ['../secret', 'evil.js', 'SinosphereSans-Other.ttf']) {
      expect((await handleFontFileRequest(new Request(`https://sinosphere-sans.com/api/font/${bad}`), env, null, bad)).status).toBe(404);
    }
    expect((db.sqlite.prepare("SELECT count FROM site_metrics WHERE key = 'font_downloads'").get() as { count: number }).count).toBe(3);
  });

  it('verifies crc32Combine, R2ZipStream data-descriptor fallback, and Edge-cached /api/font.zip delivery', async () => {
    const full = new Uint8Array(4099);
    for (let i = 0; i < full.length; i++) full[i] = (i * 131 + 17) & 0xff;
    expect(crc32Bytes(full)).toBe(nodeCrc32(full) >>> 0);
    for (const split of [0, 1, 172, 512, 1024, 4098, 4099]) {
      expect(crc32Combine(crc32Bytes(full.subarray(0, split)), crc32Bytes(full.subarray(split)), full.length - split)).toBe(nodeCrc32(full) >>> 0);
    }
    expect(classifyFontPart(0x3d000)).toBe('historical');

    const r2 = createMockR2();
    const zip = new R2ZipStream(r2.bucket, FONT_ZIP_KEY, { partSize: 512, timestampMs: 1735689600000, putOpts: { httpMetadata: { contentType: 'application/zip' } } });
    await zip.addStream('payload.bin', new ReadableStream<Uint8Array>({ start(c) { c.enqueue(full.subarray(0, 700)); c.enqueue(full.subarray(700)); c.close(); } }));
    await zip.finalize();
    expect(parseAndVerifyStoreZip(r2.store.get(FONT_ZIP_KEY)!.bytes).get('payload.bin')).toEqual(full);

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
      const miss = await handleFontZipRequest(new Request('https://sinosphere-sans.com/api/font.zip'), env, ctx);
      expect([miss.status, miss.headers.get('x-cache')]).toEqual([200, 'MISS']);
      const missBytes = new Uint8Array(await miss.arrayBuffer());
      await Promise.all(bg);
      expect(r2Reads).toBe(1);
      const hit = await handleFontZipRequest(new Request('https://sinosphere-sans.com/api/font.zip'), env, ctx);
      expect([hit.status, hit.headers.get('x-cache')]).toEqual([200, 'EDGE-HIT']);
      expect(new Uint8Array(await hit.arrayBuffer())).toEqual(missBytes);
      expect(r2Reads).toBe(1);
    } finally {
      (globalThis as { caches?: unknown }).caches = origCaches;
    }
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

  it('streams large R2 assets (> 4 MiB) without .tee(), returns 503 no-store on R2 failure, cancels 304/HEAD bodies, and guards fontCron with an R2 lease lock (#3617)', async () => {
    // 1. Large R2 asset (> MAX_EDGE_CACHE_BYTES) skips .tee() & edge.put and streams directly from R2
    const origCaches = (globalThis as { caches?: unknown }).caches;
    let edgePuts = 0;
    let teeCalled = false;
    let cancelCalls = 0;
    const bigSize = MAX_EDGE_CACHE_BYTES + 1024;
    const makeTrackedStream = (chunk: Uint8Array) => {
      const s = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(chunk); }, cancel() { cancelCalls++; } });
      const origTee = s.tee.bind(s);
      s.tee = () => { teeCalled = true; return origTee(); };
      return s;
    };
    const edgeStore = new Map<string, Response>();
    (globalThis as { caches?: unknown }).caches = {
      default: {
        async match(req: Request) {
          const h = edgeStore.get(req.url);
          if (!h) return undefined;
          return new Response(makeTrackedStream(new Uint8Array([1, 2, 3])), { status: h.status, headers: new Headers(h.headers) });
        },
        async put(req: Request, res: Response) { edgePuts++; edgeStore.set(req.url, res.clone()); },
        async delete(req: Request) { return edgeStore.delete(req.url); },
      },
    };
    let failR2 = false;
    const mockLargeBucket: R2Bucket = {
      async head(key) {
        if (failR2) throw new Error('R2 failure');
        return { key, size: bigSize, etag: 'big1', httpEtag: '"big1"', uploaded: new Date('2026-12-28T00:00:00Z') };
      },
      async get(key) {
        if (failR2) throw new Error('R2 failure');
        const chunk = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
        return {
          key, size: bigSize, etag: 'big1', httpEtag: '"big1"', uploaded: new Date('2026-12-28T00:00:00Z'),
          body: makeTrackedStream(chunk),
          async arrayBuffer() { return chunk.slice().buffer; },
          async text() { return '{}'; },
          async json<T>() { return {} as T; },
        };
      },
      async put() { throw new Error('unused'); },
      async createMultipartUpload() { throw new Error('unused'); },
    };
    try {
      const bg: Promise<unknown>[] = [];
      const ctx = { waitUntil(p: Promise<unknown>) { bg.push(p); } };
      const env: WorkerEnv = { FONT_BUCKET: mockLargeBucket };

      const largeRes = await handleFontZipRequest(new Request('https://sinosphere-sans.com/api/font.zip'), env, ctx);
      await Promise.all(bg.splice(0));
      expect(largeRes.status).toBe(200);
      expect(largeRes.headers.get('cache-control')).toBe('public, max-age=300, s-maxage=3600');
      expect(largeRes.headers.get('x-cache')).toBe('BYPASS');
      expect(teeCalled).toBe(false);
      expect(edgePuts).toBe(0);
      await largeRes.body?.cancel();

      // Cancel unused body on manifest 304/HEAD and ext-font/v1 304
      const beforeCancel = cancelCalls;
      expect((await handleFontManifestRequest(new Request('https://sinosphere-sans.com/api/font-manifest', { method: 'HEAD' }), env)).status).toBe(200);
      expect((await handleFontManifestRequest(new Request('https://sinosphere-sans.com/api/font-manifest', { headers: { 'If-None-Match': '"big1"' } }), env)).status).toBe(304);
      expect((await handleExtFontRequest(new Request('https://sinosphere-sans.com/api/ext-font/v1/ext.css', { headers: { 'If-None-Match': '"big1"' } }), env, ctx, 'ext.css')).status).toBe(304);
      expect(cancelCalls).toBe(beforeCancel + 3);

      // R2 errors return 503 with Cache-Control: no-store
      failR2 = true;
      for (const res of [
        await handleFontBinaryRequest(new Request('https://sinosphere-sans.com/api/font.ttf'), env, ctx),
        await handleFontBinaryRequest(new Request('https://sinosphere-sans.com/api/font.ttf', { method: 'HEAD' }), env, ctx),
        await handleFontManifestRequest(new Request('https://sinosphere-sans.com/api/font-manifest'), env),
        await handleExtFontRequest(new Request('https://sinosphere-sans.com/api/ext-font/v1/ext.css'), env, ctx, 'ext.css'),
      ]) {
        expect([res.status, res.headers.get('cache-control')]).toEqual([503, 'no-store']);
      }
    } finally {
      (globalThis as { caches?: unknown }).caches = origCaches;
    }

    // 2. Font cron R2 lease lock prevents overlapping builds, skips cleanly in scheduled.ts, and takes over stale leases
    const db = createMockD1();
    const r2 = createMockR2();
    r2.bucket.delete = async (keys) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) r2.store.delete(k);
    };
    insertGlyph(db, 'U+4E00', '一', 5);
    const env: WorkerEnv = { DB: db, FONT_BUCKET: r2.bucket };

    // Active lock -> buildFontsToR2 skips cleanly even with force: true, and handleScheduled does NOT throw (even with no manifest!)
    await r2.bucket.put(FONT_BUILD_LOCK_KEY, JSON.stringify({ token: 'other-run', trigger: 'admin', acquiredAt: Date.now(), expiresAt: Date.now() + 60_000 }));
    const lockedRes = await buildFontsToR2(env, { force: true, trigger: 'admin' });
    expect(lockedRes.ok).toBe(true);
    expect(lockedRes.skipped).toBe(true);
    expect(lockedRes.reason).toBe('locked');
    expect(r2.store.has(FONT_MANIFEST_KEY)).toBe(false);

    const cronTasks: Promise<unknown>[] = [];
    await handleScheduled({ cron: '0 * * * *' }, env, { waitUntil(p) { cronTasks.push(p); } });
    await expect(Promise.all(cronTasks)).resolves.toBeDefined();

    // Expired/stale lock is reclaimed and deleted in finally after build finishes
    await r2.bucket.put(FONT_BUILD_LOCK_KEY, JSON.stringify({ token: 'stale-run', trigger: 'cron', acquiredAt: 1, expiresAt: Date.now() - 1000 }));
    const built = await buildFontsToR2(env, { force: true, partSize: 64 * 1024 });
    expect(built.skipped).toBe(false);
    expect(built.manifest.glyphCount).toBe(1);
    expect(r2.store.has(FONT_BUILD_LOCK_KEY)).toBe(false);

    // Concurrent calls race safely: exactly one builds and one skips with reason 'locked'
    const [a, b] = await Promise.all([
      buildFontsToR2(env, { force: true, partSize: 64 * 1024 }),
      buildFontsToR2(env, { force: true, partSize: 64 * 1024 }),
    ]);
    expect([a.skipped, b.skipped].sort()).toEqual([false, true]);
    expect((a.skipped ? a.reason : b.reason)).toBe('locked');
    expect(r2.store.has(FONT_BUILD_LOCK_KEY)).toBe(false);
  });
});
