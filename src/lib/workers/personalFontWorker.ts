/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/wasm';
import { buildTrueTypeFont, type FontGlyphEntry } from '$lib/domain/fontBuilder';
import { resolveFontNaming } from '$lib/domain/personalFontSession';
import { fitBox } from '$lib/domain/strokeGeometry';
import type { Stroke } from '$lib/types';
import type {
  PersonalFontManifest,
  PersonalFontPreviewGlyph,
  PersonalFontProgress,
  PersonalFontReference,
  PersonalFontRegion,
  PersonalFontTier,
} from '$lib/domain/personalFontTypes';
import {
  MAX_STROKES,
  NUM_POINTS,
  REGION_TO_MODEL_ID,
  decodePackedSkeletonFloat,
  packDecoderBatch,
  packedSkeletonToCanvasStrokes,
  parseSkeletonPack,
  partialAlignTargetStrokes,
  predTensorToCanvasStrokes,
  resampleCanvasStrokes,
  type PackedSkeleton,
} from '$lib/utils/personalFontPack';

const CACHE_NAME = 'sinosphere-personal-font-v5.2';
const ASSET_BASE = '/api/personal-font/asset';
const MANIFEST_ASSET = 'manifest_v5_2.json';
const ENCODER_ASSET = 'encoder_v5_2_int8.onnx';
const FLOW_BASE_ASSET = 'flow_base_v5_2.onnx';
const FLOW_STEP_ASSET = 'flow_step_v5_2_int8.onnx';
/** Letter Studio preview cap (comfortably above the letter composer's MAX_LETTER_LEN). */
const MAX_PREVIEW_CHARS = 240;

const DEFAULT_ODE_STEPS = 2;
const DEFAULT_D_STYLE = 384;
const DEFAULT_STYLE_QUERIES = 16;

ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.wasm.wasmPaths = {
  mjs: `${ASSET_BASE}/ort-wasm-simd-threaded.mjs`,
  wasm: `${ASSET_BASE}/ort-wasm-simd-threaded.wasm`,
};

let encoderSession: ort.InferenceSession | null = null;
let flowBaseSession: ort.InferenceSession | null = null;
let flowStepSession: ort.InferenceSession | null = null;
let coreSkeletons: Map<number, PackedSkeleton> | null = null;
let bmpSkeletons: Map<number, PackedSkeleton> | null = null;

let odeSteps = DEFAULT_ODE_STEPS;
let dStyle = DEFAULT_D_STYLE;
let numStyleQueries = DEFAULT_STYLE_QUERIES;

let cachedStyleKey = '';
let cachedRegion: PersonalFontRegion | null = null;
let cachedZBank: Float32Array | null = null;
let cachedZGlobal: Float32Array | null = null;
let encodeCount = 0;
let activeCancelToken = 0;
/** Decoded preview glyphs for the current `cachedStyleKey` (cleared whenever the style changes). */
const decodedGlyphCache = new Map<number, Stroke[]>();

function emitProgress(id: number, progress: PersonalFontProgress): void {
  self.postMessage({ type: 'progress', id, progress });
}

function resetStyleState(): void {
  cachedStyleKey = '';
  cachedRegion = null;
  cachedZBank = null;
  cachedZGlobal = null;
  decodedGlyphCache.clear();
}

interface ResolvedModelConfig {
  version: string;
  odeSteps: number;
  dStyle: number;
  numStyleQueries: number;
}

let resolvedModelConfigPromise: Promise<ResolvedModelConfig> | null = null;

