const DEFAULT_STRIPE_DONATION_URL = '';

export function isValidDonationUrl(url) {
  try { return new URL(String(url || '').trim()).protocol === 'https:'; } catch { return false; }
}

export function getStripeDonationUrl() {
  const envUrl = typeof import.meta !== 'undefined' && import.meta.env?.VITE_STRIPE_DONATION_URL;
  const candidate = String(envUrl || DEFAULT_STRIPE_DONATION_URL).trim();
  return isValidDonationUrl(candidate) ? candidate : '';
}
