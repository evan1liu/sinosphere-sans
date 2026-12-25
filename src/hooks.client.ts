import type { HandleClientError } from '@sveltejs/kit';
import { isStaleChunkError, recoverFromStaleChunk } from '$lib/utils/chunkRecovery';

export const handleError: HandleClientError = ({ error, event }) => {
  if (isStaleChunkError(error)) {
    const targetHref = event?.url?.href || (typeof window !== 'undefined' ? window.location.href : undefined);
    recoverFromStaleChunk(targetHref);
  }
  return { message: 'Internal Error' };
};