function resolveModelConfig(): Promise<ResolvedModelConfig> {
  if (!resolvedModelConfigPromise) {
    resolvedModelConfigPromise = fetch(`${ASSET_BASE}/${MANIFEST_ASSET}`, { cache: 'no-cache' })
      .then((res) => (res.ok ? (res.json() as Promise<Partial<PersonalFontManifest>>) : null))
      .then((data) => ({
        version: typeof data?.version === 'string' && data.version.trim() ? data.version.trim() : 'v5.2',
        odeSteps:
          typeof data?.odeSteps === 'number' && Number.isInteger(data.odeSteps) && data.odeSteps >= 1 && data.odeSteps <= 8
            ? data.odeSteps
            : DEFAULT_ODE_STEPS,
        dStyle: typeof data?.dStyle === 'number' && data.dStyle > 0 ? data.dStyle : DEFAULT_D_STYLE,
        numStyleQueries:
          typeof data?.numStyleQueries === 'number' && data.numStyleQueries > 0
            ? data.numStyleQueries
            : DEFAULT_STYLE_QUERIES,
      }))
      .catch(() => ({
        version: 'v5.2',
        odeSteps: DEFAULT_ODE_STEPS,
        dStyle: DEFAULT_D_STYLE,
        numStyleQueries: DEFAULT_STYLE_QUERIES,
      }));
  }
  return resolvedModelConfigPromise;
}

