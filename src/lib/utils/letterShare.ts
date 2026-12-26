import { strokeLength } from '$lib/domain/strokeGeometry';
import {
  computeLetterBoxLayout, emBoxOpticalStrokeScale, projectStrokesToEmBox, resolveGlyphEmBox, type EmBox,
} from '$lib/domain/glyphBox';
import {
  LETTER_PAPER_MAP, LETTER_PAPER_BY_CODE, LETTER_INK_MAP, LETTER_INK_BY_CODE,
  LETTER_SEAL_MAP, LETTER_SEAL_BY_CODE, isNarrowPunct,
} from '$lib/domain/letterThemes';
import { getLatinGlyph, type LatinGlyph } from '$lib/domain/latinStrokes';
import { sortFlagsByPopulation } from '$lib/constants';
import type { AtlasEntry, GlyphMeta, LetterData, Stroke } from '$lib/types';

export const MAX_LETTER_LEN = 120;
const MAX_FROM_LEN = 32;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const GRAPHEME_SEG = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
const EMOJI_RE = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
export const PUNCT_ALIAS: Record<string, string> = {
  '!': '！', '?': '？', ',': '，', ':': '：', ';': '；', '(': '（', ')': '）', '~': '～',
};

export function splitGraphemes(str: string): string[] {
  const s = String(str ?? '');
  if (!s) return [];
  if (!GRAPHEME_SEG) return Array.from(s);
  const out: string[] = [];
  for (const seg of GRAPHEME_SEG.segment(s)) out.push(seg.segment);
  return out;
}

const sliceCp = (s: string, n: number): string => splitGraphemes(s).slice(0, n).join('');
const normText = (s: string): string => sliceCp(String(s ?? '').replace(/\r\n?/g, '\n'), MAX_LETTER_LEN);

