/**
 * Browser Tofu-Box (`▯`) Guard + Async On-Demand WOFF2 Slice Preloader
 * for supplementary-plane CJK Extensions B–I + Compat Supp (U+20000+).
 */

const SIZE = 24;
const FONT = '18px "PingFang TC", "Hiragino Sans", "Noto Sans CJK TC", "Microsoft YaHei", "SinosphereExt", sans-serif';
const TOFU_REF = String.fromCodePoint(0x2ffff);
const CACHE_LIMIT = 4000;

const EXT_FONT_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x20000, 0x2a6df], // Ext B
  [0x2a700, 0x2b739], // Ext C
  [0x2b740, 0x2b81d], // Ext D
  [0x2b820, 0x2cea1], // Ext E
  [0x2ceb0, 0x2ebe0], // Ext F
  [0x2ebf0, 0x2ee5d], // Ext I
  [0x30000, 0x3134a], // Ext G
  [0x31350, 0x323af], // Ext H
];

const COMPAT_SUPP_CODEPOINTS = new Set<number>([
  0x2f825, 0x2f83b, 0x2f840, 0x2f878, 0x2f894, 0x2f8a6, 0x2f8cd,
  0x2f994, 0x2f9bc, 0x2f9d4,
]);

const cache = new Map<string, boolean>();
const sliceLoads = new Map<string, Promise<boolean>>();
let sharedCtx: CanvasRenderingContext2D | null = null;
let tofuInk: Uint8Array | null = null;
let initFailed = false;

export function extFontSliceSlug(cp: number): string | null {
  if (!Number.isFinite(cp) || cp <= 0xffff) return null;
  if (COMPAT_SUPP_CODEPOINTS.has(cp)) {
    return ((cp & ~0xff) >>> 0).toString(16).padStart(5, '0');
  }
  for (let i = 0; i < EXT_FONT_RANGES.length; i++) {
    const [start, end] = EXT_FONT_RANGES[i];
    if (cp >= start && cp <= end) {
      return ((cp & ~0xff) >>> 0).toString(16).padStart(5, '0');
    }
  }
  return null;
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
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return true;
  if (typeof ch !== 'string' || ch.length === 0) return false;
  const cp = ch.codePointAt(0);
  if (cp === undefined || cp <= 0xffff) return true;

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

export async function ensureExtFontLoaded(ch: string, timeoutMs = 3500): Promise<boolean> {
  if (typeof ch !== 'string' || ch.length === 0) return false;
  const cp = ch.codePointAt(0);
  if (cp === undefined) return false;
  if (cp <= 0xffff) return true;

  const slug = extFontSliceSlug(cp);
  if (!slug) return false;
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

  let pending: Promise<boolean> | null = null;
  pending = (async () => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const face = new FontFace(
        'SinosphereExt',
        `url(/api/ext-font/v1/${slug}.woff2) format("woff2")`,
        { unicodeRange: `U+${rangeStart}-${rangeEnd}`, display: 'swap' }
      );
      const loadWork = (async (): Promise<boolean> => {
        try {
          const loaded = await face.load();
          document.fonts.add(loaded);
          await document.fonts.load('48px "SinosphereExt"', ch);
          return true;
        } catch {
          return false;
        }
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
  if (cp <= 0xffff) return canRenderGlyph(ch);
  await ensureExtFontLoaded(ch, timeoutMs);
  // Invalidate any prior cached false result so we re-verify with the newly loaded slice.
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
