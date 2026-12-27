import { describe, expect, it } from 'vitest';
import zlib from 'node:zlib';
import {
  isWasmCoreReady,
  renderLetterOgPngWasm,
  renderRunOgPngWasm,
  type LetterOgTokenInput,
  type OgGlyphItemInput,
} from '../src/lib/server/wasmCore';

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

interface DecodedPng {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  rgb: Uint8Array;
}

function decodePngRgb(bytes: Uint8Array): DecodedPng {
  expect(bytes.length).toBeGreaterThan(64);
  for (let i = 0; i < 8; i++) expect(bytes[i]).toBe(PNG_SIG[i]);

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatParts: Uint8Array[] = [];
  let sawIend = false;

  while (pos + 12 <= bytes.length) {
    const len = dv.getUint32(pos, false);
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    const data = bytes.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;

    if (type === 'IHDR') {
      const idv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      width = idv.getUint32(0, false);
      height = idv.getUint32(4, false);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      sawIend = true;
      break;
    }
  }

  expect(sawIend).toBe(true);
  expect(width).toBe(1200);
  expect(height).toBe(630);
  expect(bitDepth).toBe(8);
  expect(colorType).toBe(2); // 8-bit RGB

  const compressed = Buffer.concat(idatParts.map((u) => Buffer.from(u.buffer, u.byteOffset, u.byteLength)));
  const raw = zlib.inflateSync(compressed);
  const stride = width * 3;
  expect(raw.length).toBe(height * (1 + stride));

  const rgb = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (1 + stride)];
    const rowStart = y * (1 + stride) + 1;
    const outStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const f = raw[rowStart + x];
      const a = x >= 3 ? rgb[outStart + x - 3] : 0;
      const b = y > 0 ? rgb[outStart - stride + x] : 0;
      const c = y > 0 && x >= 3 ? rgb[outStart - stride + x - 3] : 0;
      let val = f;
      if (filter === 1) val = (f + a) & 0xff;
      else if (filter === 2) val = (f + b) & 0xff;
      else if (filter === 3) val = (f + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        val = (f + pr) & 0xff;
      }
      rgb[outStart + x] = val;
    }
  }

  return { width, height, bitDepth, colorType, rgb };
}

function sampleGlyphStrokes(variant: number): Array<Array<[number, number]>> {
  const shift = (variant % 3) * 18;
  return [
    [[220 + shift, 240], [500, 220], [780 - shift, 250]],
    [[500, 170], [495, 500], [505, 830]],
    [[260, 460], [500, 445], [740, 470]],
    [[470, 470], [340, 640], [210, 790]],
    [[530, 475], [665, 650], [800, 800]],
  ];
}

describe('Rust WASM dynamic 1200x630 OG PNG renderer', () => {
  it('renders a valid, compact, inked 10-hands run OG PNG quickly', async () => {
    expect(isWasmCoreReady()).toBe(true);
    const items: OgGlyphItemInput[] = Array.from({ length: 10 }, (_, idx) => ({
      glyphId: `U+${(0x6c38 + idx).toString(16).toUpperCase()}`,
      strokes: sampleGlyphStrokes(idx),
    }));

    const t0 = performance.now();
    const png = await renderRunOgPngWasm({
      id: 'k9m2p4x7',
      title: 'Evan',
      urlLabel: 'sinosphere-sans.com/r/k9m2p4x7',
      items,
    });
    const elapsedMs = performance.now() - t0;

    expect(png.byteLength).toBeGreaterThan(8_000);
    expect(png.byteLength).toBeLessThan(180_000);
    expect(elapsedMs).toBeLessThan(350);

    const decoded = decodePngRgb(png);
    // Count dark/inked pixels inside the main glyph area (y=100..580)
    let inked = 0;
    for (let y = 100; y < 580; y++) {
      for (let x = 40; x < 1160; x++) {
        const i = (y * 1200 + x) * 3;
        if (decoded.rgb[i] < 180 && decoded.rgb[i + 1] < 120) inked++;
      }
    }
    expect(inked).toBeGreaterThan(4_000);
  });

  it('renders letter OG PNGs across washi/night themes and horizontal/vertical directions', async () => {
    const tokens: LetterOgTokenInput[] = [
      { kind: 'glyph', strokes: sampleGlyphStrokes(0) },
      { kind: 'glyph', strokes: sampleGlyphStrokes(1) },
      { kind: 'glyph', strokes: sampleGlyphStrokes(2) },
      { kind: 'newline' },
      { kind: 'glyph', strokes: sampleGlyphStrokes(3) },
      { kind: 'glyph', strokes: sampleGlyphStrokes(4) },
      { kind: 'glyph', strokes: sampleGlyphStrokes(5) },
    ];

    const washiH = await renderLetterOgPngWasm({
      id: 'ab12cd34',
      paper: 'washi',
      ink: 'order',
      dir: 'h',
      sealColor: '#b8372c',
      urlLabel: 'sinosphere-sans.com/l/ab12cd34',
      tokens,
    });
    const nightV = await renderLetterOgPngWasm({
      id: 'zx98cv76',
      paper: 'night',
      ink: 'order',
      dir: 'v',
      sealColor: '#b8372c',
      urlLabel: 'sinosphere-sans.com/l/zx98cv76',
      tokens,
    });

    expect(washiH.byteLength).toBeGreaterThan(6_000);
    expect(washiH.byteLength).toBeLessThan(180_000);
    expect(nightV.byteLength).toBeGreaterThan(6_000);
    expect(nightV.byteLength).toBeLessThan(180_000);

    const decWashi = decodePngRgb(washiH);
    const decNight = decodePngRgb(nightV);

    // Corner pixel brightness verifies light washi vs dark night background
    const washiLum = decWashi.rgb[0] + decWashi.rgb[1] + decWashi.rgb[2];
    const nightLum = decNight.rgb[0] + decNight.rgb[1] + decNight.rgb[2];
    expect(washiLum).toBeGreaterThan(650);
    expect(nightLum).toBeLessThan(140);
  });

  it('handles empty inputs gracefully without throwing', async () => {
    const emptyRun = await renderRunOgPngWasm({ items: [] });
    const emptyLetter = await renderLetterOgPngWasm({
      paper: 'unknown-theme',
      ink: 'unknown-ink',
      dir: 'h',
      tokens: [],
    });
    expect(decodePngRgb(emptyRun).width).toBe(1200);
    expect(decodePngRgb(emptyLetter).height).toBe(630);
  });
});
