import { t, type Dict } from '$lib/i18n';

export function formatRelativeTime(iso: string | null | undefined, dict: Dict, nowMs: number): string {
  const ts = Date.parse(iso || '');
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 10) return t(dict, 'justNow');
  if (diffSec < 60) return t(dict, 'secondsAgo', { n: diffSec });
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t(dict, 'minutesAgo', { n: diffMin });
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t(dict, 'hoursAgo', { n: diffHr });
  return t(dict, 'daysAgo', { n: Math.floor(diffHr / 24) });
}

export function formatCompactTimeAgo(iso: string | null | undefined, nowMs: number): string {
  const ts = Date.parse(iso || '');
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return `${Math.max(1, diffSec)}s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 365) return `${diffDay}d`;
  return `${Math.floor(diffDay / 365)}y`;
}
