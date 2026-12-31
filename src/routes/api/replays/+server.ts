import type { RequestHandler } from './$types';
import { checkAnonRateLimit, jsonRes } from '$lib/server/api/routerCache';
import { sanitizeCreateReplayInput, saveReplayRecord } from '$lib/server/replays';

export const POST: RequestHandler = async ({ request, locals }) => {
  if (!checkAnonRateLimit(request)) {
    return jsonRes({ ok: false, error: 'Too many requests.' }, 429);
  }
  const body = await request.json().catch(() => null);
  const sanitized = sanitizeCreateReplayInput(body);
  if (!sanitized) {
    return jsonRes({ ok: false, error: 'Invalid replay payload.' }, 400);
  }
  try {
    const record = await saveReplayRecord(locals.bucket ?? null, sanitized);
    return jsonRes(
      { ok: true, id: record.id, url: `/r/${record.id}` },
      201,
      { 'Cache-Control': 'no-store' }
    );
  } catch (err) {
    console.error('Failed to persist replay:', (err as Error)?.message || err);
    return jsonRes({ ok: false, error: 'Failed to save replay.' }, 500);
  }
};
