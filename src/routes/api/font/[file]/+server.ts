import type { RequestHandler } from './$types';
import { handleFontFileRequest } from '$lib/server/fontServe';

export const GET: RequestHandler = async ({ request, params, platform }) =>
  handleFontFileRequest(request, platform?.env || {}, platform?.context ?? null, params.file);

export const HEAD: RequestHandler = async ({ request, params, platform }) =>
  handleFontFileRequest(request, platform?.env || {}, platform?.context ?? null, params.file);

export const OPTIONS: RequestHandler = async ({ request, params, platform }) =>
  handleFontFileRequest(request, platform?.env || {}, platform?.context ?? null, params.file);
