/**
 * Single source of truth for Sinosphere Sans's deterministic 4-part semantic `.ttf`
 * partitioning, R2 keys, `@font-face` `unicode-range` CSS, and D1 codepoint range slices.
 *
 * Every Unicode codepoint maps permanently to one semantic part so glyphs never shift
 * between `.ttf` files across hourly rebuilds and every part remains safely below
 * OpenType's 65,535 `maxp.numGlyphs` hard ceiling through 135k–160k+ characters.
 */

export type FontPartId = 'regular' | 'ext-a' | 'ext-b' | 'historical';

export interface FontPartSpec {
  readonly id: FontPartId;
  readonly suffix: string;
  readonly filename: string;
  readonly key: string;
  readonly familyName: string;
  readonly unicodeRangeCss: string;
  readonly description: string;
  /** Disjoint, strictly ascending inclusive `[startCp, endCp]` codepoint ranges owned by this part. */
  readonly codepointRanges: ReadonlyArray<readonly [number, number]>;
}

export interface FontPartManifestLike {
  id: FontPartId;
  key: string;
  filename: string;
  familyName: string;
  glyphCount: number;
  sizeBytes: number;
  unicodeRangeCss: string;
  etag?: string;
}

export interface D1IdRangeSlice {
  readonly idLen: number;
  readonly minId: string;
  readonly maxId: string;
  readonly startCp: number;
  readonly endCp: number;
}

export const FONT_MANIFEST_KEY = 'manifest.json';
export const FONT_PACK_KEY = 'font-pack.json';
export const FONT_REGULAR_KEY = 'SinosphereSans-Regular.ttf';
export const FONT_ZIP_KEY = 'SinosphereSans-Complete.zip';
export const FONT_CSS_KEY = 'sinosphere-sans.css';

export const FONT_PARTS: readonly FontPartSpec[] = [
  {
    id: 'regular',
    suffix: 'Regular',
    filename: 'SinosphereSans-Regular.ttf',
    key: 'SinosphereSans-Regular.ttf',
    familyName: 'Sinosphere Sans',
    unicodeRangeCss: 'U+0000-FFFF',
    description: 'Core BMP: URO, CJK Ext A, Hangul Syllables & Old Hangul Jamo, Kana, Bopomofo, Radicals, Strokes, Kanbun, Punctuation',
    codepointRanges: [[0x0000, 0xffff]],
  },
  {
    id: 'ext-a',
    suffix: 'ExtA',
    filename: 'SinosphereSans-ExtA.ttf',
    key: 'SinosphereSans-ExtA.ttf',
    familyName: 'Sinosphere Sans Ext A',
    unicodeRangeCss: 'U+20000-2A6DF, U+2F800-2FA1D',
    description: 'CJK Unified Ideographs Extension B and CJK Compatibility Ideographs Supplement',
    codepointRanges: [
      [0x20000, 0x2a6df],
      [0x2f800, 0x2fa1f],
    ],
  },
  {
    id: 'ext-b',
    suffix: 'ExtB',
    filename: 'SinosphereSans-ExtB.ttf',
    key: 'SinosphereSans-ExtB.ttf',
    familyName: 'Sinosphere Sans Ext B',
    unicodeRangeCss: 'U+2A700-2EE5D, U+30000-39FFF',
    description: 'CJK Unified Ideographs Extensions C–J (with headroom through U+39FFF for future Ext K)',
    codepointRanges: [
      [0x2a700, 0x2f7ff],
      [0x30000, 0x39fff],
    ],
  },
  {
    id: 'historical',
    suffix: 'Historical',
    filename: 'SinosphereSans-Historical.ttf',
    key: 'SinosphereSans-Historical.ttf',
    familyName: 'Sinosphere Sans Historical',
    unicodeRangeCss: 'U+16FE0-191DF, U+1AFF0-1B2FB, U+1D300-1D378, U+3D000-3FC3F',
    description: 'Tangut, Khitan Small, Jurchen, Hentaigana & Extended Kana, Nushu, Small Seal, Counting Rods, Ideographic Symbols',
    codepointRanges: [
      [0x10000, 0x1ffff],
      [0x2fa20, 0x2ffff],
      [0x3a000, 0xfffff],
      [0x100000, 0x10ffff],
    ],
  },
] as const;

export const FONT_PART_BY_ID: Readonly<Record<FontPartId, FontPartSpec>> = {
  regular: FONT_PARTS[0],
  'ext-a': FONT_PARTS[1],
  'ext-b': FONT_PARTS[2],
  historical: FONT_PARTS[3],
};

export const FONT_PART_BY_FILENAME: ReadonlyMap<string, FontPartSpec> = new Map(
  FONT_PARTS.map((p) => [p.filename, p])
);

