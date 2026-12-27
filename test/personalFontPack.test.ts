import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import {
  packDecoderBatch,
  packedSkeletonToCanvasStrokes,
  parseSkeletonPack,
  predTensorToCanvasStrokes,
  resampleCanvasStrokes,
} from '$lib/utils/personalFontPack';

describe('personalFontPack', () => {
  it('resamples raw 0..1000 strokes uniformly to 16 normalized points and filters degenerate strokes', () => {
    const res = resampleCanvasStrokes([
      [[100, 200], [500, 200], [900, 200]],
      [[500, 500]], // degenerate single point -> dropped
      [[200, 100], [200, 900]],
    ]);
    expect(res.numStrokes).toBe(2);
    expect(res.data.length).toBe(2 * 16 * 2);
    // First stroke: horizontal y=0.2 from x=0.1 to 0.9
    expect(res.data[0]).toBeCloseTo(0.1, 4);
    expect(res.data[1]).toBeCloseTo(0.2, 4);
    expect(res.data[15 * 2]).toBeCloseTo(0.9, 4);
    expect(res.data[15 * 2 + 1]).toBeCloseTo(0.2, 4);
    // Midpoint k=7.5 -> k=7 should be 0.1 + 7/15 * 0.8
    expect(res.data[7 * 2]).toBeCloseTo(0.1 + (7 / 15) * 0.8, 4);
  });

  it('parses real exported skel_core_v4.bin & packs decoder batch cleanly', () => {
    const corePath = '/Users/evanliu/sinosphere-font-ml/runs/vec-deformer-v4-visual-a100/web_assets/skel_core_v4.bin';
    if (!fs.existsSync(corePath)) return;
    const raw = fs.readFileSync(corePath);
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const map = parseSkeletonPack(ab);
    expect(map.size).toBe(6800);
    // Must contain Pan-Sinosphere scripts and ZERO Latin A-Z / ASCII digits (R523)
    expect(map.has('愛'.codePointAt(0)!)).toBe(true);
    expect(map.has('한'.codePointAt(0)!)).toBe(true);
    expect(map.has('あ'.codePointAt(0)!)).toBe(true);
    expect(map.has('ㄅ'.codePointAt(0)!)).toBe(true);
    expect(map.has('A'.codePointAt(0)!)).toBe(false);
    expect(map.has('5'.codePointAt(0)!)).toBe(false);

    const love = map.get('愛'.codePointAt(0)!)!;
    const canvasStrokes = packedSkeletonToCanvasStrokes(love);
    expect(canvasStrokes.length).toBe(love.numStrokes);
    expect(canvasStrokes[0].length).toBe(16);

    const batch = packDecoderBatch([love, map.get('한'.codePointAt(0)!)!]);
    expect(batch.B).toBe(2);
    expect(batch.S).toBe(Math.max(love.numStrokes, map.get('한'.codePointAt(0)!)!.numStrokes));
    const roundtrip = predTensorToCanvasStrokes(batch.tgtX, 0, batch.S, love.numStrokes);
    expect(roundtrip.length).toBe(love.numStrokes);
  });
});
