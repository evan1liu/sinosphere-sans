/**
 * Typed client helpers for Freehand Phrase Capture API endpoints (`/api/phrases/*`).
 */
import type { EmpiricalKerningEntry, PhraseAnalysis } from '$lib/domain/phraseAnalysis';
import type { PhrasePrompt } from '$lib/domain/phraseCatalog';
import type { PhraseStrokeInput } from '$lib/domain/phraseCodec';
import type { AtlasEntry, GlyphMeta, Stroke } from '$lib/types';

export interface PhraseCapturePayload {
  phrase: string;
  dir: 'h' | 'v';
  strokes: PhraseStrokeInput[];
  canvasW: number;
  canvasH: number;
  undoCount: number;
  clearCount: number;
  durationMs: number;
  pointerType: 'mouse' | 'touch' | 'pen' | 'unknown';
}

export interface PhraseRecentItem {
  id: string;
  phrase: string;
  region: string;
  dir: 'h' | 'v';
  strokeCount: number;
  charCount: number;
  displayName: string;
  createdAt: string;
  strokes: Stroke[];
  gapsMs: number[];
  pointerType: string;
  analysis: PhraseAnalysis;
}

export interface PhraseRoundResponse {
  ok: boolean; region: string; prompts: PhrasePrompt[]; counts: Record<string, number>;
  totalPhraseDrawings: number; kerningCount: number;
  corpusStats?: { totalPhrases: number; byRegion: Record<string, { phrases: number; uniqueChars: number; uniqueBigrams: number }> };
}

export interface PhraseSubmitResponse {
  ok: boolean; id?: string; analysis?: PhraseAnalysis; kerningPairs?: EmpiricalKerningEntry[];
  totalPhraseDrawings?: number; error?: string;
}

export interface PhraseRecentResponse {
  ok: boolean; items: PhraseRecentItem[]; totalPhraseDrawings: number; kerningPairs: EmpiricalKerningEntry[];
  singleCharAtlas: Record<string, AtlasEntry>; singleCharMeta: Record<string, GlyphMeta>;
}

export interface PhraseKerningResponse {
  ok: boolean; dir: 'h' | 'v'; pairs: Record<string, EmpiricalKerningEntry>; list: EmpiricalKerningEntry[];
  classPriors?: Record<string, { meanEm: number; sampleCount: number }>; totalPhraseDrawings: number;
}

export async function fetchPhraseRoundApi(
  region: string, count = 12, seen: ReadonlyArray<string> = [], game = false, excludeChars: ReadonlyArray<string> = []
): Promise<PhraseRoundResponse | null> {
  try {
    const qs = new URLSearchParams({ region, count: String(count) });
    if (seen.length > 0) qs.set('seen', seen.join(','));
    if (game) qs.set('game', '1');
    if (excludeChars.length > 0) qs.set('exclude', excludeChars.join(','));
    const res = await fetch(`/api/phrases/round?${qs.toString()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as PhraseRoundResponse;
    return data?.ok ? data : null;
  } catch { return null; }
}

export async function submitPhraseDrawingApi(params: {
  phrase: string;
  region: string;
  dir: 'h' | 'v';
  strokes: PhraseStrokeInput[];
  canvasW: number;
  canvasH: number;
  undoCount?: number;
  clearCount?: number;
  durationMs?: number;
  sessionId?: string;
  ownerId?: string;
  displayName?: string;
  uiLang?: string;
}): Promise<PhraseSubmitResponse> {
  try {
    const res = await fetch('/api/phrases/drawings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => ({}))) as PhraseSubmitResponse;
    return res.ok && data?.ok ? data : { ok: false, error: data?.error || `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, error: (err as Error)?.message || 'Network error' };
  }
}

export async function fetchPhraseRecentApi(opts: {
  phrase?: string;
  region?: string;
  dir?: 'h' | 'v';
  limit?: number;
}): Promise<PhraseRecentResponse | null> {
  try {
    const qs = new URLSearchParams();
    if (opts.phrase) qs.set('phrase', opts.phrase);
    if (opts.region) qs.set('region', opts.region);
    if (opts.dir) qs.set('dir', opts.dir);
    if (opts.limit) qs.set('limit', String(opts.limit));
    const res = await fetch(`/api/phrases/recent?${qs.toString()}`, { cache: 'no-cache' });
    if (!res.ok) return null;
    const data = (await res.json()) as PhraseRecentResponse;
    return data?.ok ? data : null;
  } catch {
    return null;
  }
}

export async function fetchPhraseKerningApi(dir: 'h' | 'v' = 'h'): Promise<PhraseKerningResponse | null> {
  try {
    const res = await fetch(`/api/phrases/kerning?dir=${dir}`);
    if (!res.ok) return null;
    const data = (await res.json()) as PhraseKerningResponse;
    return data?.ok ? data : null;
  } catch {
    return null;
  }
}
