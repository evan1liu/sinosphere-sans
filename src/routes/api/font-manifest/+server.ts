import type { RequestHandler } from './$types';
import { handleFontManifestRequest } from '$lib/server/fontServe';

export const GET: RequestHandler = async ({ request, platform }) =>
  handleFontManifestRequest(request, platform?.env || {});

export const HEAD: RequestHandler = async ({ request, platform }) =>
  handleFontManifestRequest(request, platform?.env || {});

export const OPTIONS: RequestHandler = async ({ request, platform }) =>
  handleFontManifestRequest(request, platform?.env || {});