function encodeUtf8B64u(str: string): string {
  if (!str) return '';
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeUtf8B64u(b64u: string): string | null {
  if (!b64u) return '';
  if (!/^[A-Za-z0-9\-_]+$/.test(b64u)) return null;
  const pad = b64u.length % 4 === 0 ? '' : '='.repeat(4 - (b64u.length % 4));
  const bin = atob(b64u.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export function encodeLetterPayload(p: Partial<LetterData> = {}): string {
  const safeText = normText(p.text || '');
  const safeTo = sliceCp(String(p.to || '').trim(), MAX_FROM_LEN);
  const safeFrom = sliceCp(String(p.from || '').trim(), MAX_FROM_LEN);
  const pc = (LETTER_PAPER_MAP[p.paper || 'washi'] || LETTER_PAPER_MAP.washi).code;
  const inkKey = p.colorByOrder && (!p.ink || p.ink === 'sumi') ? 'order' : p.ink || 'sumi';
  const ic = (LETTER_INK_MAP[inkKey] || LETTER_INK_MAP.sumi).code;
  const dc = p.dir === 'v' ? 'v' : 'h';
  const sc = (LETTER_SEAL_MAP[p.seal || 'gong'] || LETTER_SEAL_MAP.gong).code;
  return `v2~${pc}${ic}${dc}${sc}~${encodeUtf8B64u(safeTo)}~${encodeUtf8B64u(safeFrom)}~${encodeUtf8B64u(safeText)}`;
}

export function decodeLetterPayload(rawHash: string): LetterData | null {
  if (!rawHash || typeof rawHash !== 'string') return null;
  try {
    let clean = rawHash.trim().replace(/^#/, '').replace(/^letter=/, '').trim();
    if (!clean.startsWith('v1~') && !clean.startsWith('v2~') && clean.includes('%')) {
      clean = decodeURIComponent(clean).replace(/^#?letter=/, '').trim();
    }
    const parts = clean.split('~');
    if (parts[0] === 'v1' && parts.length === 4 && (parts[1] === '0' || parts[1] === '1')) {
      const rawFrom = decodeUtf8B64u(parts[2]), rawText = decodeUtf8B64u(parts[3]);
      if (rawFrom === null || rawText === null) return null;
      const text = normText(rawText);
      if (!text.trim()) return null;
      const colorByOrder = parts[1] === '1';
      return { text, to: '', from: sliceCp(rawFrom.trim(), MAX_FROM_LEN), paper: 'washi', ink: colorByOrder ? 'order' : 'sumi', dir: 'h', seal: 'gong', colorByOrder };
    }
    if (parts[0] === 'v2' && parts.length === 5 && parts[1].length === 4) {
      const [pc, ic, dc, sc] = parts[1];
      const paper = LETTER_PAPER_BY_CODE[pc], ink = LETTER_INK_BY_CODE[ic], seal = LETTER_SEAL_BY_CODE[sc];
      if (!paper || !ink || !seal || (dc !== 'h' && dc !== 'v')) return null;
      const rawTo = decodeUtf8B64u(parts[2]), rawFrom = decodeUtf8B64u(parts[3]), rawText = decodeUtf8B64u(parts[4]);
      if (rawTo === null || rawFrom === null || rawText === null) return null;
      const text = normText(rawText);
      if (!text.trim()) return null;
      return { text, to: sliceCp(rawTo.trim(), MAX_FROM_LEN), from: sliceCp(rawFrom.trim(), MAX_FROM_LEN), paper, ink, dir: dc, seal, colorByOrder: ink === 'order' };
    }
    return null;
  } catch {
    return null;
  }
}

export function buildLetterUrl(payload: Partial<LetterData>): string {
  const encoded = encodeLetterPayload(payload);
  return typeof window === 'undefined' ? `/letter#letter=${encoded}` : `${window.location.origin}/letter#letter=${encoded}`;
}

export interface OrderedStrokeInfo { canonicalIdx: number; stepIdx: number; pts: Stroke; len: number; }
export interface LetterKerningEntry { kernEm: number; sampleCount?: number; }
export interface LetterToken {
  idx: number; ch: string; kind: 'space' | 'glyph' | 'latin' | 'emoji' | 'fallback';
  narrow: boolean; meta: GlyphMeta | null; entry: AtlasEntry | null;
  latin?: LatinGlyph; ordered: OrderedStrokeInfo[]; startStep: number; stepCount: number;
  emBox?: EmBox | null; projectedStrokes?: Stroke[]; viewBox?: string; advance?: number; strokeScale?: number;
  kernEm?: number;
}
export interface LetterStep { drawMs: number; gapMs: number; }
export interface LetterTimeline {
  lines: LetterToken[][]; steps: LetterStep[]; totalSteps: number; totalHands: number; uniqueFlags: string;
}

export function getOrderedGlyphStrokes(entry: AtlasEntry | null | undefined): OrderedStrokeInfo[] {
  if (!entry || !Array.isArray(entry.s) || entry.s.length === 0) return [];
  const seq = Array.isArray(entry.o) && entry.o.length === entry.s.length ? entry.o : entry.s.map((_, i) => i);
  const out: OrderedStrokeInfo[] = [];
  seq.forEach((cIdx, stepIdx) => {
    const pts = entry.s?.[cIdx];
    if (pts && pts.length > 0) out.push({ canonicalIdx: cIdx, stepIdx, pts, len: strokeLength(pts) });
  });
  return out;
}

export function collectLookupChars(text: string): string[] {
  const out = new Set<string>();
  for (const ch of splitGraphemes(normText(text))) {
    if (!ch || ch === '\n' || /^\s+$/.test(ch)) continue;
    const alias = PUNCT_ALIAS[ch];
    if (alias) out.add(alias);
    else if (!/^[\x21-\x7e]$/.test(ch) && !EMOJI_RE.test(ch)) out.add(ch);
  }
  return Array.from(out);
}

/**
 * Returns lookup characters in `text` that still need `/api/glyph-meta?atlas=1` data:
 * - Never resolved in `metaByChar` yet (including chars whose prior debounce timer was cancelled)
 * - Or resolved with `atlas[meta.id].n > 0` while stroke geometry `s` was missing on an incomplete response
 * Excludes characters currently in `inFlight` so concurrent fetches never duplicate.
 */
export function findPendingLookupChars(
  text: string,
  metaByChar: Record<string, GlyphMeta | null | undefined>,
  inFlight: ReadonlySet<string>,
  atlas: Record<string, AtlasEntry> = {},
  retriedIncomplete?: ReadonlySet<string>
): string[] {
  return collectLookupChars(text).filter((ch) => {
    if (inFlight.has(ch)) return false;
    if (!(ch in metaByChar)) return true;
    const meta = metaByChar[ch];
    if (!meta) return false;
    if (retriedIncomplete?.has(ch)) return false;
    const entry = atlas[meta.id];
    return Boolean(entry && entry.n > 0 && !(entry.s && entry.s.length > 0));
  });
}

export function buildLetterTimeline(
  text: string,
  atlas: Record<string, AtlasEntry> = {},
  metaByChar: Record<string, GlyphMeta | null | undefined> = {},
  kerningMap?: Record<string, LetterKerningEntry>
): LetterTimeline {
  const lines: LetterToken[][] = [[]];
  const steps: LetterStep[] = [];
  const seenIds = new Set<string>();
  let totalHands = 0, drawnFlags = '', allFlags = '';
  let prevLineChar: string | null = null;

  splitGraphemes(normText(text)).forEach((ch, idx) => {
    if (ch === '\n') { lines.push([]); prevLineChar = null; return; }
    if (/^\s+$/.test(ch)) {
      lines[lines.length - 1].push({ idx, ch, kind: 'space', narrow: true, meta: null, entry: null, ordered: [], startStep: steps.length, stepCount: 0 });
      prevLineChar = null;
      return;
    }
    const directMeta = metaByChar[ch] ?? null;
    const aliased = !directMeta && PUNCT_ALIAS[ch] ? metaByChar[PUNCT_ALIAS[ch]] ?? null : null;
    const meta = directMeta || aliased || null;
    const entry = meta ? atlas[meta.id] ?? null : null;
    const extEntry = entry as (AtlasEntry & { rb?: EmBox | null; k1?: number }) | null;
    const emBox = meta ? resolveGlyphEmBox(meta.id, extEntry?.rb ?? null, extEntry?.k1 ?? 0) : null;
    const projectedStrokes = entry?.s && entry.s.length > 0 ? projectStrokesToEmBox(entry.s, emBox) : [];
    const ordered = getOrderedGlyphStrokes(entry);
    const layout = computeLetterBoxLayout(emBox);
    const strokeScale = emBoxOpticalStrokeScale(emBox);
    const narrow = isNarrowPunct(ch) || Boolean(aliased);
    const kernPair = prevLineChar && kerningMap ? kerningMap[`${prevLineChar}|${ch}`] : undefined;
    const rawKern = kernPair && Number.isFinite(kernPair.kernEm) ? clamp(kernPair.kernEm, -0.32, 0.14) : 0;
    const kernEm = Math.abs(rawKern) >= 0.005 ? Math.round(rawKern * 1000) / 1000 : undefined;
    if (meta && !seenIds.has(meta.id)) {
      seenIds.add(meta.id);
      allFlags += meta.flags || '';
      if (entry && entry.n > 0) { totalHands += entry.n; drawnFlags += meta.flags || ''; }
    }
    const startStep = steps.length;
    if (ordered.length > 0) {
      ordered.forEach((st, sIdx) => {
        steps.push({ drawMs: Math.round(clamp(140 + (st.len / 1000) * 340, 155, 460)), gapMs: sIdx === ordered.length - 1 ? 210 : 95 });
      });
      lines[lines.length - 1].push({
        idx, ch, kind: 'glyph', narrow, meta, entry, ordered, startStep, stepCount: ordered.length,
        emBox, projectedStrokes, viewBox: layout.viewBox, advance: layout.advance, strokeScale,
        ...(kernEm !== undefined ? { kernEm } : {}),
      });
      prevLineChar = ch;
    } else if (!meta || aliased) {
      const latin = getLatinGlyph(ch);
      if (latin) {
        latin.strokes.forEach((pts, sIdx) => {
          steps.push({ drawMs: Math.round(clamp(90 + (strokeLength(pts) / 1000) * 210, 100, 270)), gapMs: sIdx === latin.strokes.length - 1 ? 105 : 55 });
        });
        lines[lines.length - 1].push({ idx, ch, kind: 'latin', latin, narrow: latin.advance < 0.36, meta: aliased || null, entry: null, ordered: [], startStep, stepCount: latin.strokes.length });
        prevLineChar = ch;
      } else if (EMOJI_RE.test(ch)) {
        steps.push({ drawMs: 145, gapMs: 115 });
        lines[lines.length - 1].push({ idx, ch, kind: 'emoji', narrow: false, meta: null, entry: null, ordered: [], startStep, stepCount: 1 });
        prevLineChar = null;
      } else {
        steps.push({ drawMs: 150, gapMs: 110 });
        lines[lines.length - 1].push({ idx, ch, kind: 'fallback', narrow: narrow || /^[\x21-\x7e\u00c0-\u024f]$/.test(ch), meta: null, entry: null, ordered: [], startStep, stepCount: 1, ...(kernEm !== undefined ? { kernEm } : {}) });
        prevLineChar = ch;
      }
    } else {
      steps.push({ drawMs: 180, gapMs: 140 });
      lines[lines.length - 1].push({ idx, ch, kind: 'fallback', narrow, meta, entry, ordered: [], startStep, stepCount: 1, ...(kernEm !== undefined ? { kernEm } : {}) });
      prevLineChar = ch;
    }
  });
  return { lines, steps, totalSteps: steps.length, totalHands, uniqueFlags: sortFlagsByPopulation(drawnFlags || allFlags) };
}
