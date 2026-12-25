import { getUtcDateKey } from '../../shared/dailyShowdown.js';

const STORAGE_KEY = 'sinosphere_daily_v1';

const EMPTY_STATE = () => ({
  streak: 0,
  bestStreak: 0,
  lastDate: null,
  todayDate: null,
  todayResult: null,
});

function prevUtcDateKey(dateKey) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''));
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - 86400000;
  return getUtcDateKey(new Date(ms));
}

export function loadDailyState(storage = typeof window !== 'undefined' ? window.localStorage : null, now = new Date()) {
  const today = getUtcDateKey(now);
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (!raw) return EMPTY_STATE();
    const parsed = JSON.parse(raw);
    const lastDate = typeof parsed?.lastDate === 'string' ? parsed.lastDate : null;
    const yesterday = prevUtcDateKey(today);
    const activeStreak = lastDate === today || lastDate === yesterday ? Math.max(0, Number(parsed?.streak) || 0) : 0;
    return {
      streak: activeStreak,
      bestStreak: Math.max(activeStreak, Number(parsed?.bestStreak) || 0),
      lastDate,
      todayDate: parsed?.todayDate === today ? today : null,
      todayResult: parsed?.todayDate === today ? (parsed.todayResult || null) : null,
    };
  } catch {
    return EMPTY_STATE();
  }
}

export function recordDailyCompletion(result, storage = typeof window !== 'undefined' ? window.localStorage : null, now = new Date()) {
  const today = getUtcDateKey(now);
  const yesterday = prevUtcDateKey(today);
  const prev = loadDailyState(storage, now);
  let nextStreak = prev.streak;
  if (prev.lastDate === today) {
    nextStreak = Math.max(1, prev.streak);
  } else if (prev.lastDate === yesterday) {
    nextStreak = prev.streak + 1;
  } else {
    nextStreak = 1;
  }
  const next = {
    streak: nextStreak,
    bestStreak: Math.max(prev.bestStreak, nextStreak),
    lastDate: today,
    todayDate: today,
    todayResult: result || null,
  };
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore restricted WebView storage errors.
  }
  return next;
}
