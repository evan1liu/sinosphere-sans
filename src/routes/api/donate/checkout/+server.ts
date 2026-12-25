import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { CANONICAL_ORIGIN } from '$lib/constants';
import { checkDonateCheckoutRateLimit } from '$lib/server/api/routerCache';
import { recordApiTelemetry, recordDonateCheckoutTelemetry } from '$lib/server/api/telemetry';
import {
  STRIPE_DONATION_PRODUCT_NAME,
  getStripeDonationUrl,
  isValidStripeCheckoutUrl,
  toStripeLocale,
  validateDonationAmount,
} from '$lib/domain/donations';

const STRIPE_CHECKOUT_API_URL = 'https://api.stripe.com/v1/checkout/sessions';
const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

function resolveOrigin(url: URL, locals?: App.Locals): string {
  const candidate = String(
    locals?.isProductionHost ? CANONICAL_ORIGIN : locals?.canonicalOrigin || url.origin
  ).replace(/\/+$/, '');
  return /^https?:\/\/[^/\s]+$/i.test(candidate) ? candidate : CANONICAL_ORIGIN;
}

export const POST: RequestHandler = async ({ request, url, platform, locals }) => {
  const startedAt = Date.now();
  const env = platform?.env;
  const ctx = platform?.context ?? null;
  const record = (outcome: 'created' | 'fallback' | 'invalid' | 'rate_limited' | 'stripe_error', status: number, currency = 'unknown', amount = 0, lang: string = locals?.lang || '') => {
    const durationMs = Date.now() - startedAt;
    recordApiTelemetry(request, env, ctx, { route: '/api/donate/checkout', status, durationMs, cache: 'BYPASS' });
    recordDonateCheckoutTelemetry(request, env, ctx, { outcome, currency, status, durationMs, amount, lang });
  };

  if (!checkDonateCheckoutRateLimit(request)) {
    record('rate_limited', 429);
    return json({ ok: false, error: 'rate_limited' }, { status: 429, headers: NO_STORE_HEADERS });
  }

  let body: { amount?: unknown; currency?: unknown; lang?: unknown } | null = null;
  try {
    const parsed = (await request.json()) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      record('invalid', 400);
      return json({ ok: false, error: 'invalid_amount' }, { status: 400, headers: NO_STORE_HEADERS });
    }
    body = parsed as { amount?: unknown; currency?: unknown; lang?: unknown };
  } catch {
    record('invalid', 400);
    return json({ ok: false, error: 'invalid_amount' }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const reqLang = typeof body.lang === 'string' && body.lang.trim() ? body.lang.trim() : locals?.lang;
  const validation = validateDonationAmount(body.amount, body.currency);
  if (!validation.ok) {
    record('invalid', 400, validation.currency || 'unknown', 0, reqLang || '');
    return json(
      {
        ok: false,
        error: validation.error,
        ...(validation.spec ? { min: validation.spec.min, max: validation.spec.max } : {}),
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const stripeKey = String(
    platform?.env?.STRIPE_SECRET_KEY || platform?.env?.STRIPE_RESTRICTED_KEY || ''
  ).trim();
  const fallbackUrl = getStripeDonationUrl();
  if (!stripeKey) {
    if (!fallbackUrl) {
      record('stripe_error', 503, validation.currency, validation.amount, reqLang || '');
      return json({ ok: false, error: 'stripe_unconfigured' }, { status: 503, headers: NO_STORE_HEADERS });
    }
    record('fallback', 200, validation.currency, validation.amount, reqLang || '');
    return json({ ok: true, url: fallbackUrl, fallback: true }, { status: 200, headers: NO_STORE_HEADERS });
  }

  const origin = resolveOrigin(url, locals);
  const stripeLocale = toStripeLocale(reqLang, validation.currency);

  const params = new URLSearchParams();
  params.set('mode', 'payment');
  params.set('submit_type', 'donate');
  params.set('line_items[0][quantity]', '1');
  params.set('line_items[0][price_data][currency]', validation.currency);
  params.set('line_items[0][price_data][unit_amount]', String(validation.unitAmount));
  params.set('line_items[0][price_data][product_data][name]', STRIPE_DONATION_PRODUCT_NAME);
  params.set('success_url', `${origin}/donations?thanks=1`);
  params.set('cancel_url', `${origin}/donations`);
  params.set('locale', stripeLocale);

  try {
    const stripeRes = await fetch(STRIPE_CHECKOUT_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    });

    const payload = (await stripeRes.json().catch(() => null)) as {
      url?: unknown;
      error?: { code?: string; type?: string };
    } | null;

    const checkoutUrl = typeof payload?.url === 'string' ? payload.url.trim() : '';
    if (!stripeRes.ok || !isValidStripeCheckoutUrl(checkoutUrl)) {
      const safeCode = String(payload?.error?.code || payload?.error?.type || 'invalid_session_response').slice(0, 64);
      console.error(`[donate/checkout] stripe_error status=${stripeRes.status} code=${safeCode}`);
      record('stripe_error', 502, validation.currency, validation.amount, reqLang || '');
      return json(
        { ok: false, error: 'stripe_error', fallbackUrl },
        { status: 502, headers: NO_STORE_HEADERS }
      );
    }

    record('created', 200, validation.currency, validation.amount, reqLang || '');
    return json(
      { ok: true, url: checkoutUrl, fallback: false },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch {
    console.error('[donate/checkout] stripe_error code=network_failure');
    record('stripe_error', 502, validation.currency, validation.amount, reqLang || '');
    return json(
      { ok: false, error: 'stripe_error', fallbackUrl },
      { status: 502, headers: NO_STORE_HEADERS }
    );
  }
};
