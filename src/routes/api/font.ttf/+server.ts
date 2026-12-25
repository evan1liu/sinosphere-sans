import type { RequestHandler } from './$types';
import { handleFontBinaryRequest } from '$lib/server/fontServe';

export const GET: RequestHandler = async ({ request, platform }) =>
  handleFontBinaryRequest(request, platform?.env || {}, platform?.context ?? null);

export const HEAD: RequestHandler = async ({ request, platform }) =>
  handleFontBinaryRequest(request, platform?.env || {}, platform?.context ?? null);

export const OPTIONS: RequestHandler = async ({ request, platform }) =>
  handleFontBinaryRequest(request, platform?.env || {}, platform?.context ?? null);
