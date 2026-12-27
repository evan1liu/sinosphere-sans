import { normalizeRegionId } from '$lib/constants';
import { simplify } from '$lib/domain/strokeGeometry';
import { edgeKey, getEdgeCache } from '$lib/server/api/routerCache';
import type { ExecutionCtx, R2Bucket } from '$lib/server/api/d1Types';
import type { RegionId, Stroke } from '$lib/types';

export const REPLAY_ID_RE = /^[a-z0-9]{6,16}$/;
const REPLAY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const REPLAY_ID_LEN = 8;
const R2_PREFIX = 'replays/v1/';
const MAX_ITEMS = 10;
const MAX_PHRASES = 4;
const MAX_STROKES_PER_GLYPH = 64;
const MAX_STROKES_PER_PHRASE = 128;
const MAX_POINTS_PER_STROKE = 40;
const MEM_CACHE_CAP = 128;

export interface StoredReplayItem {
  glyphId: string;
  char: string;
  flags?: string;
  strokes: Stroke[];
  isCrossRegion?: boolean;
}

export interface StoredReplayPhrase {
  id: string;
  phrase: string;
  flags?: string;
  region: RegionId;
  dir: 'h' | 'v';
  strokes: Stroke[];
}

export interface StoredReplayRecord {
  v: 1;
  id: string;
  originId: RegionId;
  nickname: string;
  items: StoredReplayItem[];
  phrases?: StoredReplayPhrase[];
  createdAt: string;
}

export interface CreateReplayInput {
  originId: RegionId;
  nickname: string;
  items: StoredReplayItem[];
  phrases?: StoredReplayPhrase[];
}

const memCache = new Map<string, StoredReplayRecord>();

function cacheSet(id: string, record: StoredReplayRecord): void {
  if (memCache.has(id)) memCache.delete(id);
  memCache.set(id, record);
  while (memCache.size > MEM_CACHE_CAP) {
    const oldest = memCache.keys().next().value;
    if (oldest === undefined) break;
    memCache.delete(oldest);
  }
}

export function resetReplayStoreForTest(): void {
  memCache.clear();
}

export function isValidReplayId(raw: string): boolean {
  return REPLAY_ID_RE.test(raw);
}

export function generateReplayId(): string {
  const bytes = new Uint8Array(REPLAY_ID_LEN);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += REPLAY_ALPHABET[bytes[i] % REPLAY_ALPHABET.length];
  }
  return out;
}

function clampCoord(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const clamped = Math.max(0, Math.min(1000, n));
  return Math.round(clamped * 10) / 10;
}

function downsample(pts: Stroke, maxPts: number): Stroke {
  if (pts.length <= maxPts) return pts;
  const out: Stroke = [];
  for (let i = 0; i < maxPts; i++) {
    out.push(pts[Math.round((i / (maxPts - 1)) * (pts.length - 1))]);
  }
  return out;
}

