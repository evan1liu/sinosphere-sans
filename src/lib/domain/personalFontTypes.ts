import type { RegionId, Stroke } from '$lib/types';

export type PersonalFontRegion = 'cn' | 'tw' | 'hk' | 'jp' | 'kr';
export type PersonalFontTier = 'core' | 'bmp';

export interface PersonalFontReference {
  char: string;
  glyphId: string;
  /** Raw strokes in 0..1000 Sinosphere canvas coordinate space */
  strokes: Stroke[];
  source: 'd1' | 'drawn';
  region?: RegionId;
}

export interface PersonalFontPrompt {
  char: string;
  glyphId: string;
  script: 'hanzi' | 'hangul' | 'hiragana' | 'katakana' | 'bopomofo';
  reading?: string;
}

export interface PersonalFontPreviewGlyph {
  char: string;
  codepoint: number;
  /** Deformed strokes in 0..1000 canvas coordinates */
  strokes: Stroke[];
  /** Per-stroke relative weight multiplier (~0.70..1.35) */
  strokeWeights?: number[];
  /** Canonical baseline strokes in 0..1000 canvas coordinates for comparison */
  canonicalStrokes?: Stroke[];
  /** True if this glyph came directly from user's own drawn reference */
  isUserReference?: boolean;
}

export interface PersonalFontProgress {
  phase: 'loading_assets' | 'encoding' | 'generating' | 'compiling_ttf' | 'done' | 'error';
  current: number;
  total: number;
  percent: number;
  message: string;
}

export interface PersonalFontManifest {
  version: string;
  coreCount: number;
  bmpCount: number;
  files: Record<string, { size: number }>;
  promptsByRegion: Record<PersonalFontRegion, PersonalFontPrompt[]>;
}

export interface PersonalFontBuildResult {
  blob: Blob;
  filename: string;
  familyName: string;
  glyphCount: number;
  durationMs: number;
}
