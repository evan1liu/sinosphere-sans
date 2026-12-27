/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/wasm';
import { buildTrueTypeFont, type FontGlyphEntry } from '$lib/domain/fontBuilder';
import { resolveFontNaming } from '$lib/domain/personalFontSession';
import type { Stroke } from '$lib/types';
import type {
  PersonalFontPreviewGlyph,
  PersonalFontProgress,
  PersonalFontReference,
  PersonalFontRegion,
  PersonalFontTier,
} from '$lib/domain/personalFontTypes';
import {
  MAX_STROKES,
  NUM_POINTS,
  packDecoderBatch,
  parseSkeletonPack,
  predTensorToCanvasStrokes,
  resampleCanvasStrokes,
  type PackedSkeleton,
} from '$lib/utils/personalFontPack';

const CACHE_NAME = 'sinosphere-personal-font-v4';
const ASSET_BASE = '/api/personal-font/asset';
/** Letter Studio preview cap (comfortably above the letter composer's MAX_LETTER_LEN). */
const MAX_PREVIEW_CHARS = 240;

ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.wasm.wasmPaths = {
  mjs: `${ASSET_BASE}/ort-wasm-simd-threaded.mjs`,
  wasm: `${ASSET_BASE}/ort-wasm-simd-threaded.wasm`,
};

let encoderSession: ort.InferenceSession | null = null;
let decoderSession: ort.InferenceSession | null = null;
let coreSkeletons: Map<number, PackedSkeleton> | null = null;
let bmpSkeletons: Map<number, PackedSkeleton> | null = null;

let cachedStyleKey = '';
let cachedZBank: Float32Array | null = null;
let cachedZGlobal: Float32Array | null = null;
let encodeCount = 0;
let activeCancelToken = 0;
/** Decoded preview glyphs for the current `cachedStyleKey` (cleared whenever the style changes). */
const decodedGlyphCache = new Map<number, Stroke[]>();

function emitProgress(id: number, progress: PersonalFontProgress): void {
  self.postMessage({ type: 'progress', id, progress });
}

async function fetchCachedBinary(assetName: string): Promise<ArrayBuffer> {
  const url = `${ASSET_BASE}/${assetName}`;
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(CACHE_NAME);
      const hit = await cache.match(url);
      if (hit && hit.ok) return await hit.arrayBuffer();
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Failed to fetch ${assetName} (HTTP ${res.status})`);
      const copy = res.clone();
      cache.put(url, copy).catch(() => {});
      return await res.arrayBuffer();
    }
  } catch {
    // Fall back to direct fetch if CacheStorage is blocked in private mode
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${assetName} (HTTP ${res.status})`);
  return await res.arrayBuffer();
}

/**
 * Asset loads are shared promises so concurrent requests (background warm-up `init`, `encode`,
 * `preview`, `buildFont`) never download or instantiate the same model twice. Failed loads reset for retry.
 */
let coreAndModelsReady: Promise<void> | null = null;
let bmpReady: Promise<Map<number, PackedSkeleton>> | null = null;
const regionReady = new Map<PersonalFontRegion, Promise<Map<number, PackedSkeleton>>>();

async function loadCoreAndModels(id: number): Promise<void> {
  const sessionOpts: ort.InferenceSession.SessionOptions = {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  };

  if (!coreSkeletons) {
    emitProgress(id, { phase: 'loading_assets', current: 1, total: 3, percent: 15, message: 'Loading character skeletons...' });
    const buf = await fetchCachedBinary('skel_core_v4.bin');
    coreSkeletons = parseSkeletonPack(buf);
  }
  if (!encoderSession) {
    emitProgress(id, { phase: 'loading_assets', current: 2, total: 3, percent: 45, message: 'Loading style encoder...' });
    const buf = await fetchCachedBinary('encoder_int8.onnx');
    encoderSession = await ort.InferenceSession.create(new Uint8Array(buf), sessionOpts);
  }
  if (!decoderSession) {
    emitProgress(id, { phase: 'loading_assets', current: 3, total: 3, percent: 85, message: 'Loading stroke generator...' });
    const buf = await fetchCachedBinary('decoder_int8.onnx');
    decoderSession = await ort.InferenceSession.create(new Uint8Array(buf), sessionOpts);
  }
}