function sanitizeStrokes(raw: unknown, maxStrokes: number): Stroke[] {
  if (!Array.isArray(raw)) return [];
  const out: Stroke[] = [];
  for (const stroke of raw) {
    if (out.length >= maxStrokes) break;
    if (!Array.isArray(stroke) || stroke.length === 0) continue;
    const pts: Stroke = [];
    for (const pt of stroke) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const x = Number(pt[0]);
      const y = Number(pt[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      pts.push([clampCoord(x), clampCoord(y)]);
    }
    if (pts.length === 0) continue;
    const compact = pts.length > 2 ? downsample(simplify(pts, 4), MAX_POINTS_PER_STROKE) : pts;
    out.push(compact.map(([x, y]) => [clampCoord(x), clampCoord(y)]));
  }
  return out;
}

function charFromGlyphId(glyphId: string): string {
  const m = /^U\+([0-9A-F]{4,6})$/i.exec(glyphId);
  if (!m) return '';
  const cp = Number.parseInt(m[1], 16);
  if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return '';
  try {
    return String.fromCodePoint(cp);
  } catch {
    return '';
  }
}

export function sanitizeCreateReplayInput(raw: unknown): CreateReplayInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const body = raw as Record<string, unknown>;
  const originId = normalizeRegionId(String(body.originId || 'other'));
  const nickname = String(body.nickname || '').trim().slice(0, 32);

  const items: StoredReplayItem[] = [];
  if (Array.isArray(body.items)) {
    for (const entry of body.items) {
      if (items.length >= MAX_ITEMS) break;
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const rawGlyphId = String(rec.glyphId || '').trim();
      const rawChar = String(rec.char || (rec.meta as Record<string, unknown> | undefined)?.char || '').trim();
      const firstChar = rawChar ? Array.from(rawChar)[0] || '' : charFromGlyphId(rawGlyphId);
      const cp = firstChar ? firstChar.codePointAt(0) : undefined;
      const glyphId = /^U\+[0-9A-F]{4,6}$/i.test(rawGlyphId)
        ? rawGlyphId.toUpperCase()
        : cp
          ? `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`
          : '';
      if (!glyphId) continue;
      const strokes = sanitizeStrokes(rec.strokes, MAX_STROKES_PER_GLYPH);
      if (strokes.length === 0) continue;
      const flagsRaw = String(rec.flags || (rec.meta as Record<string, unknown> | undefined)?.flags || '').trim().slice(0, 24);
      items.push({
        glyphId,
        char: firstChar || charFromGlyphId(glyphId),
        ...(flagsRaw ? { flags: flagsRaw } : {}),
        strokes,
        ...(rec.isCrossRegion ? { isCrossRegion: true } : {}),
      });
    }
  }

  const phrases: StoredReplayPhrase[] = [];
  if (Array.isArray(body.phrases)) {
    for (let idx = 0; idx < body.phrases.length && phrases.length < MAX_PHRASES; idx++) {
      const entry = body.phrases[idx];
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const phrase = String(rec.phrase || '').trim().slice(0, 24);
      if (!phrase) continue;
      const strokes = sanitizeStrokes(rec.strokes, MAX_STROKES_PER_PHRASE);
      if (strokes.length === 0) continue;
      const id = String(rec.id || `p-${idx}`).trim().slice(0, 40) || `p-${idx}`;
      const flagsRaw = String(rec.flags || '').trim().slice(0, 24);
      phrases.push({
        id,
        phrase,
        ...(flagsRaw ? { flags: flagsRaw } : {}),
        region: normalizeRegionId(String(rec.region || originId)),
        dir: rec.dir === 'v' ? 'v' : 'h',
        strokes,
      });
    }
  }

  if (items.length === 0 && phrases.length === 0) return null;
  return {
    originId,
    nickname,
    items,
    ...(phrases.length > 0 ? { phrases } : {}),
  };
}

export async function saveReplayRecord(
  bucket: R2Bucket | null | undefined,
  input: CreateReplayInput
): Promise<StoredReplayRecord> {
  const id = generateReplayId();
  const record: StoredReplayRecord = {
    v: 1,
    id,
    originId: input.originId,
    nickname: input.nickname,
    items: input.items,
    ...(input.phrases?.length ? { phrases: input.phrases } : {}),
    createdAt: new Date().toISOString(),
  };

  if (bucket) {
    await bucket.put(`${R2_PREFIX}${id}.json`, JSON.stringify(record), {
      httpMetadata: {
        contentType: 'application/json; charset=utf-8',
        cacheControl: 'public, max-age=31536000, immutable',
      },
    });
  }
  cacheSet(id, record);
  return record;
}

export async function getReplayRecord(
  bucket: R2Bucket | null | undefined,
  rawId: string,
  ctx?: ExecutionCtx | null
): Promise<StoredReplayRecord | null> {
  const id = String(rawId || '').trim().toLowerCase();
  if (!isValidReplayId(id)) return null;

  const memHit = memCache.get(id);
  if (memHit) return memHit;

  const edge = getEdgeCache();
  const cKey = edge ? edgeKey(`/__internal/replays/v1/${id}.json`) : null;
  if (edge && cKey) {
    try {
      const hit = await edge.match(cKey);
      if (hit && hit.status === 200) {
        const parsed = (await hit.json()) as StoredReplayRecord;
        if (parsed && parsed.id === id && (parsed.items?.length || parsed.phrases?.length)) {
          cacheSet(id, parsed);
          return parsed;
        }
      }
    } catch { /* ignore edge read failure */ }
  }

  if (!bucket) return null;
  try {
    const obj = await bucket.get(`${R2_PREFIX}${id}.json`);
    if (!obj) return null;
    const text = await obj.text();
    const parsed = JSON.parse(text) as StoredReplayRecord;
    if (!parsed || parsed.id !== id || (!parsed.items?.length && !parsed.phrases?.length)) {
      return null;
    }
    cacheSet(id, parsed);
    if (edge && cKey) {
      const store = edge.put(
        cKey,
        new Response(text, {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        })
      );
      if (ctx?.waitUntil) ctx.waitUntil(store);
      else void store.catch(() => {});
    }
    return parsed;
  } catch {
    return null;
  }
}
