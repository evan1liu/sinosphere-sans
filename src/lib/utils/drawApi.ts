import type { ClientDrawingMetaPayload } from '$lib/domain/drawingMetaCodec';
import type { AtlasEntry, RegionId, SiteStats, Stroke, SubmitDrawingParams, SubmitDrawingResult } from '$lib/types';
import { adoptAnonId, getAnonIdSync, loadStoredNickname, saveStoredNickname } from './identity';

export interface BatchDrawingSubmitItem {
  glyphId: string;
  strokes: Stroke[];
  meta?: ClientDrawingMetaPayload;
  completedOffsetMs?: number;
}

export interface BatchDrawingItemResult {
  glyphId: string;
  ok: boolean;
  deduplicated?: boolean;
  atlasEntry?: AtlasEntry;
  drawingId?: string;
  error?: string;
  retryable?: boolean;
}

export interface SubmitDrawingsBatchResult {
  ok: boolean;
  status?: number;
  retryable?: boolean;
  unsupported?: boolean;
  savedCount?: number;
  results?: BatchDrawingItemResult[];
  stats?: SiteStats;
  anonId?: string;
  error?: string;
}

export async function submitDrawingsBatchApi({
  items,
  region,
  sessionId,
  displayName,
}: {
  items: BatchDrawingSubmitItem[];
  region: RegionId;
  sessionId?: string;
  displayName?: string;
}): Promise<SubmitDrawingsBatchResult> {
  try {
    const cleanName = (displayName ?? loadStoredNickname()).trim();
    const response = await fetch('/api/drawings/batch', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items,
        region,
        sessionId: sessionId || undefined,
        anonId: getAnonIdSync(),
        displayName: cleanName || undefined,
      }),
    });
    if (response.status === 404 || response.status === 405) {
      return { ok: false, status: response.status, unsupported: true, retryable: false };
    }
    const data = (await response.json().catch(() => null)) as SubmitDrawingsBatchResult | null;
    if (!response.ok || !data?.ok) {
      return {
        ok: false,
        status: response.status,
        retryable: response.status >= 500 || response.status === 429,
        error: data?.error || 'Drawings could not be saved.',
      };
    }
    if (data.anonId) adoptAnonId(data.anonId);
    return { ...data, status: response.status };
  } catch {
    return { ok: false, status: 0, retryable: true, error: 'Network error.' };
  }
}

export async function submitDrawingApi({
  glyphId,
  strokes,
  region,
  sessionId,
  displayName,
  meta,
}: SubmitDrawingParams & { displayName?: string }): Promise<SubmitDrawingResult> {
  try {
    const cleanName = (displayName ?? loadStoredNickname()).trim();
    const response = await fetch('/api/drawings', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        glyphId,
        strokes,
        region,
        sessionId: sessionId || undefined,
        anonId: getAnonIdSync(),
        displayName: cleanName || undefined,
        ...(meta ? { meta } : {}),
      }),
    });
    const data = (await response.json().catch(() => null)) as SubmitDrawingResult | null;
    if (!response.ok || !data?.ok) {
      return {
        ok: false,
        status: response.status,
        retryable: response.status >= 500 || response.status === 429,
        error: data?.error || 'Drawing could not be saved.',
      };
    }
    if (data.anonId) adoptAnonId(data.anonId);
    return data;
  } catch {
    return { ok: false, status: 0, retryable: true, error: 'Network error.' };
  }
}

export async function saveContributorNameApi(newName: string): Promise<string> {
  const clean = saveStoredNickname(newName);
  if (!clean) return '';
  try {
    await fetch('/api/contributor-name', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ anonId: getAnonIdSync(), displayName: clean }),
    });
  } catch {
    // non-blocking
  }
  return clean;
}
