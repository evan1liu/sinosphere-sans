import type { PageServerLoad } from './$types';
import { loadBrowseCollectionRoute } from '$lib/server/browsePageLoader';

export const load: PageServerLoad = async ({ params, url, locals }) => {
  return loadBrowseCollectionRoute({
    collection: params.collection,
    rawPage: params.page,
    url,
    locals,
  });
};
