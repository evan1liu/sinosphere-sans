import { fitBox, simplify } from '$lib/domain/strokeGeometry';
import { ORIGIN_BY_ID } from '$lib/constants';
import type { GlyphMeta, RegionId, ReplayItem, ReplayPayload, Stroke } from '$lib/types';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_INV: Record<string, number> = Object.fromEntries([...B64].map((c, i) => [c, i]));
const clamp63 = (v: number): number => Math.max(0, Math.min(63, Math.round((v / 1000) * 63)));
const unclamp63 = (q: number): number => Math.round((q / 63) * 1000);

function encodeUtf8Url(str: string): string {
  const clean = String(str || '').trim().slice(0, 32);
  if (!clean) return '';
  const bytes = new TextEncoder().encode(clean);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeUtf8Url(b64u: string): string {
  if (!b64u) return '';
  try {
    const pad = b64u.length % 4 === 0 ? '' : '='.repeat(4 - (b64u.length % 4));
    const bin = atob(b64u.replace(/-/g, '+').replace(/_/g, '/') + pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes).trim().slice(0, 32);
  } catch {
    return '';
  }
}

function downsamplePoints(pts: Stroke, maxPts: number): Stroke {
  if (pts.length <= maxPts) return pts;
  const out: Stroke = [];
  for (let i = 0; i < maxPts; i++) out.push(pts[Math.round((i / (maxPts - 1)) * (pts.length - 1))]);
  return out;
}

export function encodeReplayPayload({
  originId = 'other',
  nickname = '',
  items = [],
}: {
  originId?: RegionId;
  nickname?: string;
  items?: ReplayItem[];
}): string {
  const safeOrigin: RegionId = ORIGIN_BY_ID[originId] ? originId : 'other';
  const namePart = encodeUtf8Url(nickname);
  const encodedItems = items.slice(0, 10).map((item) => {
    const fitted = fitBox(item.strokes || []);
    const strokeParts = fitted.slice(0, 24).map((st) => {
      const simp = simplify(st, 22);
      const pts = simp.length > 8 ? downsamplePoints(simp, 8) : simp;
      let s = '';
      for (const [x, y] of pts) s += B64[clamp63(x)] + B64[clamp63(y)];
      return s;
    });
    const cpHex = (item.glyphId || '').replace(/^U\+/i, '');
    return `${cpHex}.${strokeParts.join(',')}`;
  });
  return `v2~${safeOrigin}~${namePart}~${encodedItems.join(';')}`;
}

export function decodeReplayPayloadBasic(
  raw: string,
  metaById: Record<string, GlyphMeta> = {}
): ReplayPayload | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const clean = raw.replace(/^#?replay=/, '').trim();
    const parts = clean.split('~');
    const ver = parts[0];
    if ((ver !== 'v1' && ver !== 'v2') || (ver === 'v1' && parts.length < 3) || (ver === 'v2' && parts.length < 4)) {
      return null;
    }
    const originId: RegionId = ORIGIN_BY_ID[parts[1]] ? (parts[1] as RegionId) : 'other';
    const nickname = ver === 'v2' ? decodeUtf8Url(parts[2]) : '';
    const rawItems = (ver === 'v2' ? parts[3] : parts[2]).split(';').filter(Boolean);
    const items: ReplayItem[] = [];
    for (const chunk of rawItems.slice(0, 10)) {
      const dotIdx = chunk.indexOf('.');
      if (dotIdx <= 0) continue;
      const hex = chunk.slice(0, dotIdx).toUpperCase();
      if (!/^[0-9A-F]{4,6}$/.test(hex)) continue;
      const glyphId = `U+${hex}`;
      const cp = Number.parseInt(hex, 16);
      const meta: GlyphMeta = metaById[glyphId] || {
        id: glyphId,
        char: String.fromCodePoint(cp),
        flags: '',
        groups: [],
        scriptType: 'hanzi_shared',
      };
      const strokes: Stroke[] = [];
      for (const ss of chunk.slice(dotIdx + 1).split(',').filter(Boolean)) {
        if (ss.length < 2 || ss.length % 2 !== 0) continue;
        const pts: Stroke = [];
        for (let i = 0; i < ss.length; i += 2) {
          const qx = B64_INV[ss[i]], qy = B64_INV[ss[i + 1]];
          if (qx !== undefined && qy !== undefined) pts.push([unclamp63(qx), unclamp63(qy)]);
        }
        if (pts.length > 0) strokes.push(pts);
      }
      if (strokes.length > 0) items.push({ glyphId, meta, strokes });
    }
    if (items.length === 0) return null;
    return { originId, origin: ORIGIN_BY_ID[originId], nickname, items };
  } catch {
    return null;
  }
}

export function buildReplayUrl(payloadObj: { originId?: RegionId; nickname?: string; items?: ReplayItem[] }): string {
  const encoded = encodeReplayPayload(payloadObj);
  return typeof window === 'undefined' ? `/#replay=${encoded}` : `${window.location.origin}/#replay=${encoded}`;
}