function ensureCoreAndModels(id: number): Promise<void> {
  if (!coreAndModelsReady) {
    coreAndModelsReady = loadCoreAndModels(id).catch((err) => {
      coreAndModelsReady = null;
      throw err;
    });
  }
  return coreAndModelsReady;
}

function ensureRegionPack(region: PersonalFontRegion): Promise<Map<number, PackedSkeleton>> {
  let ready = regionReady.get(region);
  if (!ready) {
    ready = fetchCachedBinary(`skel_reg_${region}_v4.bin`).then(parseSkeletonPack);
    ready.catch(() => regionReady.delete(region));
    regionReady.set(region, ready);
  }
  return ready;
}

function ensureBmpPack(id: number): Promise<Map<number, PackedSkeleton>> {
  if (!bmpReady) {
    emitProgress(id, { phase: 'loading_assets', current: 1, total: 2, percent: 8, message: 'Loading the full 3,9806-glyph skeleton catalog...' });
    bmpReady = fetchCachedBinary('skel_bmp_v4.bin')
      .then((buf) => (bmpSkeletons = parseSkeletonPack(buf)))
      .catch((err) => {
        bmpReady = null;
        throw err;
      });
  }
  return bmpReady;
}

/** Serialize decoder runs so Letter Studio previews and a running .ttf build interleave safely batch by batch. */
let decoderChain: Promise<unknown> = Promise.resolve();
function runDecoder(feeds: Record<string, ort.Tensor>): ReturnType<ort.InferenceSession['run']> {
  const next = decoderChain.then(() => decoderSession!.run(feeds));
  decoderChain = next.catch(() => undefined);
  return next;
}

function resolveSkeleton(
  cp: number,
  base: Map<number, PackedSkeleton>,
  regMap: Map<number, PackedSkeleton>
): PackedSkeleton | undefined {
  return regMap.get(cp) ?? base.get(cp);
}

