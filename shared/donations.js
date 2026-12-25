const DEFAULT_STRIPE_DONATION_URL = 'https://donate.stripe.com/9B628kf5P6dO7aa4jigbm00';

export function isValidDonationUrl(url) {
  try { return new URL(String(url || '').trim()).protocol === 'https:'; } catch { return false; }
}

export function getStripeDonationUrl() {
  const envUrl = typeof import.meta !== 'undefined' && import.meta.env?.VITE_STRIPE_DONATION_URL;
  const candidate = String(envUrl || DEFAULT_STRIPE_DONATION_URL).trim();
  return isValidDonationUrl(candidate) ? candidate : '';
}
