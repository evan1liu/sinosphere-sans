/**
 * Browser Tofu-Box (`▯`) Guard + Async On-Demand WOFF2 v2 Slice Preloader
 * for Unicode 18.0 Sinosphere extended & historical scripts (Ext B–J, Small Seal,
 * Tangut, Jurchen, Khitan Small, Nüshu, Hentaigana, Old Hangul, Radicals, Compat Unified).
 */
import { extFontV2SliceSlug, isLegacyV1ExtCodepoint } from './catalogRanges';

const SIZE = 24;
const FONT = '18px "PingFang TC", "Hiragino Sans", "Noto Sans CJK TC", "Microsoft YaHei", "SinosphereExt", sans-serif';
const TOFU_REF = String.fromCodePoint(0x2ffff);
const CACHE_LIMIT = 4000;

// 358 known unrendered Unicode 18.0 codepoints in ext-font/v2 (348 Small Seal + 5 Khitan U18 + 5 Kana U18), delta-base36
const KNOWN_MISSING_V2_B36 =
  '26dy,1,1,1,1,761,1,3,1,1s,2z6n,9,l,7,15,d,a,r,4,t,3e,1z,p,m,1v,1t,3u,4v,11,v,38,7,2f,1h,o,t,1g,1y,2t,1v,1n,1l,1u,y,47,f,f,10,1,13,56,9,18,1c,4,e,28,8,14,1k,b,29,5k,2,b,p,b,2n,j,a,k,4,4d,a,1z,29,21,13,i,2,1r,1,15,10,1,9,q,a,2h,19,b,1g,1r,w,1a,54,21,z,29,b,2,3h,12,11,l,i,2,1,1,1k,1r,3,1j,d,1u,m,j,y,9,k,14,f,e,t,2,k,4,2,3c,d,g,3s,3,1e,w,3,18,h,y,c,2,o,1q,1n,2j,29,3l,23,3,l,t,31,n,n,8,e,t,l,33,9,a,m,11,26,2j,4,1,e,g,b,q,c,2s,2,11,a,h,3,2,1k,a,11,l,c,19,e,f,5,1s,h,1p,d,2b,17,i,3,1,k,p,f,12,2,s,g,3g,a,8,1c,a,5,e,9,1,2,2,1,v,7,q,1j,1o,2,1w,n,e,r,f,2b,m,2,n,2e,1k,l,9,1d,2,3,1,1,23,1s,12,1,1,1,6,26,i,1,5,1h,3,3,4,14,h,z,v,15,h,m,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,8,y,7,7,2f,1c,w,2e,l,4,2,t,l,4,q,c,13,1l,2,6,m,10,8,3,7,1,1,7,2,k,1,2,d,6,2a,1d,2e,16,u,1w,1z,8,r,7,9,m,v,9,39,1,1d,1,e,11,19,58,n,i,s,18,p,1m,q,32,1,c,m,6,5,17,z,p,5,1f';

export const KNOWN_MISSING_V2_CODEPOINTS: ReadonlySet<number> = (() => {
  const out = new Set<number>();
  let acc = 0;
  for (const tok of KNOWN_MISSING_V2_B36.split(',')) {
    acc += Number.parseInt(tok, 36);
    out.add(acc);
  }
  return out;
})();

/** True for the 358 Unicode 18.0 codepoints without an OFL 1.1 glyph in ext-font/v2 yet. */
export function isKnownMissingV2Glyph(cp: number): boolean {
  return KNOWN_MISSING_V2_CODEPOINTS.has(cp);
}

const cache = new Map<string, boolean>();
const sliceLoads = new Map<string, Promise<boolean>>();
let sharedCtx: CanvasRenderingContext2D | null = null;
let tofuInk: Uint8Array | null = null;
let initFailed = false;

export function extFontSliceSlug(cp: number): string | null {
  return extFontV2SliceSlug(cp);
}

function rasterizeInk(ctx: CanvasRenderingContext2D, text: string): { ink: Uint8Array; inkedPixels: number } {
  ctx.font = FONT;
  ctx.clearRect(0, 0, SIZE, SIZE);
  ctx.fillText(text, SIZE / 2, SIZE / 2);
  const data = ctx.getImageData(0, 0, SIZE, SIZE).data;
  const ink = new Uint8Array(SIZE * SIZE);
  let inkedPixels = 0;
  for (let i = 0, p = 3; i < ink.length; i++, p += 4) {
    const a = data[p];
    ink[i] = a;
    if (a > 0) inkedPixels++;
  }
  return { ink, inkedPixels };
}