async function encodeWriterStyle(
  id: number,
  refs: PersonalFontReference[],
  region: PersonalFontRegion
): Promise<{ refCount: number; durationMs: number }> {
  await ensureCoreAndModels(id);
  const regMap = await ensureRegionPack(region);
  const base = bmpSkeletons ?? coreSkeletons!;

  const pairs: Array<{ x: PackedSkeleton; yData: Float32Array; yStrokes: number }> = [];
  for (const ref of refs.slice(0, 24)) {
    const cp = ref.char.codePointAt(0);
    if (!cp) continue;
    let sk = resolveSkeleton(cp, base, regMap);
    if (!sk && !bmpSkeletons) {
      // Load BMP if user drew a rare char not in core pack
      const bmp = await ensureBmpPack(id);
      sk = resolveSkeleton(cp, bmp, regMap);
    }
    if (!sk) continue;
    const resampled = resampleCanvasStrokes(ref.strokes);
    if (resampled.numStrokes <= 0) continue;
    pairs.push({ x: sk, yData: resampled.data, yStrokes: resampled.numStrokes });
  }

  if (pairs.length === 0) {
    throw new Error('Write all 12 characters so your handwriting style can be learned.');
  }

  emitProgress(id, { phase: 'encoding', current: 0, total: pairs.length, percent: 50, message: 'Learning your handwriting style...' });

  const K = pairs.length;
  let S = 1;
  for (const p of pairs) {
    const m = Math.min(MAX_STROKES, Math.max(p.x.numStrokes, p.yStrokes));
    if (m > S) S = m;
  }

  const refX = new Float32Array(K * S * NUM_POINTS * 2);
  const refXMask = new Uint8Array(K * S);
  const refY = new Float32Array(K * S * NUM_POINTS * 2);
  const refYMask = new Uint8Array(K * S);
  const refMask = new Uint8Array(K);
  const refExact = new Uint8Array(K);
  const inv255 = 1 / 255;

  for (let i = 0; i < K; i++) {
    const { x, yData, yStrokes } = pairs[i];
    refMask[i] = 1;
    const sx = Math.min(MAX_STROKES, x.numStrokes);
    const sy = Math.min(MAX_STROKES, yStrokes);
    refExact[i] = sx === sy ? 1 : 0;
    const baseOff = i * S * NUM_POINTS * 2;
    const maskOff = i * S;
    for (let s = 0; s < sx; s++) {
      refXMask[maskOff + s] = 1;
      const srcOff = s * NUM_POINTS * 2;
      const dstOff = baseOff + srcOff;
      for (let k = 0; k < NUM_POINTS * 2; k++) refX[dstOff + k] = x.coordsU8[srcOff + k] * inv255;
    }
    for (let s = 0; s < sy; s++) {
      refYMask[maskOff + s] = 1;
      const srcOff = s * NUM_POINTS * 2;
      const dstOff = baseOff + srcOff;
      for (let k = 0; k < NUM_POINTS * 2; k++) refY[dstOff + k] = yData[srcOff + k];
    }
  }

  const t0 = performance.now();
  const out = await encoderSession!.run({
    ref_x: new ort.Tensor('float32', refX, [1, K, S, NUM_POINTS, 2]),
    ref_x_mask: new ort.Tensor('bool', refXMask, [1, K, S]),
    ref_y: new ort.Tensor('float32', refY, [1, K, S, NUM_POINTS, 2]),
    ref_y_mask: new ort.Tensor('bool', refYMask, [1, K, S]),
    ref_mask: new ort.Tensor('bool', refMask, [1, K]),
    ref_exact: new ort.Tensor('bool', refExact, [1, K]),
  });

  cachedZBank = new Float32Array(out.z_bank.data as Float32Array);
  cachedZGlobal = new Float32Array(out.z_global.data as Float32Array);
  // Every encode is a new style (even for the same characters), so the decoded-glyph cache never goes stale.
  cachedStyleKey = `${region}:${K}:${pairs.map((p) => p.x.codepoint).join(',')}#${++encodeCount}`;
  decodedGlyphCache.clear();
  const durationMs = Math.round(performance.now() - t0);
  emitProgress(id, { phase: 'done', current: K, total: K, percent: 100, message: 'Style ready' });
  return { refCount: K, durationMs };
}

