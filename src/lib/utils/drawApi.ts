import type { SubmitDrawingParams, SubmitDrawingResult } from '$lib/types';
import { adoptAnonId, getAnonIdSync, loadStoredNickname, saveStoredNickname } from './identity';

export async function submitDrawingApi({
  glyphId,
  strokes,
  region,
  sessionId,
  displayName,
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
