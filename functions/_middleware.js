export async function onRequest(context) {
  const url = new URL(context.request.url);
  if (url.hostname === 'sinosphere-sans.pages.dev' && !url.pathname.startsWith('/api/')) {
    return Response.redirect(`https://sinosphere-sans.com${url.pathname}${url.search}`, 302);
  }
  return context.next();
}
