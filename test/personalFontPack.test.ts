import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import {
  NUM_POINTS,
  alignTargetStrokes,
  decodePackedSkeletonFloat,
  packDecoderBatch,
  packedSkeletonToCanvasStrokes,
  parseSkeletonPack,
  predTensorToCanvasStrokes,
  resampleCanvasStrokes,
} from '$lib/utils/personalFontPack';
import type { Stroke } from '$lib/types';

function makeResampled(strokes: Stroke[]): Float32Array {
  return resampleCanvasStrokes(strokes).data;
}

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
    // Midpoint k=7 -> 0.1 + 7/15 * 0.8
    expect(res.data[7 * 2]).toBeCloseTo(0.1 + (7 / 15) * 0.8, 4);
  });

  it('Hungarian-aligns reordered and direction-reversed strokes to canonical strokes (parity with model/geometry.py)', () => {
    const canonStrokes: Stroke[] = [
      [[200, 200], [800, 200]], // stroke 0: top horizontal left -> right
      [[500, 200], [500, 800]], // stroke 1: center vertical top -> bottom
      [[200, 800], [800, 800]], // stroke 2: bottom horizontal left -> right
    ];
    // Writer drew strokes in order [2, 0 (reversed!), 1 (reversed!)] with slight personal slant
    const writerStrokes: Stroke[] = [
      [[210, 790], [790, 810]], // corresponds to canon 2 (forward)
      [[810, 210], [190, 195]], // corresponds to canon 0 (reversed!)
      [[505, 810], [495, 190]], // corresponds to canon 1 (reversed!)
    ];
    const canon = makeResampled(canonStrokes);
    const writer = makeResampled(writerStrokes);
    const aligned = alignTargetStrokes(canon, writer, 3);

    const stride = NUM_POINTS * 2;
    // Aligned stroke 0 should match canon 0 (left ~0.19 -> right ~0.81 at y~0.20)
    expect(aligned[0]).toBeCloseTo(0.19, 3);
    expect(aligned[1]).toBeCloseTo(0.195, 3);
    expect(aligned[15 * 2]).toBeCloseTo(0.81, 3);
    expect(aligned[15 * 2 + 1]).toBeCloseTo(0.21, 3);

    // Aligned stroke 1 should match canon 1 (top ~0.19 -> bottom ~0.81 at x~0.50)
    expect(aligned[stride]).toBeCloseTo(0.495, 3);
    expect(aligned[stride + 1]).toBeCloseTo(0.19, 3);
    expect(aligned[stride + 15 * 2]).toBeCloseTo(0.505, 3);
    expect(aligned[stride + 15 * 2 + 1]).toBeCloseTo(0.81, 3);

    // Aligned stroke 2 should match canon 2 (left ~0.21 -> right ~0.79 at y~0.80)
    expect(aligned[2 * stride]).toBeCloseTo(0.21, 3);
    expect(aligned[2 * stride + 1]).toBeCloseTo(0.79, 3);
    expect(aligned[2 * stride + 15 * 2]).toBeCloseTo(0.79, 3);
    expect(aligned[2 * stride + 15 * 2 + 1]).toBeCloseTo(0.81, 3);
  });

  it('aligns a single reversed stroke forward and preserves already-aligned strokes', () => {
    const canon = makeResampled([[[150, 500], [850, 500]]]);
    const reversed = makeResampled([[[860, 510], [140, 490]]]);
    const aligned = alignTargetStrokes(canon, reversed, 1);
    expect(aligned[0]).toBeCloseTo(0.14, 3);
    expect(aligned[15 * 2]).toBeCloseTo(0.86, 3);

    const alreadyAligned = alignTargetStrokes(canon, canon, 1);
    for (let i = 0; i < canon.length; i++) expect(alreadyAligned[i]).toBeCloseTo(canon[i], 6);
  });

  it('parses real exported skel_core_v4.bin, decodes float skeletons, & packs decoder batch cleanly', () => {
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
    const decodedFloat = decodePackedSkeletonFloat(love);
    expect(decodedFloat.numStrokes).toBe(love.numStrokes);
    expect(decodedFloat.data.length).toBe(love.numStrokes * NUM_POINTS * 2);
    expect(decodedFloat.data[0]).toBeCloseTo(love.coordsU8[0] / 255, 6);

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
