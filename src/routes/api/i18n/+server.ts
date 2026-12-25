import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDictionary } from '$lib/server/i18n';
import { VALID_LANGS } from '$lib/constants';
import type { LangCode } from '$lib/types';

export const GET: RequestHandler = async ({ url, cookies }) => {
  const raw = String(url.searchParams.get('lang') || '').trim();
  const lang: LangCode = VALID_LANGS.has(raw) ? (raw as LangCode) : 'en';
  cookies.set('ss_lang', lang, {
    path: '/',
    maxAge: 34560000,
    sameSite: 'lax',
    httpOnly: false,
    secure: url.protocol === 'https:',
  });
  return json(
    { ok: true, lang, dict: getDictionary(lang) },
    { headers: { 'Cache-Control': 'private, max-age=3600' } }
  );
};
