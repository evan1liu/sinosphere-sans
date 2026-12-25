import { metaV1SliceSlug } from '$lib/domain/catalogRanges';

export interface UcdGlyphMeta {
  name?: string;
  script?: string;
  modernHanzi?: string;
  modernCp?: string;
  reading?: string;
  meaning?: string;
  sourceRef?: string;
  radical?: string;
  radicalStroke?: string;
}

export interface SmallSealAncestor {
  sealId: string;
  sealChar: string;
}

const HANZI_SCRIPT_TYPES = new Set(['hanzi_shared', 'hanzi_trad', 'hanzi_simp', 'kanji_jp']);

const chunkCache = new Map<string, Promise<Record<string, UcdGlyphMeta>>>();
let hanziToSealPromise: Promise<Record<string, string>> | null = null;

/** Strip raw `U+XXXX` codepoint strings from visible UCD metadata labels (`[R325]`). */
export function cleanVisibleUcdText(raw: string | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/\s*\(U\+[0-9A-Fa-f]{4,6}\)/g, '')
    .replace(/\bU\+[0-9A-Fa-f]{4,6}\b/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function loadChunk(slug: string): Promise<Record<string, UcdGlyphMeta>> {
  const existing = chunkCache.get(slug);
  if (existing) return existing;
  const req = fetch(`/api/meta/v1/${slug}.json`)
    .then((r) => (r.ok ? (r.json() as Promise<Record<string, UcdGlyphMeta>>) : {}))
    .catch(() => ({}));
  chunkCache.set(slug, req);
  return req;
}

export async function fetchUcdGlyphMeta(glyphId: string, char: string): Promise<UcdGlyphMeta | null> {
  if (typeof fetch !== 'function' || !char) return null;
  const cp = char.codePointAt(0);
  if (cp === undefined) return null;
  const slug = metaV1SliceSlug(cp);
  if (!slug) return null;
  const chunk = await loadChunk(slug);
  const hit = chunk?.[glyphId];
  return hit && typeof hit === 'object' ? hit : null;
}

function loadHanziToSealMap(): Promise<Record<string, string>> {
  if (!hanziToSealPromise) {
    hanziToSealPromise = fetch('/api/meta/v1/hanzi-to-seal.json')
      .then((r) => (r.ok ? (r.json() as Promise<Record<string, string>>) : {}))
      .catch(() => ({}));
  }
  return hanziToSealPromise;
}

export async function fetchSmallSealAncestor(
  glyphId: string,
  scriptType: string
): Promise<SmallSealAncestor | null> {
  if (typeof fetch !== 'function' || !HANZI_SCRIPT_TYPES.has(scriptType)) return null;
  const map = await loadHanziToSealMap();
  const sealId = map?.[glyphId];
  if (!sealId || !/^U\+[0-9A-F]{4,6}$/i.test(sealId)) return null;
  const cp = Number.parseInt(sealId.slice(2), 16);
  if (!Number.isFinite(cp) || cp < 0x3d000 || cp > 0x3fc3f) return null;
  return { sealId: sealId.toUpperCase(), sealChar: String.fromCodePoint(cp) };
}