function getContextAndTofu(): boolean {
  if (initFailed) return false;
  if (sharedCtx && tofuInk) return true;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) { initFailed = true; return false; }
    ctx.font = FONT;
    ctx.fillStyle = '#000';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    sharedCtx = ctx;
    tofuInk = rasterizeInk(ctx, TOFU_REF).ink;
    return true;
  } catch {
    initFailed = true;
    return false;
  }
}

export function canRenderGlyph(ch: string): boolean {
  if (typeof ch !== 'string' || ch.length === 0) return false;
  const cp = ch.codePointAt(0);
  if (cp === undefined) return false;
  if (KNOWN_MISSING_V2_CODEPOINTS.has(cp)) return false;
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return true;
  if (cp <= 0xffff && !extFontSliceSlug(cp)) return true;

  const cached = cache.get(ch);
  if (cached !== undefined) return cached;
  if (!getContextAndTofu() || !sharedCtx || !tofuInk) return true;

  let renderable = true;
  try {
    const { ink, inkedPixels } = rasterizeInk(sharedCtx, ch);
    if (inkedPixels === 0) {
      renderable = false;
    } else {
      let sameAsTofu = true;
      for (let i = 0; i < ink.length; i++) {
        if (ink[i] !== tofuInk[i]) { sameAsTofu = false; break; }
      }
      renderable = !sameAsTofu;
    }
  } catch {
    renderable = true;
  }

  if (cache.size >= CACHE_LIMIT) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  cache.set(ch, renderable);
  return renderable;
}

async function loadFontFaceUrl(url: string, rangeStart: string, rangeEnd: string, ch: string): Promise<boolean> {
  try {
    const face = new FontFace('SinosphereExt', `url(${url}) format("woff2")`, {
      unicodeRange: `U+${rangeStart}-${rangeEnd}`,
      weight: '400',
      style: 'normal',
      display: 'swap',
    });
    const loaded = await face.load();
    document.fonts.add(loaded);
    await document.fonts.load('48px "SinosphereExt"', ch);
    return true;
  } catch {
    return false;
  }
}

export async function ensureExtFontLoaded(ch: string, timeoutMs = 3500): Promise<boolean> {
  if (typeof ch !== 'string' || ch.length === 0) return false;
  const cp = ch.codePointAt(0);
  if (cp === undefined) return false;

  const slug = extFontSliceSlug(cp);
  if (!slug) return cp <= 0xffff;
  if (KNOWN_MISSING_V2_CODEPOINTS.has(cp)) return false;
  if (typeof document === 'undefined' || !document.fonts || typeof FontFace === 'undefined') {
    return false;
  }

  const existing = sliceLoads.get(slug);
  if (existing) {
    const ok = await existing;
    if (ok) cache.delete(ch);
    return ok;
  }

  const base = (cp & ~0xff) >>> 0;
  const rangeStart = base.toString(16).toUpperCase();
  const rangeEnd = (base + 0xff).toString(16).toUpperCase();
  const allowV1Fallback = isLegacyV1ExtCodepoint(cp);

  let pending: Promise<boolean> | null = null;
  pending = (async () => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const loadWork = (async (): Promise<boolean> => {
        if (await loadFontFaceUrl(`/api/ext-font/v2/${slug}.woff2`, rangeStart, rangeEnd, ch)) return true;
        if (allowV1Fallback && await loadFontFaceUrl(`/api/ext-font/v1/${slug}.woff2`, rangeStart, rangeEnd, ch)) return true;
        return false;
      })();
      const timeout = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), Math.max(50, timeoutMs));
      });
      const ok = await Promise.race([loadWork, timeout]);
      if (!ok) {
        if (sliceLoads.get(slug) === pending) sliceLoads.delete(slug);
        return false;
      }
      cache.delete(ch);
      return true;
    } catch {
      if (sliceLoads.get(slug) === pending) sliceLoads.delete(slug);
      return false;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  })();

  sliceLoads.set(slug, pending);
  return pending;
}

export async function ensureExtGlyphRenderable(ch: string, timeoutMs = 3500): Promise<boolean> {
  if (typeof ch !== 'string' || ch.length === 0) return false;
  const cp = ch.codePointAt(0);
  if (cp === undefined) return false;
  if (KNOWN_MISSING_V2_CODEPOINTS.has(cp)) return false;
  const slug = extFontSliceSlug(cp);
  if (!slug) return cp <= 0xffff ? canRenderGlyph(ch) : false;
  await ensureExtFontLoaded(ch, timeoutMs);
  cache.delete(ch);
  return canRenderGlyph(ch);
}

export function resetTofuGuardForTest(): void {
  cache.clear();
  sliceLoads.clear();
  sharedCtx = null;
  tofuInk = null;
  initFailed = false;
}
