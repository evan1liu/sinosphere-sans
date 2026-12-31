import type { LangCode } from '$lib/types';

const DEFAULT_STRIPE_DONATION_URL = 'https://buy.stripe.com/4gM00c5vf9q02TU7vugbm01';

export const STRIPE_DONATION_PRODUCT_NAME = 'Sinosphere Sans · 漢字圈共書';

export type DonationCurrency = 'krw' | 'jpy' | 'twd' | 'hkd' | 'cny' | 'usd';

export interface DonationCurrencySpec {
  readonly code: DonationCurrency;
  readonly label: string;
  readonly symbol: string;
  readonly zeroDecimal: boolean;
  readonly min: number;
  readonly max: number;
  readonly defaultAmount: number;
}

export const DONATION_CURRENCIES: readonly DonationCurrencySpec[] = [
  { code: 'krw', label: 'KRW', symbol: '₩', zeroDecimal: true, min: 1000, max: 1_000_000, defaultAmount: 3000 },
  { code: 'jpy', label: 'JPY', symbol: '¥', zeroDecimal: true, min: 100, max: 100_000, defaultAmount: 300 },
  { code: 'twd', label: 'TWD', symbol: 'NT$', zeroDecimal: false, min: 30, max: 15_000, defaultAmount: 90 },
  { code: 'hkd', label: 'HKD', symbol: 'HK$', zeroDecimal: false, min: 10, max: 4_000, defaultAmount: 25 },
  { code: 'cny', label: 'CNY', symbol: '¥', zeroDecimal: false, min: 10, max: 3_500, defaultAmount: 20 },
  { code: 'usd', label: 'USD', symbol: '$', zeroDecimal: false, min: 1, max: 500, defaultAmount: 3 },
] as const;

export const DONATION_CURRENCY_MAP: Readonly<Record<DonationCurrency, DonationCurrencySpec>> = {
  krw: DONATION_CURRENCIES[0],
  jpy: DONATION_CURRENCIES[1],
  twd: DONATION_CURRENCIES[2],
  hkd: DONATION_CURRENCIES[3],
  cny: DONATION_CURRENCIES[4],
  usd: DONATION_CURRENCIES[5],
};

const COUNTRY_TO_CURRENCY: Readonly<Record<string, DonationCurrency>> = {
  KR: 'krw',
  JP: 'jpy',
  TW: 'twd',
  HK: 'hkd',
  CN: 'cny',
  US: 'usd',
};

const ORIGIN_TO_CURRENCY: Readonly<Record<string, DonationCurrency>> = {
  kr: 'krw',
  jp: 'jpy',
  tw: 'twd',
  hk: 'hkd',
  cn: 'cny',
};

export type DonationValidationError = 'invalid_currency' | 'invalid_amount' | 'amount_too_low' | 'amount_too_high';

export type DonationValidationResult =
  | { ok: true; currency: DonationCurrency; amount: number; unitAmount: number; spec: DonationCurrencySpec }
  | { ok: false; error: DonationValidationError; currency?: DonationCurrency; spec?: DonationCurrencySpec };

export interface DonationUiCopy {
  ctaLabel: string;
  checkoutNote: string;
  amountLabel: string;
  currencyLabel: string;
  amountPlaceholder: string;
  processing: string;
  errInvalidAmount: string;
  errTooLow: string;
  errTooHigh: string;
  errGeneric: string;
  fallbackLinkLabel: string;
  thanksTitle: string;
  thanksBody: string;
}