async function fetchCachedBinary(assetName: string, versionTag?: string): Promise<ArrayBuffer> {
  const query = versionTag ? `?v=${encodeURIComponent(versionTag)}` : '';
  const url = `${ASSET_BASE}/${assetName}${query}`;
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(CACHE_NAME);
      const hit = await cache.match(url);
      if (hit && hit.ok) return await hit.arrayBuffer();
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Failed to fetch ${assetName} (HTTP ${res.status})`);
      const copy = res.clone();
      cache.put(url, copy).catch(() => {});
      // Evict stale unversioned or older-version copies of the same binary
      if (versionTag) {
        const prefix = `${ASSET_BASE}/${assetName}`;
        cache.keys().then((keys) => {
          for (const req of keys) {
            const p = new URL(req.url).pathname + new URL(req.url).search;
            if ((p === prefix || p.startsWith(`${prefix}?`)) && p !== url) {
              cache.delete(req).catch(() => {});
            }
          }
        }).catch(() => {});
      }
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
    emitProgress(id, { phase: 'loading_assets', current: 1, total: 4, percent: 15, message: 'Loading character skeletons...' });
    const buf = await fetchCachedBinary('skel_core_v4.bin');
    coreSkeletons = parseSkeletonPack(buf);
  }

  const needsModels = !encoderSession || !flowBaseSession || !flowStepSession;
  let modelVersion = '';
  if (needsModels) {
    const cfg = await resolveModelConfig();
    modelVersion = cfg.version;
    odeSteps = cfg.odeSteps;
    dStyle = cfg.dStyle;
    numStyleQueries = cfg.numStyleQueries;
  }

  if (!encoderSession) {
    emitProgress(id, { phase: 'loading_assets', current: 2, total: 4, percent: 40, message: 'Loading style encoder...' });
    const buf = await fetchCachedBinary(ENCODER_ASSET, modelVersion);
    encoderSession = await ort.InferenceSession.create(new Uint8Array(buf), sessionOpts);
  }
  if (!flowBaseSession) {
    emitProgress(id, { phase: 'loading_assets', current: 3, total: 4, percent: 62, message: 'Loading stroke alignment model...' });
    const buf = await fetchCachedBinary(FLOW_BASE_ASSET, modelVersion);
    flowBaseSession = await ort.InferenceSession.create(new Uint8Array(buf), sessionOpts);
  }
  if (!flowStepSession) {
    emitProgress(id, { phase: 'loading_assets', current: 4, total: 4, percent: 85, message: 'Loading stroke generator...' });
    const buf = await fetchCachedBinary(FLOW_STEP_ASSET, modelVersion);
    flowStepSession = await ort.InferenceSession.create(new Uint8Array(buf), sessionOpts);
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

/** Serialize encoder & flow runs so live-adapt encodes, previews, region switches, and .ttf builds never overlap in WASM. */
let encoderChain: Promise<unknown> = Promise.resolve();
function runEncoder(feeds: Record<string, ort.Tensor>): ReturnType<ort.InferenceSession['run']> {
  const next = encoderChain.then(() => encoderSession!.run(feeds));
  encoderChain = next.catch(() => undefined);
  return next;
}

let decoderChain: Promise<unknown> = Promise.resolve();
function runFlowDecode(
  tgtX: Float32Array,
  tgtXMask: Uint8Array,
  B: number,
  S: number,
  zBank: Float32Array,
  zGlobal: Float32Array
): Promise<Float32Array> {
  const next = decoderChain.then(async () => {
    const tgtXTensor = new ort.Tensor('float32', tgtX, [B, S, NUM_POINTS, 2]);
    const tgtXMaskTensor = new ort.Tensor('bool', tgtXMask, [B, S]);
    const zBankTensor = new ort.Tensor('float32', zBank, [1, numStyleQueries, dStyle]);
    const zGlobalTensor = new ort.Tensor('float32', zGlobal, [1, dStyle]);

    // 1. Hierarchical Global + Per-Radical Affine base x_0 = x_base (computed once per batch)
    const baseOut = await flowBaseSession!.run({
      tgt_x: tgtXTensor,
      tgt_x_mask: tgtXMaskTensor,
      z_bank: zBankTensor,
      z_global: zGlobalTensor,
    });
    const xBaseData = new Float32Array(baseOut.x_base.data as Float32Array);
    const xBaseTensor = new ort.Tensor('float32', xBaseData, [B, S, NUM_POINTS, 2]);

    const x = new Float32Array(xBaseData.length);
    const strokeStride = NUM_POINTS * 2;
    for (let bs = 0; bs < B * S; bs++) {
      if (tgtXMask[bs]) {
        const off = bs * strokeStride;
        for (let k = 0; k < strokeStride; k++) x[off + k] = xBaseData[off + k];
      }
    }

    // 2. Smooth Rectified Flow Euler ODE integration (cfg_scale = 1.0, odeSteps = 2)
    const steps = Math.max(1, odeSteps);
    const dt = 1 / steps;
    for (let step = 0; step < steps; step++) {
      const tBuf = new Float32Array(B);
      tBuf.fill(step * dt);
      const stepOut = await flowStepSession!.run({
        x_t: new ort.Tensor('float32', x, [B, S, NUM_POINTS, 2]),
        t: new ort.Tensor('float32', tBuf, [B]),
        tgt_x: tgtXTensor,
        tgt_x_mask: tgtXMaskTensor,
        x_base: xBaseTensor,
        z_bank: zBankTensor,
        z_global: zGlobalTensor,
      });
      const vel = stepOut.velocity.data as Float32Array;
      for (let bs = 0; bs < B * S; bs++) {
        const off = bs * strokeStride;
        if (tgtXMask[bs]) {
          for (let k = 0; k < strokeStride; k++) x[off + k] += dt * vel[off + k];
        } else {
          for (let k = 0; k < strokeStride; k++) x[off + k] = 0;
        }
      }
    }

    return x;
  });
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
  // V5.1 WriterStyleEncoderV5 Perceiver takes a variable K of 1..64 references natively.
  for (const ref of refs.slice(0, 64)) {
    const cp = ref.char.codePointAt(0);
    if (!cp) continue;
    let sk = resolveSkeleton(cp, base, regMap);
    if (!sk && !bmpSkeletons) {
      // Load BMP if user drew a rare char not in core pack
      const bmp = await ensureBmpPack(id);
      sk = resolveSkeleton(cp, bmp, regMap);
    }
    if (!sk) continue;
    // Match D1 training preprocessing: fitBox-normalize to the 740/1000 centered box before resampling.
    const resampled = resampleCanvasStrokes(fitBox(ref.strokes));
    if (resampled.numStrokes <= 0) continue;
    pairs.push({ x: sk, yData: resampled.data, yStrokes: resampled.numStrokes });
  }

  if (pairs.length === 0) {
    throw new Error('Write at least 1 character so your handwriting style can be learned.');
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
  const refYMatched = new Float32Array(K * S * NUM_POINTS * 2);
  const refMatchMask = new Uint8Array(K * S);
  const refMask = new Uint8Array(K);
  const refExact = new Uint8Array(K);

  for (let i = 0; i < K; i++) {
    const { x, yData, yStrokes } = pairs[i];
    refMask[i] = 1;
    const xDecoded = decodePackedSkeletonFloat(x, MAX_STROKES);
    const sx = xDecoded.numStrokes;
    const sy = Math.min(MAX_STROKES, yStrokes);
    const isExact = sx === sy && sx > 0;
    refExact[i] = isExact ? 1 : 0;

    // Match model/v5/geometry_v5.py: partial Hungarian alignment for BOTH exact and cursive/merged pairs.
    const { matchedData, matchMask } = partialAlignTargetStrokes(xDecoded.data, sx, yData, sy);
    const yInput = isExact ? matchedData : yData;

    const baseOff = i * S * NUM_POINTS * 2;
    const maskOff = i * S;
    for (let s = 0; s < sx; s++) {
      refXMask[maskOff + s] = 1;
      refMatchMask[maskOff + s] = matchMask[s];
      const srcOff = s * NUM_POINTS * 2;
      const dstOff = baseOff + srcOff;
      for (let k = 0; k < NUM_POINTS * 2; k++) {
        refX[dstOff + k] = xDecoded.data[srcOff + k];
        refYMatched[dstOff + k] = matchedData[srcOff + k];
      }
    }
    for (let s = 0; s < sy; s++) {
      refYMask[maskOff + s] = 1;
      const srcOff = s * NUM_POINTS * 2;
      const dstOff = baseOff + srcOff;
      for (let k = 0; k < NUM_POINTS * 2; k++) refY[dstOff + k] = yInput[srcOff + k];
    }
  }

  const writerRegion = new BigInt64Array([BigInt(REGION_TO_MODEL_ID[region] ?? 6)]);

  const t0 = performance.now();
  const out = await runEncoder({
    ref_x: new ort.Tensor('float32', refX, [1, K, S, NUM_POINTS, 2]),
    ref_x_mask: new ort.Tensor('bool', refXMask, [1, K, S]),
    ref_y: new ort.Tensor('float32', refY, [1, K, S, NUM_POINTS, 2]),
    ref_y_mask: new ort.Tensor('bool', refYMask, [1, K, S]),
    ref_mask: new ort.Tensor('bool', refMask, [1, K]),
    ref_exact: new ort.Tensor('bool', refExact, [1, K]),
    ref_y_matched: new ort.Tensor('float32', refYMatched, [1, K, S, NUM_POINTS, 2]),
    ref_match_mask: new ort.Tensor('bool', refMatchMask, [1, K, S]),
    writer_region: new ort.Tensor('int64', writerRegion, [1]),
  });

  cachedZBank = new Float32Array(out.z_bank.data as Float32Array);
  cachedZGlobal = new Float32Array(out.z_global.data as Float32Array);
  cachedRegion = region;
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
  const chars = Array.from(text).slice(0, MAX_PREVIEW_CHARS);
  const base = bmpSkeletons ?? coreSkeletons!;

  // Before the writer has written character #1 (0 samples), return the regional canonical skeleton prior.
  const isZeroShot = (refs !== undefined && refs.length === 0) || ((!cachedZBank || !cachedZGlobal) && (!refs || refs.length === 0));
  if (isZeroShot) {
    const skelByCp = new Map<number, PackedSkeleton>();
    const missing: number[] = [];
    for (const ch of chars) {
      const cp = ch.codePointAt(0);
      if (!cp || skelByCp.has(cp)) continue;
      const sk = resolveSkeleton(cp, base, regMap);
      if (sk) skelByCp.set(cp, sk);
      else if (cp >= 0x0250 && cp <= 0xffff && !bmpSkeletons) missing.push(cp);
    }
    if (missing.length > 0) {
      const bmp = await ensureBmpPack(id);
      for (const cp of missing) {
        const sk = resolveSkeleton(cp, bmp, regMap);
        if (sk) skelByCp.set(cp, sk);
      }
    }
    const zeroShotOut: PersonalFontPreviewGlyph[] = [];
    const seenZero = new Set<number>();
    for (const ch of chars) {
      const cp = ch.codePointAt(0) ?? 0;
      if (seenZero.has(cp)) continue;
      seenZero.add(cp);
      const sk = skelByCp.get(cp);
      zeroShotOut.push({ char: ch, codepoint: cp, strokes: sk ? packedSkeletonToCanvasStrokes(sk) : [] });
    }
    return zeroShotOut;
  }

  if (!cachedZBank || !cachedZGlobal || cachedRegion !== region) {
    if (refs && refs.length > 0) await encodeWriterStyle(id, refs, region);
    else throw new Error('Writer style not encoded yet.');
  }

  const uniqueMissing: number[] = [];
  const skelByCp = new Map<number, PackedSkeleton>();

  // Every glyph (including the writer's own style samples) is synthesized by the neural flow generator
  // from its canonical / regional skeleton + (z_bank, z_global); only already-decoded ones are skipped.
  for (const ch of chars) {
    const cp = ch.codePointAt(0);
    if (!cp || skelByCp.has(cp) || decodedGlyphCache.has(cp)) continue;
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
    const pred = await runFlowDecode(tgtX, tgtXMask, B, S, cachedZBank!, cachedZGlobal!);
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
    result.push({ char: ch, codepoint: cp, strokes: decodedGlyphCache.get(cp) ?? [] });
  }
  return result;
}

async function buildPersonalFont(
  id: number,
  opts: { tier: PersonalFontTier; region: PersonalFontRegion; familyName?: string; refs?: PersonalFontReference[] }
): Promise<{ buffer: ArrayBuffer; filename: string; familyName: string; glyphCount: number; durationMs: number }> {
  const myToken = ++activeCancelToken;
  const t0 = performance.now();
  await ensureCoreAndModels(id);
  const regMap = await ensureRegionPack(opts.region);
  const basePack = opts.tier === 'bmp' ? await ensureBmpPack(id) : coreSkeletons!;

  if (!cachedZBank || !cachedZGlobal || cachedRegion !== opts.region) {
    if (opts.refs && opts.refs.length > 0) await encodeWriterStyle(id, opts.refs, opts.region);
    else throw new Error('Writer style not encoded yet.');
  }

  // Merge base pack + regional overrides (only for codepoints in base pack so tier size stays exact!).
  // Every glyph, including the writer's own style samples, is decoded by the neural flow generator.
  const targets: PackedSkeleton[] = [];
  const glyphEntries: FontGlyphEntry[] = [];
  for (const [cp, baseSk] of basePack.entries()) targets.push(regMap.get(cp) ?? baseSk);

  // Sort by stroke count before batching -> tight per-batch S padding gives 3x-5x faster WASM inference!
  targets.sort((a, b) => a.numStrokes - b.numStrokes);

  const BATCH_SIZE = 16;
  const total = targets.length;
  const zBankSnapshot = cachedZBank!;
  const zGlobalSnapshot = cachedZGlobal!;

  for (let start = 0; start < total; start += BATCH_SIZE) {
    if (myToken !== activeCancelToken) throw new Error('Font generation cancelled.');
    const batch = targets.slice(start, Math.min(total, start + BATCH_SIZE));
    const { tgtX, tgtXMask, B, S } = packDecoderBatch(batch);
    const pred = await runFlowDecode(tgtX, tgtXMask, B, S, zBankSnapshot, zGlobalSnapshot);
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

  const naming = resolveFontNaming(opts.familyName ?? '');
  const ttfBytes = buildTrueTypeFont(glyphEntries, {
    familyName: naming.familyName,
    subfamilyName: 'Regular',
    version: '5.200',
    description: `Personal Pan-Sinosphere handwriting typeface generated with Sinosphere Sans V5.2 (${opts.region.toUpperCase()} standard).`,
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
    } else if (msg.type === 'reset') {
      resetStyleState();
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
