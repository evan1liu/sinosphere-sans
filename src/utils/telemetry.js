import { MAX_TELEMETRY_BATCH, classifyClientContainer, sanitizeErrorCode, sanitizeTelemetryEvent } from '../../shared/telemetry.js';

const IN_APP_CONTAINERS = new Set([
  'x_ios', 'x_android', 'kakaotalk', 'line', 'threads', 'instagram',
  'naver', 'wechat', 'facebook', 'ios_webview', 'android_webview',
]);
const IN_APP_UA_RE = /(?:twitter|kakaotalk|line\/|fban|fbav|instagram|threads|micromessenger|naver)/i;

export function isInAppWebView(ua) {
  const agent = ua !== undefined
    ? String(ua || '')
    : (typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string' ? navigator.userAgent : '');
  if (!agent) return false;
  const container = classifyClientContainer(agent);
  if (container === 'bot') return false;
  return IN_APP_CONTAINERS.has(container) || IN_APP_UA_RE.test(agent);
}

const TELEMETRY_URL = '/api/telemetry';
const FLUSH_DEBOUNCE_MS = 3000;
const MAX_ERRORS_PER_SESSION = 10;
const SAFE_ERROR_NAME_RE = /^[A-Z][A-Za-z0-9_]{0,31}$/;

let queue = [];
let flushTimer = null;
let listenersBound = false;
let errorEventsSent = 0;

const safeErrName = (err, fallback) => {
  const n = err && typeof err === 'object' && typeof err.name === 'string' ? err.name.trim() : '';
  return SAFE_ERROR_NAME_RE.test(n) ? n : fallback;
};

function sendBatch(batch, preferBeacon) {
  if (!batch.length) return false;
  const body = JSON.stringify({ events: batch });
  try {
    const canBeacon = typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function';
    const beacon = () => navigator.sendBeacon(TELEMETRY_URL, typeof Blob === 'function' ? new Blob([body], { type: 'application/json' }) : body);
    if (preferBeacon && canBeacon && beacon()) return true;
    if (typeof fetch === 'function') {
      fetch(TELEMETRY_URL, {
        method: 'POST', credentials: 'same-origin', keepalive: true,
        headers: { 'Content-Type': 'application/json' }, body,
      }).catch(() => {});
      return true;
    }
    if (canBeacon) return Boolean(beacon());
  } catch { /* best-effort only */ }
  return false;
}

export function flushTelemetry(preferBeacon = false) {
  if (flushTimer !== null) { clearTimeout(flushTimer); flushTimer = null; }
  if (!queue.length) return false;
  let sent = false;
  while (queue.length > 0) {
    if (sendBatch(queue.splice(0, MAX_TELEMETRY_BATCH), preferBeacon)) sent = true;
  }
  return sent;
}

const onVisibility = () => { if (typeof document !== 'undefined' && document.visibilityState === 'hidden') flushTelemetry(true); };
const onPageHide = () => flushTelemetry(true);
const onWindowError = (ev) => {
  if (errorEventsSent >= MAX_ERRORS_PER_SESSION) return;
  errorEventsSent += 1;
  const fb = ev?.error ? 'Error' : ev?.message ? 'ScriptError' : 'ResourceError';
  trackEvent('client_error', { dim: sanitizeErrorCode(`window:${safeErrName(ev?.error, fb)}`) });
};
const onUnhandledRejection = (ev) => {
  if (errorEventsSent >= MAX_ERRORS_PER_SESSION) return;
  errorEventsSent += 1;
  trackEvent('client_error', { dim: sanitizeErrorCode(`promise:${safeErrName(ev?.reason, 'Rejection')}`) });
};

export function initTelemetryListeners() {
  if (listenersBound || typeof window === 'undefined') return false;
  listenersBound = true;
  if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', onVisibility, { passive: true });
  window.addEventListener?.('pagehide', onPageHide, { passive: true });
  window.addEventListener?.('error', onWindowError, { passive: true });
  window.addEventListener?.('unhandledrejection', onUnhandledRejection, { passive: true });
  return true;
}

export function trackEvent(name, { dim, ptr, val, lang } = {}) {
  const clean = sanitizeTelemetryEvent({ name, dim, ptr, val, lang });
  if (!clean) return false;
  initTelemetryListeners();
  queue.push(clean);
  if (queue.length >= MAX_TELEMETRY_BATCH) {
    flushTelemetry(false);
  } else if (flushTimer === null) {
    flushTimer = setTimeout(() => { flushTimer = null; flushTelemetry(false); }, FLUSH_DEBOUNCE_MS);
    flushTimer?.unref?.();
  }
  return true;
}

export function resetTelemetryForTest() {
  if (flushTimer !== null) { clearTimeout(flushTimer); flushTimer = null; }
  queue = [];
  errorEventsSent = 0;
  if (listenersBound && typeof window !== 'undefined') {
    if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', onVisibility);
    window.removeEventListener?.('pagehide', onPageHide);
    window.removeEventListener?.('error', onWindowError);
    window.removeEventListener?.('unhandledrejection', onUnhandledRejection);
  }
  listenersBound = false;
}

initTelemetryListeners();
