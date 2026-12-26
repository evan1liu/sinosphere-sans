import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import {
  DEFAULT_EM_BOX, blendEmBox, computeLetterBoxLayout, emBoxOpticalStrokeScale,
  getRefEmBox, projectStrokesToEmBox, resolveGlyphEmBox, type EmBox,
} from '$lib/domain/glyphBox';
import refEmBoxRaw from '$lib/domain/refEmBoxData.json';
import { buildTrueTypeFont } from '$lib/domain/fontBuilder';
import { buildLetterTimeline } from '$lib/utils/letterShare';
import { CATALOG_BY_CHAR } from '$lib/server/catalog';
import type { AtlasEntry, Stroke } from '$lib/types';

function bboxOf(strokes: ReadonlyArray<Stroke>): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of strokes) for (const [x, y] of s) {
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

function parseGlyphBboxFromTtf(ttf: Uint8Array, cp: number) {
  const dv = new DataView(ttf.buffer, ttf.byteOffset, ttf.byteLength);
  const tables: Record<string, { off: number; len: number }> = {};
  for (let i = 0; i < dv.getUint16(4, false); i++) {
    const p = 12 + i * 16;
    tables[String.fromCharCode(ttf[p], ttf[p + 1], ttf[p + 2], ttf[p + 3])] = { off: dv.getUint32(p + 8, false), len: dv.getUint32(p + 12, false) };
  }
  const cmapOff = tables.cmap.off;
  let f4 = -1;
  for (let i = 0; i < dv.getUint16(cmapOff + 2, false); i++) {
    const sub = cmapOff + dv.getUint32(cmapOff + 8 + i * 8, false);
    if (dv.getUint16(sub, false) === 4) { f4 = sub; break; }
  }
  let gid = 0;
  const sc = dv.getUint16(f4 + 6, false) >>> 1;
  const endB = f4 + 14, startB = endB + sc * 2 + 2, deltaB = startB + sc * 2, rangeB = deltaB + sc * 2;
  for (let i = 0; i < sc; i++) {
    if (cp > dv.getUint16(endB + i * 2, false)) continue;
    const start = dv.getUint16(startB + i * 2, false);
    if (cp < start) break;
    const delta = dv.getInt16(deltaB + i * 2, false), ro = dv.getUint16(rangeB + i * 2, false);
    gid = ro === 0 ? (cp + delta) & 0xffff : ((dv.getUint16(rangeB + i * 2 + ro + (cp - start) * 2, false) + delta) & 0xffff);
    break;
  }
  const aw = dv.getUint16(tables.hmtx.off + gid * 4, false);
  const lsb = dv.getInt16(tables.hmtx.off + gid * 4 + 2, false);
  const gOff = tables.glyf.off + dv.getUint32(tables.loca.off + gid * 4, false);
  return {
    gid, aw, lsb,
    xMin: dv.getInt16(gOff + 2, false), yMin: dv.getInt16(gOff + 4, false),
    xMax: dv.getInt16(gOff + 6, false), yMax: dv.getInt16(gOff + 8, false),
  };
}

describe('glyphBox OpenType prior -> Bayesian K1 blend, projection & R449 1x Letter timing', () => {
  it('automatically discovers small kana, Bopomofo tone marks, and CJK punctuation while keeping full-em glyphs default', () => {
    for (const ch of ['っ', 'ょ', 'ぁ', 'ゃ', 'ッ', 'ョ', 'ˊ', 'ˇ', 'ˋ', '˙', '。', '，', '、', '“', '”', '「', '」', '（', '）']) {
      expect(getRefEmBox(ch), `expected ref box for ${ch}`).not.toBeNull();
    }
    for (const ch of ['つ', 'よ', '待', '和', '字', '读', '等', 'ㄏ', 'ㄜ', '…', '一', '愛', '한', '인']) {
      expect(getRefEmBox(ch), `expected default full-frame for ${ch}`).toBeNull();
    }

    const tsuSmall = getRefEmBox('っ')!, yoSmall = getRefEmBox('ょ')!;
    expect(tsuSmall[2] - tsuSmall[0]).toBeLessThan(560);
    expect((tsuSmall[1] + tsuSmall[3]) / 2).toBeGreaterThan(580);
    expect(yoSmall[3]).toBeGreaterThan(800);

    const tone2 = getRefEmBox('ˊ')!, tone4 = getRefEmBox('ˋ')!;
    expect(tone2[3] - tone2[1]).toBeLessThan(260);
    expect(tone2[3]).toBeLessThan(360);
    expect(tone4[3]).toBeLessThan(360);

    const period = getRefEmBox('。')!, comma = getRefEmBox('，')!;
    expect(period[2]).toBeLessThan(420);
    expect(period[1]).toBeGreaterThan(620);
    expect(comma[2]).toBeLessThan(400);
    expect(comma[1]).toBeGreaterThan(680);

    const openQ = getRefEmBox('“')!, closeQ = getRefEmBox('”')!;
    expect(openQ[0]).toBeGreaterThan(600);
    expect(openQ[3]).toBeLessThan(380);
    expect(closeQ[2]).toBeLessThan(400);
    expect(closeQ[3]).toBeLessThan(380);
  });

  it('smoothly blends OpenType prior into live K1 crowd rawBbox via Bayesian weighting', () => {
    const ref: EmBox = [200, 660, 380, 840], crowd: EmBox = [260, 620, 460, 820];
    expect(blendEmBox(ref, crowd, 0, 5)).toEqual(ref);
    expect(blendEmBox(null, null, 0, 5)).toBeNull();

    const at1 = blendEmBox(ref, crowd, 1, 5)!;
    const at5 = blendEmBox(ref, crowd, 5, 5)!;
    const at20 = blendEmBox(ref, crowd, 20, 5)!;
    expect(at5).toEqual([230, 640, 420, 830]);
    expect(at1[0]).toBeGreaterThan(ref[0]);
    expect(at1[0]).toBeLessThan(at5[0]);
    expect(at20[0]).toBeGreaterThan(at5[0]);
    expect(at20[0]).toBeLessThan(crowd[0]);

    const learned = blendEmBox(null, crowd, 5, 5)!;
    expect(learned[0]).toBeCloseTo((DEFAULT_EM_BOX[0] + crowd[0]) / 2, 1);
    expect(learned[3]).toBeCloseTo((DEFAULT_EM_BOX[3] + crowd[3]) / 2, 1);
  });

  it('projects strokes isotropically, preserves thin marks, keeps showNumbers badges unclipped across all 256 ref glyphs, and trims proportional Letter layout', () => {
    const fullSquare: Stroke[] = [[[150, 180], [850, 180], [850, 820], [150, 820], [150, 180]]];
    const pb = bboxOf(projectStrokesToEmBox(fullSquare, '。'));
    expect((pb[2] - pb[0]) / (pb[3] - pb[1])).toBeCloseTo(700 / 640, 2);
    expect(pb[2] - pb[0]).toBeLessThan(220);
    expect(pb[1]).toBeGreaterThan(640);
    expect(pb[2]).toBeLessThan(420);

    const tb = bboxOf(projectStrokesToEmBox([[[135, 220], [860, 220], [860, 775]]], 'っ'));
    expect(tb[2] - tb[0]).toBeGreaterThan(480);
    expect(tb[2] - tb[0]).toBeLessThan(560);
    expect((tb[1] + tb[3]) / 2).toBeGreaterThan(580);

    const yi: Stroke[] = [[[130, 500], [870, 500]]];
    expect(projectStrokesToEmBox(yi, '一')).toBe(yi);
    expect(projectStrokesToEmBox(fullSquare, '愛')).toBe(fullSquare);

    const bb = bboxOf(projectStrokesToEmBox([[[480, 140], [520, 620]], [[500, 810], [500, 830]]], '！'));
    expect(bb[3] - bb[1]).toBeGreaterThan(540);

    // Every projected glyph in refEmBoxData.json keeps stroke-order badge centers safely inside [36, 964]
    // so max active badge radius (34) never clips outside the 0..1000 CharDetailPanel canvas.
    for (const gid of Object.keys(refEmBoxRaw)) {
      const b = bboxOf(projectStrokesToEmBox(fullSquare, gid));
      expect(b[0], `${gid} xMin`).toBeGreaterThanOrEqual(36);
      expect(b[1], `${gid} yMin`).toBeGreaterThanOrEqual(36);
      expect(b[2], `${gid} xMax`).toBeLessThanOrEqual(964);
      expect(b[3], `${gid} yMax`).toBeLessThanOrEqual(964);
    }

    const periodLay = computeLetterBoxLayout(resolveGlyphEmBox('。'));
    const openQLay = computeLetterBoxLayout(resolveGlyphEmBox('“'));
    const toneLay = computeLetterBoxLayout(resolveGlyphEmBox('ˊ'));
    const tsuLay = computeLetterBoxLayout(resolveGlyphEmBox('っ'));
    expect(periodLay.proportional && openQLay.proportional && toneLay.proportional).toBe(true);
    expect(periodLay.advance).toBeLessThan(0.6);
    expect(periodLay.viewBox.endsWith(' 830')).toBe(true);
    expect(tsuLay.proportional).toBe(false);
    expect(emBoxOpticalStrokeScale(resolveGlyphEmBox('。'))).toBeLessThan(1);
    expect(emBoxOpticalStrokeScale(resolveGlyphEmBox('っ'))).toBe(1);
  });

  it('applies em-box proportions inside buildTrueTypeFont (.ttf) for small kana, tones, and punctuation', () => {
    const square: Stroke[] = [[[150, 150], [850, 150], [850, 850], [150, 850], [150, 150]]];
    const ttf = buildTrueTypeFont([
      { char: 'つ', strokes: [[[140, 220], [860, 220], [860, 780]]] },
      { char: 'っ', strokes: [[[140, 220], [860, 220], [860, 780]]] },
      { char: 'よ', strokes: square }, { char: 'ょ', strokes: square },
      { char: 'ˊ', strokes: [[[200, 800], [800, 200]]] },
      { char: '。', strokes: square }, { char: '“', strokes: square }, { char: '和', strokes: square },
    ], { timestamp: 1735689600000 });

    const bigTsu = parseGlyphBboxFromTtf(ttf, 'つ'.codePointAt(0)!);
    const smallTsu = parseGlyphBboxFromTtf(ttf, 'っ'.codePointAt(0)!);
    expect(smallTsu.xMax - smallTsu.xMin).toBeLessThan((bigTsu.xMax - bigTsu.xMin) * 0.82);
    expect((smallTsu.yMin + smallTsu.yMax) / 2).toBeLessThan((bigTsu.yMin + bigTsu.yMax) / 2);

    const bigYo = parseGlyphBboxFromTtf(ttf, 'よ'.codePointAt(0)!);
    const smallYo = parseGlyphBboxFromTtf(ttf, 'ょ'.codePointAt(0)!);
    expect(smallYo.yMax - smallYo.yMin).toBeLessThan((bigYo.yMax - bigYo.yMin) * 0.85);

    const period = parseGlyphBboxFromTtf(ttf, '。'.codePointAt(0)!);
    const he = parseGlyphBboxFromTtf(ttf, '和'.codePointAt(0)!);
    expect(period.yMax - period.yMin).toBeLessThan((he.yMax - he.yMin) * 0.4);
    expect(period.yMax).toBeLessThan(320);
    expect(period.aw).toBeLessThanOrEqual(420);

    const tone = parseGlyphBboxFromTtf(ttf, 'ˊ'.codePointAt(0)!);
    expect(tone.yMin).toBeGreaterThan(450);
    expect(tone.aw).toBeLessThanOrEqual(420);
  });

  it('preserves exact 1x real-time Write a Letter timing (R449) and compiles all updated Svelte components cleanly', () => {
    const sentence = 'ちょっと待って，“和”字读ㄏㄜˊ、ㄏㄨㄛˋ……等。';
    const atlas: Record<string, AtlasEntry> = {};
    for (const ch of Array.from(sentence)) {
      const m = CATALOG_BY_CHAR[ch];
      if (!m || atlas[m.id]) continue;
      atlas[m.id] = { n: 40, s: [[[160, 180], [820, 180]], [[160, 480], [820, 480]]], o: [0, 1] };
    }
    const tl = buildLetterTimeline(sentence, atlas, CATALOG_BY_CHAR);
    // Exact R449 real-time 1x constants: 140 + (660/1000)*340 = 364ms drawMs, 95ms intra-char gap, 210ms inter-char gap
    expect(tl.steps[0]).toEqual({ drawMs: 364, gapMs: 95 });
    expect(tl.steps[1]).toEqual({ drawMs: 364, gapMs: 210 });

    const tokPeriod = tl.lines[0].find((t) => t.ch === '。')!;
    const tokSmallTsu = tl.lines[0].find((t) => t.ch === 'っ')!;
    expect(tokPeriod.advance).toBeLessThan(0.6);
    expect(bboxOf(tokPeriod.projectedStrokes!)[1]).toBeGreaterThan(640);
    expect(bboxOf(tokSmallTsu.projectedStrokes!)[1]).toBeGreaterThan(360);

    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const components = [
      'src/lib/components/GlyphSvg.svelte', 'src/lib/components/LetterPaper.svelte',
      'src/lib/components/LetterView.svelte', 'src/lib/components/MatrixGrid.svelte',
      'src/lib/components/CharDetailPanel.svelte', 'src/lib/components/RelatedCharactersGrid.svelte',
      'src/lib/components/GlyphWritingsGallery.svelte', 'src/lib/components/RunCard.svelte',
      'src/lib/components/SessionResultsView.svelte',
    ];
    for (const rel of components) {
      const compiled = compile(fs.readFileSync(path.join(root, rel), 'utf8'), { filename: path.basename(rel), generate: 'server' });
      expect(compiled.warnings, `Svelte warnings in ${rel}`).toEqual([]);
    }
    // R449 guard: no speed toggle or speedup in LetterView
    const lvSrc = fs.readFileSync(path.join(root, 'src/lib/components/LetterView.svelte'), 'utf8');
    expect(lvSrc).not.toContain('letter-speed-btn');
    expect(lvSrc).not.toContain('speedMult');
    // R436 guard: MatrixGrid keeps viewport-entry animateWave & autoFit while passing glyphId
    const mgSrc = fs.readFileSync(path.join(root, 'src/lib/components/MatrixGrid.svelte'), 'utf8');
    expect(mgSrc).toContain('glyphId={g.id}');
    expect(mgSrc).toContain('animateWave={liveTick > 0 || waveDelay !== undefined}');
  });
});