/**
 * Deterministically routes any valid Unicode scalar value (`0x0000..0x10FFFF`)
 * to its permanent semantic Sinosphere Sans `.ttf` part.
 */
export function classifyFontPart(cp: number): FontPartId {
  if (cp <= 0xffff) return 'regular';
  if ((cp >= 0x20000 && cp <= 0x2a6df) || (cp >= 0x2f800 && cp <= 0x2fa1f)) return 'ext-a';
  if ((cp >= 0x2a700 && cp <= 0x2f7ff) || (cp >= 0x30000 && cp <= 0x39fff)) return 'ext-b';
  return 'historical';
}

export function getFontPartSpec(
  id: FontPartId,
  baseFamily = 'Sinosphere Sans'
): { id: FontPartId; key: string; filename: string; familyName: string; unicodeRangeCss: string; description: string } {
  const spec = FONT_PART_BY_ID[id];
  const trimmed = String(baseFamily || 'Sinosphere Sans').trim() || 'Sinosphere Sans';
  if (trimmed === 'Sinosphere Sans') {
    return {
      id: spec.id,
      key: spec.key,
      filename: spec.filename,
      familyName: spec.familyName,
      unicodeRangeCss: spec.unicodeRangeCss,
      description: spec.description,
    };
  }
  const prefix = trimmed.replace(/[^A-Za-z0-9]/g, '') || 'SinosphereSans';
  const filename = `${prefix}-${spec.suffix}.ttf`;
  const familyName =
    id === 'regular'
      ? trimmed
      : id === 'ext-a'
        ? `${trimmed} Ext A`
        : id === 'ext-b'
          ? `${trimmed} Ext B`
          : `${trimmed} Historical`;
  return {
    id: spec.id,
    key: filename,
    filename,
    familyName,
    unicodeRangeCss: spec.unicodeRangeCss,
    description: spec.description,
  };
}

export function formatGlyphId(cp: number): string {
  const hex = cp.toString(16).toUpperCase();
  return `U+${hex.length < 4 ? hex.padStart(4, '0') : hex}`;
}

/**
 * Converts a semantic part's codepoint ranges into exact fixed-hex-length
 * `[minId, maxId]` slices for SQLite PRIMARY KEY range scans on `glyph_id`.
 */
export function getPartD1IdRanges(id: FontPartId): D1IdRangeSlice[] {
  const spec = FONT_PART_BY_ID[id];
  const slices: D1IdRangeSlice[] = [];
  const boundaries: ReadonlyArray<readonly [number, number, number]> = [
    [0x0000, 0xffff, 6],
    [0x10000, 0xfffff, 7],
    [0x100000, 0x10ffff, 8],
  ];
  for (const [startCp, endCp] of spec.codepointRanges) {
    for (const [bStart, bEnd, idLen] of boundaries) {
      const lo = Math.max(startCp, bStart);
      const hi = Math.min(endCp, bEnd);
      if (lo <= hi) {
        slices.push({
          idLen,
          minId: formatGlyphId(lo),
          maxId: formatGlyphId(hi),
          startCp: lo,
          endCp: hi,
        });
      }
    }
  }
  return slices;
}

/**
 * Generates unified `@font-face` CSS mapping all non-empty semantic `.ttf` parts
 * under a single `font-family: 'Sinosphere Sans'` via `unicode-range`.
 */
export function buildFontFaceCss(
  parts: ReadonlyArray<Pick<FontPartManifestLike, 'id' | 'filename' | 'unicodeRangeCss' | 'glyphCount'>>,
  opts: { familyName?: string; urlPrefix?: string; version?: string } = {}
): string {
  const familyName = opts.familyName || 'Sinosphere Sans';
  const urlPrefix = opts.urlPrefix ?? './';
  const lines: string[] = [
    `/* ${familyName}${opts.version ? ` (${opts.version})` : ''} — CC0 1.0 Universal (Public Domain) */`,
    `/* Unified @font-face stylesheet across deterministic semantic TrueType parts */`,
    '',
  ];
  for (const part of parts) {
    const src = `${urlPrefix}${part.filename}`;
    lines.push(`/* ${part.id} (${part.glyphCount.toLocaleString('en-US')} glyphs) */`);
    lines.push('@font-face {');
    lines.push(`  font-family: '${familyName}';`);
    lines.push('  font-style: normal;');
    lines.push('  font-weight: 400;');
    lines.push('  font-display: swap;');
    lines.push(`  src: url('${src}') format('truetype');`);
    lines.push(`  unicode-range: ${part.unicodeRangeCss};`);
    lines.push('}');
    lines.push('');
  }
  return lines.join('\n');
}