async function previewText(
  id: number,
  text: string,
  region: PersonalFontRegion,
  refs?: PersonalFontReference[]
): Promise<PersonalFontPreviewGlyph[]> {
  await ensureCoreAndModels(id);
  const regMap = await ensureRegionPack(region);
  if (!cachedZBank || !cachedZGlobal) {
    if (refs && refs.length > 0) await encodeWriterStyle(id, refs, region);
    else throw new Error('Writer style not encoded yet.');
  }

  const userRefByCp = new Map<number, PersonalFontReference>();
  for (const r of refs || []) {
    const cp = r.char.codePointAt(0);
    if (cp && r.strokes.length > 0) userRefByCp.set(cp, r);
  }

  const chars = Array.from(text).slice(0, MAX_PREVIEW_CHARS);
  const uniqueMissing: number[] = [];
  const skelByCp = new Map<number, PackedSkeleton>();
  const base = bmpSkeletons ?? coreSkeletons!;

  // Only characters that are neither the writer's own samples nor already decoded need a skeleton.
  for (const ch of chars) {
    const cp = ch.codePointAt(0);
    if (!cp || skelByCp.has(cp) || userRefByCp.has(cp) || decodedGlyphCache.has(cp)) continue;
    const sk = resolveSkeleton(cp, base, regMap);
    if (sk) skelByCp.set(cp, sk);
    else if (cp >= 0x0250 && cp <= 0xffff && !bmpSkeletons) uniqueMissing.push(cp);
  }

  if (uniqueMissing.length > 0) {
    const bmp = await ensureBmpPack(id);
    for (const cp of uniqueMissing) {
      const sk = resolveSkeleton(cp, bmp, regMap);
      if (sk) skelByCp.set(cp, sk);
    }
  }

  const toDecode = Array.from(skelByCp.values());
  const styleKeyAtStart = cachedStyleKey;
  if (toDecode.length > 0) {
    const { tgtX, tgtXMask, B, S } = packDecoderBatch(toDecode);
    const out = await runDecoder({
      tgt_x: new ort.Tensor('float32', tgtX, [B, S, NUM_POINTS, 2]),
      tgt_x_mask: new ort.Tensor('bool', tgtXMask, [B, S]),
      z_bank: new ort.Tensor('float32', cachedZBank!, [1, 8, 256]),
      z_global: new ort.Tensor('float32', cachedZGlobal!, [1, 256]),
    });
    const pred = out.pred_strokes.data as Float32Array;
    if (styleKeyAtStart === cachedStyleKey) {
      for (let i = 0; i < B; i++) {
        const sk = toDecode[i];
        decodedGlyphCache.set(sk.codepoint, predTensorToCanvasStrokes(pred, i, S, Math.min(MAX_STROKES, sk.numStrokes)));
      }
    }
  }

  const result: PersonalFontPreviewGlyph[] = [];
  const seen = new Set<number>();
  for (const ch of chars) {
    const cp = ch.codePointAt(0) ?? 0;
    if (seen.has(cp)) continue;
    seen.add(cp);
    const userRef = userRefByCp.get(cp);
    if (userRef) {
      result.push({ char: ch, codepoint: cp, strokes: userRef.strokes, isUserReference: true });
    } else {
      result.push({ char: ch, codepoint: cp, strokes: decodedGlyphCache.get(cp) ?? [], isUserReference: false });
    }
  }
  return result;
}