export const DONATION_UI_COPY: Readonly<Record<LangCode, DonationUiCopy>> = {
  en: {
    ctaLabel: 'Support',
    checkoutNote: 'Secure Stripe checkout with card, Apple Pay, and local wallets, no account needed.',
    amountLabel: 'Amount',
    currencyLabel: 'Currency',
    amountPlaceholder: 'Any amount',
    processing: 'Opening checkout…',
    errInvalidAmount: 'Enter a valid amount.',
    errTooLow: 'Minimum is {min}.',
    errTooHigh: 'Maximum is {max}.',
    errGeneric: 'Unable to open checkout right now. Please try again.',
    fallbackLinkLabel: 'Open standard Stripe page',
    thanksTitle: 'Thank you for your support.',
    thanksBody: 'Your contribution helps keep Sinosphere Sans free and open for everyone.',
  },
  'zh-TW': {
    ctaLabel: '贊助支持',
    checkoutNote: '透過 Stripe 安全結帳，支援信用卡、Apple Pay 與在地行動支付，無須註冊帳號。',
    amountLabel: '金額',
    currencyLabel: '幣別',
    amountPlaceholder: '任意金額',
    processing: '正在前往結帳…',
    errInvalidAmount: '請輸入有效金額。',
    errTooLow: '最低金額為 {min}。',
    errTooHigh: '最高金額為 {max}。',
    errGeneric: '目前無法開啟結帳頁面，請稍後再試。',
    fallbackLinkLabel: '前往標準 Stripe 付款頁',
    thanksTitle: '謝謝你的贊助。',
    thanksBody: '你的支持讓漢字圈共書能持續免費且開放給所有人。',
  },
  'zh-HK': {
    ctaLabel: '贊助支持',
    checkoutNote: '透過 Stripe 安全結帳，支援信用卡、Apple Pay 及本地流動支付，毋須註冊帳號。',
    amountLabel: '金額',
    currencyLabel: '貨幣',
    amountPlaceholder: '任意金額',
    processing: '正在前往結帳…',
    errInvalidAmount: '請輸入有效金額。',
    errTooLow: '最低金額為 {min}。',
    errTooHigh: '最高金額為 {max}。',
    errGeneric: '暫時未能開啟結帳頁面，請稍後再試。',
    fallbackLinkLabel: '前往標準 Stripe 付款頁',
    thanksTitle: '多謝你嘅支持。',
    thanksBody: '你嘅支持讓漢字圈共書可以繼續免費並開放畀所有人。',
  },
  'zh-CN': {
    ctaLabel: '支持项目',
    checkoutNote: '通过 Stripe 安全结账，支持银行卡、Apple Pay 与本地支付方式，无需注册账号。',
    amountLabel: '金额',
    currencyLabel: '币种',
    amountPlaceholder: '任意金额',
    processing: '正在前往结账…',
    errInvalidAmount: '请输入有效金额。',
    errTooLow: '最低金额为 {min}。',
    errTooHigh: '最高金额为 {max}。',
    errGeneric: '目前无法打开结账页面，请稍后再试。',
    fallbackLinkLabel: '打开标准 Stripe 付款页',
    thanksTitle: '感谢你的支持。',
    thanksBody: '你的支持让汉字圈共书能持续免费并开放给所有人。',
  },
  ja: {
    ctaLabel: '応援する',
    checkoutNote: 'Stripe の安全な決済画面で、カード、Apple Pay、各種決済に対応しています（アカウント不要）。',
    amountLabel: '金額',
    currencyLabel: '通貨',
    amountPlaceholder: '任意の金額',
    processing: '決済画面を開いています…',
    errInvalidAmount: '有効な金額を入力してください。',
    errTooLow: '最低金額は {min} です。',
    errTooHigh: '上限金額は {max} です。',
    errGeneric: '現在決済画面を開けません。しばらくしてからもう一度お試しください。',
    fallbackLinkLabel: '通常の Stripe ページを開く',
    thanksTitle: 'ご支援ありがとうございます。',
    thanksBody: 'いただいた応援は、漢字圏共書を無料で公開し続けるために役立てられます。',
  },
  ko: {
    ctaLabel: '후원하기',
    checkoutNote: '카드, Apple Pay 및 국내 간편결제를 지원하는 안전한 Stripe 결제로 이어집니다 (계정 불필요).',
    amountLabel: '금액',
    currencyLabel: '통화',
    amountPlaceholder: '원하는 금액',
    processing: '결제 화면을 여는 중…',
    errInvalidAmount: '올바른 금액을 입력해 주세요.',
    errTooLow: '최소 금액은 {min}입니다.',
    errTooHigh: '최대 금액은 {max}입니다.',
    errGeneric: '지금은 결제 화면을 열 수 없습니다. 잠시 후 다시 시도해 주세요.',
    fallbackLinkLabel: '기본 Stripe 페이지 열기',
    thanksTitle: '후원해 주셔서 감사합니다.',
    thanksBody: '보내 주신 응원은 모두에게 무료로 열려 있는 프로젝트를 이어가는 데 쓰입니다.',
  },
};

