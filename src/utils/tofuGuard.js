/**
 * Browser Tofu-Box (`▯`) Guard for supplementary-plane CJK Extensions B–I (U+20000+).
 * Prevents mobile/desktop browsers lacking Extension B–I system fonts from prompting
 * users with empty `.notdef` tofu boxes.
 */

const SIZE = 24;
const FONT = '18px "PingFang TC", "Hiragino Sans", "Noto Sans CJK TC", "Microsoft YaHei", sans-serif';
const TOFU_REF = String.fromCodePoint(0x2FFFF);
const CACHE_LIMIT = 4000;

const cache = new Map();
let sharedCtx = null;
let tofuInk = null;
let initFailed = false;

function rasterizeInk(ctx, text) {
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

function getContextAndTofu() {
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

export function canRenderGlyph(ch) {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return true;
  if (typeof ch !== 'string' || ch.length === 0) return false;
  const cp = ch.codePointAt(0);
  if (cp === undefined || cp <= 0xFFFF) return true;

  const cached = cache.get(ch);
  if (cached !== undefined) return cached;
  if (!getContextAndTofu()) return true;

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

  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
  cache.set(ch, renderable);
  return renderable;
}
