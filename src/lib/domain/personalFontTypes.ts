import type { RegionId, Stroke } from '$lib/types';

export type PersonalFontRegion = 'cn' | 'tw' | 'hk' | 'jp' | 'kr';
export type PersonalFontTier = 'core' | 'bmp';

export interface PersonalFontReference {
  char: string;
  glyphId: string;
  /** Raw strokes in 0..1000 Sinosphere canvas coordinate space */
  strokes: Stroke[];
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
  /** Neural-decoder strokes in 0..1000 canvas coordinates (never the writer's raw samples) */
  strokes: Stroke[];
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
  arch?: string;
  decoderMode?: string;
  odeSteps?: number;
  cfgScale?: number;
  solver?: string;
  dStyle?: number;
  numStyleQueries?: number;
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