async function buildPersonalFont(
  id: number,
  opts: { tier: PersonalFontTier; region: PersonalFontRegion; familyName: string; refs?: PersonalFontReference[] }
): Promise<{ buffer: ArrayBuffer; filename: string; familyName: string; glyphCount: number; durationMs: number }> {
  const myToken = ++activeCancelToken;
  const t0 = performance.now();
  await ensureCoreAndModels(id);
  const regMap = await ensureRegionPack(opts.region);
  const basePack = opts.tier === 'bmp' ? await ensureBmpPack(id) : coreSkeletons!;

  if (!cachedZBank || !cachedZGlobal) {
    if (opts.refs && opts.refs.length > 0) await encodeWriterStyle(id, opts.refs, opts.region);
    else throw new Error('Writer style not encoded yet.');
  }

  const userRefByCp = new Map<number, PersonalFontReference>();
  for (const r of opts.refs || []) {
    const cp = r.char.codePointAt(0);
    if (cp && r.strokes.length > 0) userRefByCp.set(cp, r);
  }

  // Merge base pack + regional overrides (only for codepoints in base pack so tier size stays exact!)
  const targets: PackedSkeleton[] = [];
  const glyphEntries: FontGlyphEntry[] = [];

  for (const [cp, baseSk] of basePack.entries()) {
    const userRef = userRefByCp.get(cp);
    if (userRef) {
      glyphEntries.push({ codepoint: cp, char: String.fromCodePoint(cp), strokes: userRef.strokes });
    } else {
      targets.push(regMap.get(cp) ?? baseSk);
    }
  }
  // Ensure user's own drawn chars are always included even if not in core pack
  for (const [cp, ref] of userRefByCp.entries()) {
    if (!basePack.has(cp)) {
      glyphEntries.push({ codepoint: cp, char: ref.char, strokes: ref.strokes });
    }
  }

  // Sort by stroke count before batching -> tight per-batch S padding gives 3x-5x faster WASM inference!
  targets.sort((a, b) => a.numStrokes - b.numStrokes);

  const BATCH_SIZE = 32;
  const total = targets.length;
  const zBankTensor = new ort.Tensor('float32', cachedZBank!, [1, 8, 256]);
  const zGlobalTensor = new ort.Tensor('float32', cachedZGlobal!, [1, 256]);

  for (let start = 0; start < total; start += BATCH_SIZE) {
    if (myToken !== activeCancelToken) throw new Error('Font generation cancelled.');
    const batch = targets.slice(start, Math.min(total, start + BATCH_SIZE));
    const { tgtX, tgtXMask, B, S } = packDecoderBatch(batch);
    const out = await runDecoder({
      tgt_x: new ort.Tensor('float32', tgtX, [B, S, NUM_POINTS, 2]),
      tgt_x_mask: new ort.Tensor('bool', tgtXMask, [B, S]),
      z_bank: zBankTensor,
      z_global: zGlobalTensor,
    });
    const pred = out.pred_strokes.data as Float32Array;
    for (let i = 0; i < B; i++) {
      const sk = batch[i];
      const sc = Math.min(MAX_STROKES, sk.numStrokes);
      glyphEntries.push({
        codepoint: sk.codepoint,
        char: String.fromCodePoint(sk.codepoint),
        strokes: predTensorToCanvasStrokes(pred, i, S, sc),
      });
    }

    const done = Math.min(total, start + B);
    if (done === total || start % (BATCH_SIZE * 4) === 0) {
      const pct = Math.min(92, Math.round(10 + (done / Math.max(1, total)) * 82));
      emitProgress(id, {
        phase: 'generating',
        current: done,
        total,
        percent: pct,
        message: 'Generating your glyphs...',
      });
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  if (myToken !== activeCancelToken) throw new Error('Font generation cancelled.');
  emitProgress(id, { phase: 'compiling_ttf', current: total, total, percent: 95, message: 'Compiling installable TrueType (.ttf)...' });
  await new Promise((r) => setTimeout(r, 0));

  const naming = resolveFontNaming(opts.familyName);
  const ttfBytes = buildTrueTypeFont(glyphEntries, {
    familyName: naming.familyName,
    subfamilyName: 'Regular',
    version: '4.000',
    description: `Personal Pan-Sinosphere handwriting typeface generated with Sinosphere Sans V4 (${opts.region.toUpperCase()} standard).`,
    halfWidth: 25,
  });

  const durationMs = Math.round(performance.now() - t0);
  emitProgress(id, { phase: 'done', current: glyphEntries.length, total: glyphEntries.length, percent: 100, message: 'Font ready' });
  const copy = ttfBytes.slice().buffer;
  return {
    buffer: copy,
    filename: naming.filename,
    familyName: naming.familyName,
    glyphCount: glyphEntries.length,
    durationMs,
  };
}

self.onmessage = async (event: MessageEvent) => {
  const msg = event.data as { id: number; type: string; payload?: any };
  if (!msg || typeof msg.type !== 'string') return;

  if (msg.type === 'cancel') {
    activeCancelToken++;
    return;
  }

  try {
    if (msg.type === 'init') {
      await ensureCoreAndModels(msg.id);
      self.postMessage({ type: 'result', id: msg.id, data: { ok: true } });
    } else if (msg.type === 'encode') {
      const res = await encodeWriterStyle(msg.id, msg.payload.refs, msg.payload.region);
      self.postMessage({ type: 'result', id: msg.id, data: res });
    } else if (msg.type === 'preview') {
      const res = await previewText(msg.id, msg.payload.text, msg.payload.region, msg.payload.refs);
      self.postMessage({ type: 'result', id: msg.id, data: res });
    } else if (msg.type === 'buildFont') {
      const res = await buildPersonalFont(msg.id, msg.payload);
      self.postMessage({ type: 'result', id: msg.id, data: res }, [res.buffer]);
    }
  } catch (err) {
    self.postMessage({
      type: 'error',
      id: msg.id,
      error: (err as Error)?.message || String(err),
    });
  }
};