const BOT_UA_RE =
  /(?:bot\b|crawler|spider|slurp|facebookexternalhit|facebot|twitterbot|kakaotalk-scrap|yeti\/|bingpreview|applebot|oai-searchbot|gptbot|claudebot|bytespider|discordbot|slackbot|telegrambot|whatsapp\/)/i;
const IN_APP_BROWSER_RE =
  /(?:twitter|kakaotalk|line\/|instagram|fban|fbav|fb_iab|fbios|barcelona|\bthreads\b|micromessenger|\bnaver(?:\(|\/|\b)|daumapps|x-ios|xapp\/)/i;
const X_APP_SLASH_RE = /(?:^|[^A-Za-z0-9])X\//;
const NUMERIC_STRING_RE = /^-?\d+(?:\.\d+)?$/;

export function normalizeDonationCurrency(value: unknown): DonationCurrency | null {
  if (typeof value !== 'string') return null;
  const code = value.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(DONATION_CURRENCY_MAP, code) ? (code as DonationCurrency) : null;
}

export function defaultCurrencyForLang(lang: string | null | undefined): DonationCurrency {
  if (lang === 'ko') return 'krw';
  if (lang === 'ja') return 'jpy';
  if (lang === 'zh-TW') return 'twd';
  if (lang === 'zh-HK') return 'hkd';
  if (lang === 'zh-CN') return 'cny';
  return 'usd';
}

export function detectDonationCurrency(
  country?: string | null,
  lang?: string | null,
  origin?: string | null
): DonationCurrency {
  const cc = String(country || '').trim().toUpperCase();
  if (cc && Object.prototype.hasOwnProperty.call(COUNTRY_TO_CURRENCY, cc)) return COUNTRY_TO_CURRENCY[cc];
  if (cc && cc !== 'XX' && cc !== 'T1') return 'usd';
  const orig = String(origin || '').trim().toLowerCase();
  if (orig && Object.prototype.hasOwnProperty.call(ORIGIN_TO_CURRENCY, orig)) return ORIGIN_TO_CURRENCY[orig];
  return defaultCurrencyForLang(lang);
}

export function currencyForLangSwitch(lang: string | null | undefined, country?: string | null): DonationCurrency {
  if (lang === 'en') return detectDonationCurrency(country, 'en');
  return defaultCurrencyForLang(lang);
}

export function toStripeLocale(
  lang?: string | null,
  currency?: DonationCurrency
): 'ko' | 'ja' | 'zh-TW' | 'zh-HK' | 'zh' | 'en' | 'auto' {
  const l = String(lang || '').trim().toLowerCase();
  if (l === 'ko' || l.startsWith('ko-')) return 'ko';
  if (l === 'ja' || l.startsWith('ja-')) return 'ja';
  if (l === 'zh-hk' || l === 'zh-hant-hk' || l.startsWith('zh-hk-')) return 'zh-HK';
  if (l === 'zh-tw' || l === 'zh-hant') return currency === 'hkd' ? 'zh-HK' : 'zh-TW';
  if (l === 'zh-cn' || l === 'zh-hans' || l === 'zh') return 'zh';
  if (l === 'en' || l.startsWith('en-')) return 'en';
  return 'auto';
}

export function getDonationUiCopy(lang: string | null | undefined): DonationUiCopy {
  if (lang && Object.prototype.hasOwnProperty.call(DONATION_UI_COPY, lang)) {
    return DONATION_UI_COPY[lang as LangCode];
  }
  return DONATION_UI_COPY.en;
}

export function toStripeMinorUnits(amount: number, currency: DonationCurrency): number {
  const spec = DONATION_CURRENCY_MAP[currency];
  if (!spec || !Number.isFinite(amount)) return Number.NaN;
  return spec.zeroDecimal ? Math.round(amount) : Math.round(amount * 100);
}

export function formatDonationAmount(amount: number, currency: DonationCurrency): string {
  const spec = DONATION_CURRENCY_MAP[currency];
  const rounded = spec.zeroDecimal ? Math.round(amount) : Math.round(amount * 100) / 100;
  const hasFraction = !spec.zeroDecimal && Math.abs(rounded - Math.trunc(rounded)) > 1e-6;
  const formatted = rounded.toLocaleString('en-US', {
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: spec.zeroDecimal ? 0 : 2,
  });
  return `${spec.symbol}${formatted}`;
}

export function validateDonationAmount(rawAmount: unknown, rawCurrency: unknown): DonationValidationResult {
  const currency = normalizeDonationCurrency(rawCurrency);
  if (!currency) return { ok: false, error: 'invalid_currency' };
  const spec = DONATION_CURRENCY_MAP[currency];

  let parsed: number;
  if (typeof rawAmount === 'number') {
    parsed = rawAmount;
  } else if (typeof rawAmount === 'string') {
    const ascii = rawAmount
      .replace(/[\uFF10-\uFF19]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
      .replace(/[\uFF0E\u3002]/g, '.')
      .replace(/[\uFF0C\u3001]/g, ',')
      .replace(/^(?:NT\$|HK\$|US\$|[₩¥$￥])+/i, '')
      .replace(/(?:원|円|元|圓|KRW|JPY|TWD|HKD|CNY|USD)+$/i, '');
    const cleaned = ascii.replace(/[\s,]+/g, '');
    if (!cleaned || !NUMERIC_STRING_RE.test(cleaned)) {
      return { ok: false, error: 'invalid_amount', currency, spec };
    }
    parsed = Number(cleaned);
  } else {
    return { ok: false, error: 'invalid_amount', currency, spec };
  }

  if (!Number.isFinite(parsed)) return { ok: false, error: 'invalid_amount', currency, spec };
  if (parsed < spec.min) return { ok: false, error: 'amount_too_low', currency, spec };
  if (parsed > spec.max) return { ok: false, error: 'amount_too_high', currency, spec };

  const unitAmount = toStripeMinorUnits(parsed, currency);
  if (!Number.isInteger(unitAmount) || unitAmount < toStripeMinorUnits(spec.min, currency)) {
    return { ok: false, error: 'amount_too_low', currency, spec };
  }
  if (unitAmount > toStripeMinorUnits(spec.max, currency)) {
    return { ok: false, error: 'amount_too_high', currency, spec };
  }
  return { ok: true, currency, amount: parsed, unitAmount, spec };
}

export function isValidDonationUrl(url: unknown): boolean {
  try {
    return new URL(String(url || '').trim()).protocol === 'https:';
  } catch {
    return false;
  }
}

export function isValidStripeCheckoutUrl(url: unknown): boolean {
  const candidate = String(url || '').trim();
  if (!candidate.startsWith('https://checkout.stripe.com/')) return false;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'https:' && parsed.hostname === 'checkout.stripe.com';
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
  if (IN_APP_BROWSER_RE.test(ua) || X_APP_SLASH_RE.test(ua)) return true;
  if (/;\s*wv\)/i.test(ua)) return true;
  if (/(?:iPhone|iPad|iPod)/i.test(ua) && /AppleWebKit/i.test(ua) && !/Safari\//i.test(ua)) return true;
  return false;
}
