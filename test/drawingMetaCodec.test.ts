import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { compile } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';
import { readIndexCss } from './helpers/readCss';
import { fitBox } from '$lib/domain/strokeGeometry';
import { decodeStrokesPayload } from '$lib/domain/strokeCodec';
import {
  DRAWING_META_MAGIC_0, DRAWING_META_MAGIC_1, computeRawBbox, decodeDrawingMeta, encodeDrawingMeta,
  invertFitBox, isDrawingMetaBlob, parseOsFamily, parseUiLangFromHeaders, sanitizeDrawingMeta,
  type DrawingMeta, type StrokeTimingMeta,
} from '$lib/domain/drawingMetaCodec';
import { MAX_CAPTURE_STROKE_POINTS, StrokeCaptureSession, buildClientDrawingMeta, clientToBoxPoint, resolveSquareMeetRect } from '$lib/utils/strokeCapture';
import { handleApiRequest, resetWorkerCachesForTest } from '$lib/server/api/router';
import type { D1Database, D1PreparedStatement, WorkerEnv } from '$lib/server/api/d1Types';
import type { Point, Stroke } from '$lib/types';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS = [
  '0001_init.sql', '0002_sessions.sql', '0003_owner_idx.sql', '0004_letters_and_metrics.sql',
  '0005_perf_indexes.sql', '0006_daily_metrics.sql', '0007_drawing_stroke_count.sql', '0008_drawing_meta_blob.sql',
];
const ROUND_GLYPHS = ['U+5C71', 'U+6C34', 'U+706B', 'U+6728', 'U+91D1', 'U+571F', 'U+65E5', 'U+6708', 'U+4EBA', 'U+5FC3'];

const toD1RpcRow = <T>(row: T): T => {
  if (!row || typeof row !== 'object') return row;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row as Record<string, unknown>)) out[k] = v instanceof Uint8Array ? Array.from(v) : v;
  return out as T;
};

function createRpcD1(): D1Database & { sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of MIGRATIONS) sqlite.exec(fs.readFileSync(path.join(ROOT, 'migrations', f), 'utf8'));
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement & { _sql: string } => ({
    bind: (...args: unknown[]) => makeStmt(sql, args),
    first: async <T>() => { const r = sqlite.prepare(sql).get(...(params as never[])); return r === undefined ? null : toD1RpcRow(r as T); },
    all: async <T>() => ({ results: (sqlite.prepare(sql).all(...(params as never[])) as T[]).map(toD1RpcRow), success: true }),
    run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...(params as never[])).changes) || 0 } }),
    _sql: sql,
  });
  return {
    sqlite, prepare: (sql: string) => makeStmt(sql),
    async batch<T>(stmts: D1PreparedStatement[]) {
      const out = [];
      for (const s of stmts) out.push(/^\s*SELECT\b/i.test((s as D1PreparedStatement & { _sql: string })._sql) ? await s.all<T>() : await s.run());
      return out as never;
    },
  };
}

function makeRawStrokes(count: number, pts = 18, offsetX = 120, offsetY = 180, span = 460): Stroke[] {
  return Array.from({ length: count }, (_, s) => {
    const horiz = s % 2 === 0, base = offsetY + (s / Math.max(1, count - 1)) * span;
    return Array.from({ length: pts }, (_, i): Point => {
      const t = pts > 1 ? i / (pts - 1) : 0;
      const x = horiz ? offsetX + t * span : offsetX + ((s * 67) % span) + Math.sin(t * Math.PI) * 12;
      const y = horiz ? base + Math.sin(t * Math.PI) * 8 : offsetY + t * span;
      return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
    });
  });
}

function makeTiming(strokes: Stroke[], withStylus: boolean): StrokeTimingMeta[] {
  return strokes.map((st, s) => {
    const n = st.length, dt = Array.from({ length: n }, (_, i) => (i === 0 ? 0 : 8 + ((s + i) % 10)));
    if (!withStylus) return { gapMs: s === 0 ? 0 : 180 + s * 25, dt };
    return {
      gapMs: s === 0 ? 0 : 160 + s * 20, dt,
      pressure: Array.from({ length: n }, (_, i) => Math.round(280 + Math.sin((i / Math.max(1, n - 1)) * Math.PI) * 520)),
      tiltX: Array.from({ length: n }, (_, i) => 18 + Math.floor(i / 6)), tiltY: Array.from({ length: n }, (_, i) => -24 + Math.floor(i / 8)),
    };
  });
}

