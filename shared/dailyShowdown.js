import { POINTS, fitBox, lineUpWithOrder, orderKeyFromArray, parseOrderKey, resample } from './averaging.js';
import { lookupGlyphByChar } from './catalog.js';
import { getRegionalEntry } from './regionalShowdown.js';

export const DAILY_EPOCH_MS = Date.UTC(2026, 11, 25); // 2026-12-25 -> Day #1
export const DAILY_REGIONS = [
  { id: 'cn', flag: '🇨🇳' },
  { id: 'jp', flag: '🇯🇵' },
  { id: 'kr', flag: '🇰🇷' },
  { id: 'tw', flag: '🇹🇼' },
  { id: 'hk', flag: '🇭🇰' },
];

// 60 curated Sinosphere showdown glyphs (~80% 5-region Hanzi, ~20% Hangul/Kana/Bopomofo spotlights)
export const DAILY_CHAR_POOL = [
  '必', '右', '田', '方', '보',
  '左', '由', '飛', '馬', 'あ',
  '王', '火', '心', '北', 'ㄅ',
  '愛', '骨', '門', '長', '의',
  '車', '書', '美', '義', 'せ',
  '成', '我', '國', '龍', 'ㄆ',
  '永', '水', '女', '母', '한',
  '舟', '耳', '直', '真', 'も',
  '風', '花', '雪', '月', 'ㄇ',
  '日', '木', '子', '目', '글',
  '感', '無', '與', '畫', 'の',
  '萬', '養', '具', '發', 'ㄈ',
];

const SPOTLIGHT_SET = new Set(['보', '의', '한', '글', 'あ', 'せ', 'も', 'の', 'ㄅ', 'ㄆ', 'ㄇ', 'ㄈ']);

export function getUtcDateKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

export function getUtcDayNumber(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const utcMidnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return Math.max(1, Math.floor((utcMidnight - DAILY_EPOCH_MS) / 86400000) + 1);
}

export function getDailyChallenge(date = new Date()) {
  const dayNumber = getUtcDayNumber(date);
  const char = DAILY_CHAR_POOL[(dayNumber - 1) % DAILY_CHAR_POOL.length];
  const glyphMeta = lookupGlyphByChar(char);
  return {
    dayNumber,
    dateKey: getUtcDateKey(date),
    char,
    glyphId: glyphMeta?.id || `U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`,
    glyphMeta,
    isSpotlight: SPOTLIGHT_SET.has(char),
  };
}

const normStrokes = (strokes) =>
  (Array.isArray(strokes) ? strokes : [])
    .filter((s) => Array.isArray(s) && s.length > 0)
    .map((s) => resample(s, POINTS));

export function scoreDailyAttempt(userStrokes, regionalShowdown) {
  const raw = Array.isArray(userStrokes) ? userStrokes.filter((s) => Array.isArray(s) && s.length > 0) : [];
  const userNorm = raw.length ? normStrokes(fitBox(raw)) : [];

  const regions = DAILY_REGIONS.map(({ id, flag }) => {
    const entry = getRegionalEntry(regionalShowdown, id);
    const hasEnough = Boolean(
      entry &&
      Number(entry.drawingCount || 0) >= 2 &&
      Array.isArray(entry.meanStrokes) &&
      entry.meanStrokes.length > 0 &&
      entry.consensusOrderKey
    );
    if (!hasEnough || !userNorm.length) {
      return { region: id, flag, status: 'pending', emoji: '▫️', drawingCount: Number(entry?.drawingCount || 0), share: null };
    }
    const refNorm = normStrokes(fitBox(entry.meanStrokes));
    if (userNorm.length !== refNorm.length) {
      return { region: id, flag, status: 'diff', emoji: '⬜', drawingCount: Number(entry.drawingCount || 0), share: 0 };
    }
    const match = lineUpWithOrder(userNorm, refNorm, true);
    const order = match.drawnOrderOfCanonical;
    const userOrderKey = orderKeyFromArray(order);
    const topOrders = Array.isArray(entry.topOrders) ? entry.topOrders : [];
    const hit = topOrders.find((o) => (o?.orderKey || o?.key) === userOrderKey);
    const sharePct = hit ? Number(hit.share ?? 0) : 0;

    if (userOrderKey === entry.consensusOrderKey) {
      return { region: id, flag, status: 'match', emoji: '🟩', drawingCount: Number(entry.drawingCount || 0), share: sharePct || Number(entry.dominantShare ?? 100) };
    }
    const consensusArr = parseOrderKey(entry.consensusOrderKey);
    let samePos = 0;
    for (let i = 0; i < Math.min(order.length, consensusArr.length); i++) {
      if (order[i] === consensusArr[i]) samePos++;
    }
    const isVariant = sharePct >= 15 || (consensusArr.length > 0 && samePos / consensusArr.length >= 0.5);
    return { region: id, flag, status: isVariant ? 'variant' : 'diff', emoji: isVariant ? '🟨' : '⬜', drawingCount: Number(entry.drawingCount || 0), share: sharePct };
  });

  const matchedRegions = regions.filter((r) => r.status === 'match');
  return {
    regions,
    matchedRegions,
    totalScored: regions.filter((r) => r.status !== 'pending').length,
    matchCount: matchedRegions.length,
  };
}

export function buildDailyShareText({ dayNumber, char, scoreResult, streak = 0, origin = 'https://sinosphere-sans.com' }) {
  const badge = Number(streak) >= 2 ? ` 🔥${Math.floor(streak)}` : '';
  const grid = (scoreResult?.regions || DAILY_REGIONS.map((r) => ({ ...r, emoji: '▫️' })))
    .map((r) => `${r.flag}${r.emoji}`)
    .join(' ');
  return `漢字圈共書 #${dayNumber} · ${char}${badge}\n${grid}\n${String(origin || 'https://sinosphere-sans.com').replace(/\/+$/, '')}/?daily=1`;
}
