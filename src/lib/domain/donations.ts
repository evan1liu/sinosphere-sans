const DEFAULT_STRIPE_DONATION_URL = 'https://buy.stripe.com/4gM00c5vf9q02TU7vugbm01';

const BOT_UA_RE =
  /(?:bot\b|crawler|spider|slurp|facebookexternalhit|facebot|twitterbot|kakaotalk-scrap|yeti\/|bingpreview|applebot|oai-searchbot|gptbot|claudebot|bytespider|discordbot|slackbot|telegrambot|whatsapp\/)/i;
const IN_APP_BROWSER_RE =
  /(?:twitter|kakaotalk|line\/|instagram|fban|fbav|fb_iab|fbios|barcelona|\bthreads\b|micromessenger|\bnaver(?:\(|\/|\b)|daumapps|x-ios|xapp\/)/i;
const X_APP_SLASH_RE = /(?:^|[^A-Za-z0-9])X\//;

export function isValidDonationUrl(url: unknown): boolean {
  try {
    return new URL(String(url || '').trim()).protocol === 'https:';
  } catch {
    return false;
  }
}

export function getStripeDonationUrl(): string {
  const envUrl =
    typeof import.meta !== 'undefined' &&
    (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_STRIPE_DONATION_URL;
  const candidate = String(envUrl || DEFAULT_STRIPE_DONATION_URL).trim();
  return isValidDonationUrl(candidate) ? candidate : '';
}

export function isInAppBrowser(userAgent?: string): boolean {
  const ua =
    userAgent !== undefined
      ? String(userAgent || '')
      : typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string'
        ? navigator.userAgent
        : '';
  if (!ua || BOT_UA_RE.test(ua)) return false;
  return IN_APP_BROWSER_RE.test(ua) || X_APP_SLASH_RE.test(ua);
}