const withCf = (req: Request, country: string): Request => Object.assign(req, { cf: { country } });

describe('Rich Drawing Telemetry Codec (K1), fitBox Invertibility, StrokeCapture & Worker Persistence (#2841)', () => {
  it('losslessly round-trips mouse, touch, Apple Pencil, and legacy meta across all D1/Node shapes within byte budgets', () => {
    const strokes8 = makeRawStrokes(8, 18, 140.4, 210.7, 420), bbox = computeRawBbox(strokes8)!;
    const touchMeta: DrawingMeta = { pointerType: 'touch', surface: 'session', rawBbox: bbox, canvasCssW: 360, dpr10: 30, drawDurationMs: 4820, undoCount: 1, clearCount: 0, cfCountry: 'KR', uiLang: 'ko', osFamily: 'ios', strokesTiming: makeTiming(strokes8, false) };
    const penMeta: DrawingMeta = { pointerType: 'pen', surface: 'letter', rawBbox: bbox, canvasCssW: 340, dpr10: 20, drawDurationMs: 5340, undoCount: 2, clearCount: 1, cfCountry: 'JP', uiLang: 'ja', osFamily: 'ipados', strokesTiming: makeTiming(strokes8, true) };
    const mouseMeta: DrawingMeta = { pointerType: 'mouse', surface: 'quick_draw', rawBbox: [-12.5, 0, 1020.4, 999.9], canvasCssW: 340, dpr10: 20, drawDurationMs: 2150, undoCount: 0, clearCount: 0, cfCountry: 'TW', uiLang: 'zh-TW', osFamily: 'macos', strokesTiming: makeTiming(makeRawStrokes(4, 15), false) };
    const hkMeta: DrawingMeta = { pointerType: 'touch', surface: 'quick_draw', rawBbox: bbox, canvasCssW: 390, dpr10: 30, drawDurationMs: 1900, undoCount: 0, clearCount: 0, cfCountry: 'HK', uiLang: 'zh-HK', osFamily: 'ios', strokesTiming: [] };
    const legacyMeta: DrawingMeta = { pointerType: 'unknown', surface: 'unknown', rawBbox: bbox, canvasCssW: 0, dpr10: 0, drawDurationMs: 0, undoCount: 0, clearCount: 0, cfCountry: 'US', uiLang: 'en', osFamily: 'windows', strokesTiming: [] };
    for (const sample of [touchMeta, penMeta, mouseMeta, hkMeta, legacyMeta]) {
      const blob = encodeDrawingMeta(sample);
      expect([blob[0], blob[1]]).toEqual([DRAWING_META_MAGIC_0, DRAWING_META_MAGIC_1]);
      expect(isDrawingMetaBlob(blob)).toBe(true);
      for (const sh of [blob, Buffer.from(blob), blob.buffer.slice(0), new DataView(blob.buffer, blob.byteOffset, blob.byteLength), Array.from(blob)]) expect(decodeDrawingMeta(sh)).toEqual(sample);
    }
    const touchBytes = encodeDrawingMeta(touchMeta).byteLength, penBytes = encodeDrawingMeta(penMeta).byteLength;
    expect(touchBytes).toBeGreaterThanOrEqual(150); expect(touchBytes).toBeLessThanOrEqual(220);
    expect(penBytes).toBeGreaterThanOrEqual(350); expect(penBytes).toBeLessThanOrEqual(455);
    expect(encodeDrawingMeta(legacyMeta).byteLength).toBeLessThanOrEqual(20);
    for (const bad of [null, undefined, '', 'K1', new Uint8Array([0x4b, 0x31]), new Uint8Array([0x53, 0x32, 0, 0, 0]), new Uint8Array([0x4b, 0x31, 0xff, 0, 0]), [0x4b, 0x31, 0x30, 0x03, 0x00, 1, 0, 3, 10, 10, 1, 0, 0, 16, 99]]) expect(decodeDrawingMeta(bad)).toBeNull();
    expect(parseOsFamily('Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X)')).toBe('ipados');
    expect(parseOsFamily('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)')).toBe('ios');
    expect(parseOsFamily('Mozilla/5.0 (Linux; Android 14; Pixel 8)')).toBe('android');
    expect(parseOsFamily('Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)')).toBe('chromeos');
    expect(parseOsFamily('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('macos');
    expect(parseOsFamily('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('windows');
    expect(parseOsFamily('Mozilla/5.0 (X11; Linux x86_64; rv:124.0)')).toBe('linux');
    expect(parseOsFamily('')).toBe('unknown');
    expect(parseUiLangFromHeaders('ss_lang=zh-TW', 'en-US')).toBe('zh-TW');
    expect(parseUiLangFromHeaders('ss_lang=zh-HK', 'en-US')).toBe('zh-HK');
    expect(parseUiLangFromHeaders(null, 'ko-KR,ko;q=0.9')).toBe('ko');
    expect(parseUiLangFromHeaders(null, 'zh-Hant-HK')).toBe('zh-HK');
    expect(parseUiLangFromHeaders(null, 'zh-Hant-TW')).toBe('zh-TW');
    expect(parseUiLangFromHeaders(null, 'zh-CN')).toBe('zh-CN');
    expect(parseUiLangFromHeaders(null, 'fr-FR')).toBe('unknown');
  });

  it('inverts fitBox() via rawBbox and verifies StrokeCaptureSession coalesced events, cursive decimation, edits, Back/revisit & Svelte compilation', () => {
    for (const raw of [makeRawStrokes(4, 16, 40.3, 85.2, 220), makeRawStrokes(6, 12, 260.8, 310.4, 540), makeRawStrokes(3, 10, 12.1, 15.7, 940)]) {
      const dec = decodeDrawingMeta(encodeDrawingMeta(sanitizeDrawingMeta(null, raw)))!;
      const rec = invertFitBox(fitBox(raw), dec.rawBbox!);
      let maxErr = 0;
      for (let s = 0; s < raw.length; s++) for (let i = 0; i < raw[s].length; i++) maxErr = Math.max(maxErr, Math.abs(raw[s][i][0] - rec[s][i][0]), Math.abs(raw[s][i][1] - rec[s][i][1]));
      expect(dec.rawBbox).toEqual(computeRawBbox(raw)); expect(maxErr).toBeLessThanOrEqual(0.11);
    }

    const rect = { left: 0, top: 0, width: 360, height: 360 };
    const cap = new StrokeCaptureSession();
    cap.beginStroke({ clientX: 36, clientY: 36, pointerId: 1, timeStamp: 1000, pointerType: 'pen', pressure: 0.25, tiltX: 15, tiltY: -10 }, rect, 2);
    expect(cap.moveStroke({
      clientX: 108, clientY: 36, pointerId: 1, timeStamp: 1024, pointerType: 'pen', pressure: 0.6, tiltX: 16, tiltY: -10,
      getCoalescedEvents: () => [{ clientX: 37, clientY: 36, timeStamp: 1004, pressure: 0.3, tiltX: 15, tiltY: -10 }, { clientX: 72, clientY: 36, timeStamp: 1012, pressure: 0.45, tiltX: 16, tiltY: -10 }, { clientX: 108, clientY: 36, timeStamp: 1024, pressure: 0.6, tiltX: 17, tiltY: -11 }],
    }, rect)).toBe(true);
    expect(cap.endStroke({ clientX: 108, clientY: 36, pointerId: 1, timeStamp: 1030 })!.stroke.length).toBe(3);
    cap.undo();
    cap.beginStroke({ clientX: 36, clientY: 72, pointerId: 2, timeStamp: 1200, pointerType: 'pen', pressure: 0.4, tiltX: 12, tiltY: -8 }, rect, 2);
    cap.moveStroke({ clientX: 180, clientY: 72, pointerId: 2, timeStamp: 1280, pointerType: 'pen', pressure: 0.7, tiltX: 14, tiltY: -9 }, rect);
    const s1 = cap.endStroke({ clientX: 180, clientY: 72, pointerId: 2, timeStamp: 1300 })!;
    expect(s1.snapshot.undoCount).toBe(1); expect(s1.snapshot.accumulatedDrawMs).toBe(300);

    const revisit = new StrokeCaptureSession();
    revisit.reset(s1.snapshot);
    revisit.beginStroke({ clientX: 108, clientY: 36, pointerId: 3, timeStamp: 21300, pointerType: 'pen', pressure: 0.5, tiltX: 10, tiltY: -5 }, rect, 2);
    revisit.moveStroke({ clientX: 108, clientY: 180, pointerId: 3, timeStamp: 21450, pointerType: 'pen', pressure: 0.65, tiltX: 11, tiltY: -5 }, rect);
    const s2 = revisit.endStroke({ clientX: 108, clientY: 180, pointerId: 3, timeStamp: 21500 })!;
    expect(s2.snapshot.accumulatedDrawMs).toBe(500);
    const penPayload = buildClientDrawingMeta(s2.snapshot, { surface: 'session', uiLang: 'ja', strokes: [s1.stroke, s2.stroke] });
    expect(penPayload.strokesTiming?.[0].p).toEqual([400, 700]); expect(penPayload.strokesTiming?.[1].tx).toEqual([10, 11]);

    const mCap = new StrokeCaptureSession();
    mCap.beginStroke({ clientX: 36, clientY: 36, pointerId: 1, timeStamp: 100, pointerType: 'mouse', pressure: 0.5, tiltX: 0, tiltY: 0 }, rect, 1);
    mCap.moveStroke({ clientX: 200, clientY: 36, pointerId: 1, timeStamp: 140, pointerType: 'mouse', pressure: 0.5, tiltX: 0, tiltY: 0 }, rect);
    const ms = mCap.endStroke({ clientX: 200, clientY: 36, pointerId: 1, timeStamp: 150 })!;
    const mMeta = buildClientDrawingMeta(ms.snapshot, { surface: 'quick_draw', uiLang: 'en', strokes: [ms.stroke] });
    expect(mMeta.strokesTiming?.[0].p).toBeUndefined(); expect(mMeta.strokesTiming?.[0].tx).toBeUndefined();

    // Continuous cursive bursts above the old 580-pt cap are captured losslessly without freezing;
    // extreme >4,096-pt strokes decimate cleanly in lockstep while reaching the final pen coordinate
    const cap700 = new StrokeCaptureSession();
    cap700.beginStroke({ clientX: 0, clientY: 0, pointerId: 9, timeStamp: 10, pointerType: 'pen', pressure: 0.5 }, rect, 2);
    const burst700 = Array.from({ length: 700 }, (_, i) => ({ clientX: i % 2 === 0 ? 10 : 120, clientY: (i * 0.5) % 360, timeStamp: 14 + i * 4, pressure: 0.5 }));
    cap700.moveStroke({ clientX: 120, clientY: 300, pointerId: 9, timeStamp: 2900, pointerType: 'pen', getCoalescedEvents: () => burst700 }, rect);
    expect(cap700.endStroke({ clientX: 120, clientY: 300, pointerId: 9, timeStamp: 2904 })!.stroke.length).toBeGreaterThan(700);

    const capExtreme = new StrokeCaptureSession();
    capExtreme.beginStroke({ clientX: 10, clientY: 10, pointerId: 10, timeStamp: 10, pointerType: 'pen', pressure: 0.4, tiltX: 8, tiltY: -6 }, rect, 2);
    const burst5000 = Array.from({ length: 5000 }, (_, i) => ({
      clientX: i % 2 === 0 ? 18 : 140, clientY: 10 + ((i * 0.07) % 340),
      timeStamp: 14 + i * 4, pressure: 0.35 + (i % 50) * 0.01, tiltX: 8 + (i % 5), tiltY: -6 - (i % 4),
    }));
    capExtreme.moveStroke({ clientX: 330, clientY: 340, pointerId: 10, timeStamp: 20020, pointerType: 'pen', getCoalescedEvents: () => burst5000 }, rect);
    const extremeEnd = capExtreme.endStroke({ clientX: 330, clientY: 340, pointerId: 10, timeStamp: 20024, pressure: 0.6 }, { rect, appendFinalPoint: true })!;
    expect(extremeEnd.stroke.length).toBeLessThanOrEqual(MAX_CAPTURE_STROKE_POINTS);
    expect(extremeEnd.stroke[0]).toEqual(clientToBoxPoint(10, 10, rect));
    expect(extremeEnd.stroke[extremeEnd.stroke.length - 1]).toEqual(clientToBoxPoint(330, 340, rect));
    expect(extremeEnd.snapshot.strokes[0].dt.length).toBe(extremeEnd.stroke.length);
    const extremeK1 = sanitizeDrawingMeta(
      buildClientDrawingMeta(extremeEnd.snapshot, { surface: 'session', uiLang: 'en', strokes: [extremeEnd.stroke] }),
      [extremeEnd.stroke]
    );
    expect(decodeDrawingMeta(encodeDrawingMeta(extremeK1))).toEqual(extremeK1);

    // Landscape letterbox protection: non-square rect maps cleanly onto centered SVG 1:1 meet square (#3010)
    const squashed = { left: 100, top: 20, width: 360, height: 100 };
    expect(resolveSquareMeetRect(squashed)).toEqual({ left: 230, top: 20, width: 100, height: 100 });
    expect(clientToBoxPoint(230, 20, squashed)).toEqual([0, 0]);
    expect(clientToBoxPoint(280, 70, squashed)).toEqual([500, 500]);
    expect(clientToBoxPoint(330, 120, squashed)).toEqual([1000, 1000]);
    expect(readIndexCss(ROOT)).toMatch(/\.canvas-frame\s*\{[^}]*flex-shrink:\s*0/);

    for (const rel of ['src/lib/components/SessionDrawPad.svelte', 'src/lib/components/QuickDrawGlyphModal.svelte', 'src/lib/components/DrawingSessionModal.svelte']) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      expect(compile(src, { filename: path.basename(rel), generate: 'server' }).warnings).toEqual([]);
      expect(src).toContain('strokeCapture');
    }
  });

  it('persists K1 meta_blob & sequential batch created_at on POST /api/drawings and /api/drawings/batch with legacy + malformed resilience', async () => {
    resetWorkerCachesForTest();
    const db = createRpcD1(), env: WorkerEnv = { DB: db, D1_BINARY_WRITES: '1' };
    const rawPen = makeRawStrokes(4, 14, 180.5, 220.5, 360);
    const penTiming = makeTiming(rawPen, true).map((t) => ({ g: t.gapMs, dt: t.dt, p: t.pressure, tx: t.tiltX, ty: t.tiltY }));

    expect((await handleApiRequest(withCf(new Request('https://sinosphere-sans.com/api/drawings', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X)', 'Accept-Language': 'ja-JP,ja;q=0.9' },
      body: JSON.stringify({ glyphId: 'U+611B', strokes: rawPen, region: 'jp', anonId: 'pen_u1', sessionId: 's_pen', meta: { pointerType: 'pen', surface: 'letter', canvasCssW: 340, dpr10: 20, drawDurationMs: 3210, undoCount: 1, clearCount: 0, uiLang: 'ja', strokesTiming: penTiming } }),
    }), 'JP'), env)).status).toBe(201);
    const penRow = await db.prepare(`SELECT strokes_json, meta_blob FROM drawings WHERE owner_id = 'anon_pen_u1'`).first<{ strokes_json: number[]; meta_blob: number[] }>();
    const decPen = decodeDrawingMeta(penRow?.meta_blob)!;
    expect(decPen).toMatchObject({ pointerType: 'pen', surface: 'letter', rawBbox: computeRawBbox(rawPen), canvasCssW: 340, dpr10: 20, drawDurationMs: 3210, undoCount: 1, cfCountry: 'JP', uiLang: 'ja', osFamily: 'ipados' });
    expect(decPen.strokesTiming[0].pressure?.length).toBe(14);
    expect(invertFitBox(decodeStrokesPayload(penRow?.strokes_json), decPen.rawBbox!).length).toBe(4);

    const rawLeg = makeRawStrokes(3, 10, 210, 240, 300);
    expect((await handleApiRequest(withCf(new Request('https://sinosphere-sans.com/api/drawings', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)', 'Accept-Language': 'ko-KR' },
      body: JSON.stringify({ glyphId: 'U+5C71', strokes: rawLeg, region: 'kr', anonId: 'leg_u1' }),
    }), 'KR'), env)).status).toBe(201);
    expect(decodeDrawingMeta((await db.prepare(`SELECT meta_blob FROM drawings WHERE owner_id = 'anon_leg_u1'`).first<{ meta_blob: number[] }>())?.meta_blob))
      .toMatchObject({ pointerType: 'unknown', surface: 'unknown', rawBbox: computeRawBbox(rawLeg), cfCountry: 'KR', uiLang: 'ko', osFamily: 'ios', strokesTiming: [] });

    expect((await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ glyphId: 'U+5C71', strokes: rawLeg, region: 'tw', anonId: 'bad_u1', meta: { pointerType: 'laser', surface: 'moon', canvasCssW: -50, drawDurationMs: 9e9, undoCount: 'nan', strokesTiming: [{ g: -5, dt: [1, 2] }] } }),
    }), env)).status).toBe(201);
    expect(decodeDrawingMeta((await db.prepare(`SELECT meta_blob FROM drawings WHERE owner_id = 'anon_bad_u1'`).first<{ meta_blob: number[] }>())?.meta_blob))
      .toMatchObject({ pointerType: 'unknown', surface: 'unknown', rawBbox: computeRawBbox(rawLeg), canvasCssW: 0, drawDurationMs: 600_000, strokesTiming: [] });

    const offsets = [-45000, -40000, -35000, -30000, -25000, -20000, -15000, -10000, -5000, 0];
    expect((await handleApiRequest(withCf(new Request('https://sinosphere-sans.com/api/drawings/batch', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (Linux; Android 14; Galaxy S24)' },
      body: JSON.stringify({
        items: ROUND_GLYPHS.map((glyphId, i) => {
          const st = makeRawStrokes(3, 12, 150 + i * 5, 200, 320);
          return { glyphId, strokes: st, completedOffsetMs: offsets[i], meta: { pointerType: 'touch', surface: 'session', canvasCssW: 360, dpr10: 30, drawDurationMs: 2000 + i * 100, uiLang: 'zh-TW', strokesTiming: makeTiming(st, false).map((t) => ({ g: t.gapMs, dt: t.dt })) } };
        }),
        region: 'tw', anonId: 'batch_rich', sessionId: 'sess_rich_10', displayName: 'Wei',
      }),
    }), 'TW'), env)).status).toBe(201);
    const richRows = (await db.prepare(`SELECT glyph_id, created_at, meta_blob FROM drawings WHERE session_id = 'sess_rich_10' ORDER BY created_at ASC`).all<{ glyph_id: string; created_at: string; meta_blob: number[] }>()).results!;
    expect(richRows.map((r) => r.glyph_id)).toEqual(ROUND_GLYPHS);
    expect(new Set(richRows.map((r) => r.created_at)).size).toBe(10);
    for (let i = 1; i < 10; i++) expect(Date.parse(richRows[i].created_at) - Date.parse(richRows[i - 1].created_at)).toBe(5000);
    expect(decodeDrawingMeta(richRows[0].meta_blob)).toMatchObject({ pointerType: 'touch', surface: 'session', cfCountry: 'TW', uiLang: 'zh-TW', osFamily: 'android' });

    expect((await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings/batch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: ROUND_GLYPHS.map((glyphId) => ({ glyphId, strokes: rawLeg })), region: 'cn', anonId: 'batch_leg', sessionId: 'sess_leg_10' }),
    }), env)).status).toBe(201);
    const legBatchRows = (await db.prepare(`SELECT glyph_id, created_at, meta_blob FROM drawings WHERE session_id = 'sess_leg_10' ORDER BY created_at ASC`).all<{ glyph_id: string; created_at: string; meta_blob: number[] }>()).results!;
    expect(legBatchRows.map((r) => r.glyph_id)).toEqual(ROUND_GLYPHS);
    expect(new Set(legBatchRows.map((r) => r.created_at)).size).toBe(10);
    for (const r of legBatchRows) expect(decodeDrawingMeta(r.meta_blob)?.rawBbox).toEqual(computeRawBbox(rawLeg));

    expect((await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2B5C71/drawings'), env)).status).toBe(200);
    const hist = (await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/history'), env)).json()) as { runs: Array<{ id: string; items: Array<{ glyphId: string }> }> };
    expect(hist.runs.find((r) => r.id === 'sess_rich_10')?.items.map((x) => x.glyphId)).toEqual(ROUND_GLYPHS);
  });
});
