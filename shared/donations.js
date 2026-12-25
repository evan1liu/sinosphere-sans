const DEFAULT_STRIPE_DONATION_URL = 'https://buy.stripe.com/4gM00c5vf9q02TU7vugbm01';

export const MONTHLY_GOAL_USD = 50;
export const MONTHLY_RAISED_USD = 0;

export function isValidDonationUrl(url) {
  try { return new URL(String(url || '').trim()).protocol === 'https:'; } catch { return false; }
}

export function getStripeDonationUrl() {
  const envUrl = typeof import.meta !== 'undefined' && import.meta.env?.VITE_STRIPE_DONATION_URL;
  const candidate = String(envUrl || DEFAULT_STRIPE_DONATION_URL).trim();
  return isValidDonationUrl(candidate) ? candidate : '';
}
