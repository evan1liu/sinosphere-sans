import { MAX_TELEMETRY_BATCH, sanitizeErrorCode, sanitizeTelemetryEvent, type SanitizedTelemetryEvent } from '$lib/domain/telemetry';
export { isInAppBrowser as isInAppWebView } from '$lib/domain/donations';

const TELEMETRY_URL = '/api/telemetry';
const FLUSH_DEBOUNCE_MS = 3000;
const MAX_ERRORS_PER_SESSION = 10;
const SAFE_ERROR_NAME_RE = /^[A-Z][A-Za-z0-9_]{0,31}$/;

let queue: SanitizedTelemetryEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let listenersBound = false;
let errorEventsSent = 0;

const safeErrName = (err: unknown, fallback: string): string => {
  const n = err && typeof err === 'object' && typeof (err as { name?: unknown }).name === 'string'
    ? (err as { name: string }).name.trim()
    : '';
  return SAFE_ERROR_NAME_RE.test(n) ? n : fallback;
};

function sendBatch(batch: SanitizedTelemetryEvent[], preferBeacon: boolean): boolean {
  if (!batch.length) return false;
  const body = JSON.stringify({ events: batch });
  try {
    const canBeacon = typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function';
    const beacon = (): boolean =>
      navigator.sendBeacon(
        TELEMETRY_URL,
        typeof Blob === 'function' ? new Blob([body], { type: 'application/json' }) : body
      );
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

export function flushTelemetry(preferBeacon = false): boolean {
  if (flushTimer !== null) { clearTimeout(flushTimer); flushTimer = null; }
  if (!queue.length) return false;
  let sent = false;
  while (queue.length > 0) {
    if (sendBatch(queue.splice(0, MAX_TELEMETRY_BATCH), preferBeacon)) sent = true;
  }
  return sent;
}

const onVisibility = (): void => {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') flushTelemetry(true);
};
const onPageHide = (): void => { flushTelemetry(true); };
const onWindowError = (ev: ErrorEvent): void => {
  if (errorEventsSent >= MAX_ERRORS_PER_SESSION) return;
  errorEventsSent += 1;
  const fb = ev?.error ? 'Error' : ev?.message ? 'ScriptError' : 'ResourceError';
  trackEvent('client_error', { dim: sanitizeErrorCode(`window:${safeErrName(ev?.error, fb)}`) });
};
const onUnhandledRejection = (ev: PromiseRejectionEvent): void => {
  if (errorEventsSent >= MAX_ERRORS_PER_SESSION) return;
  errorEventsSent += 1;
  trackEvent('client_error', { dim: sanitizeErrorCode(`promise:${safeErrName(ev?.reason, 'Rejection')}`) });
};

export function initTelemetryListeners(): boolean {
  if (listenersBound || typeof window === 'undefined') return false;
  listenersBound = true;
  if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', onVisibility, { passive: true });
  window.addEventListener?.('pagehide', onPageHide, { passive: true });
  window.addEventListener?.('error', onWindowError, { passive: true });
  window.addEventListener?.('unhandledrejection', onUnhandledRejection, { passive: true });
  return true;
}

export function trackEvent(
  name: string,
  { dim, ptr, val, lang }: { dim?: string; ptr?: string; val?: number; lang?: string } = {}
): boolean {
  const clean = sanitizeTelemetryEvent({ name, dim, ptr, val, lang });
  if (!clean) return false;
  initTelemetryListeners();
  queue.push(clean);
  if (queue.length >= MAX_TELEMETRY_BATCH) {
    flushTelemetry(false);
  } else if (flushTimer === null) {
    flushTimer = setTimeout(() => { flushTimer = null; flushTelemetry(false); }, FLUSH_DEBOUNCE_MS);
    (flushTimer as { unref?: () => void }).unref?.();
  }
  return true;
}

export function resetTelemetryForTest(): void {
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
