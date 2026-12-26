/** Server-only 18,000-word Everyday Phrase Corpus & Submodular Coverage Sampler [R268, R492]. */
import everydayRaw from '$lib/server/data/everydayPhrasesData.json';
import { REGION_FLAG_MAP } from '$lib/constants';
import { getOpticalClassPairKey } from '$lib/domain/phraseAnalysis';
import { pickPhraseDirection, type PhrasePrompt, type PhraseRegion } from '$lib/domain/phraseCatalog';
import type { PhraseStrokeInput } from '$lib/domain/phraseCodec';
import { normalizePointerType } from '$lib/domain/drawingMetaCodec';
import type { Point, RegionId, Stroke } from '$lib/types';

export interface PhraseRegionCorpusStats { phrases: number; uniqueChars: number; uniqueBigrams: number; }
export interface PhraseCorpusStats { totalPhrases: number; byRegion: Record<PhraseRegion, PhraseRegionCorpusStats>; }
export interface SampleEverydayOptions { region: RegionId; count?: number; countsByPhrase?: Record<string, number>; bigramCounts?: Record<string, number>; seenPhrases?: ReadonlyArray<string>; excludeChars?: ReadonlyArray<string>; gameMode?: boolean; rng?: () => number; }
interface IndexedPhrase { id: string; phrase: string; chars: string[]; uniqueChars: string[]; bigrams: string[]; classPairs: string[]; region: PhraseRegion; flags: string; cdScore: number; cdWeight: number; gloss: string; }

const PHRASE_REGIONS: ReadonlyArray<PhraseRegion> = ['cn', 'tw', 'hk', 'jp', 'kr'];
const RAW_CORPUS = everydayRaw as unknown as Record<PhraseRegion, [string, number, string][]>;
const BY_REGION: Record<PhraseRegion, IndexedPhrase[]> = { cn: [], tw: [], hk: [], jp: [], kr: [] };
const BY_PHRASE = new Map<string, IndexedPhrase>();
const REGION_STATS = {} as Record<PhraseRegion, PhraseRegionCorpusStats>;
let totalIndexed = 0;
for (const region of PHRASE_REGIONS) {
  const rows = Array.isArray(RAW_CORPUS[region]) ? RAW_CORPUS[region] : [], charSet = new Set<string>(), biSet = new Set<string>(), flags = REGION_FLAG_MAP[region] || '🌐', indexed: IndexedPhrase[] = [];
  for (let i = 0; i < rows.length; i++) {
    const [phrase, rawCd, rawGloss] = rows[i], chars = phrase ? Array.from(phrase) : []; if (chars.length < 2 || chars.length > 4) continue;
    const bigrams: string[] = [], classPairs: string[] = [];
    for (let k = 0; k < chars.length; k++) { charSet.add(chars[k]); if (k + 1 < chars.length) { const bi = `${chars[k]}|${chars[k + 1]}`; bigrams.push(bi); biSet.add(bi); classPairs.push(getOpticalClassPairKey(chars[k], chars[k + 1])); } }
    const cdScore = Math.max(100, Math.min(1000, Number(rawCd) || 500));
    const entry: IndexedPhrase = { id: `${region}-${i}`, phrase, chars, uniqueChars: Array.from(new Set(chars)), bigrams, classPairs, region, flags, cdScore, cdWeight: Math.pow(cdScore / 1000, 1.35), gloss: typeof rawGloss === 'string' ? rawGloss : '' };
    indexed.push(entry); if (!BY_PHRASE.has(phrase)) BY_PHRASE.set(phrase, entry);
  }
  BY_REGION[region] = indexed; REGION_STATS[region] = { phrases: indexed.length, uniqueChars: charSet.size, uniqueBigrams: biSet.size }; totalIndexed += indexed.length;
}
const CORPUS_STATS: PhraseCorpusStats = { totalPhrases: totalIndexed, byRegion: REGION_STATS };
export const getPhraseCorpusStats = (): PhraseCorpusStats => CORPUS_STATS;
export function lookupServerPhrase(phrase: string, preferredRegion?: RegionId): PhrasePrompt | null {
  const clean = String(phrase || '').trim();
  const hit = clean ? ((preferredRegion && preferredRegion !== 'other' ? BY_REGION[preferredRegion]?.find((p) => p.phrase === clean) : undefined) ?? BY_PHRASE.get(clean)) : undefined;
  return hit ? { id: hit.id, phrase: hit.phrase, chars: hit.chars, region: hit.region, flags: hit.flags, dir: 'h', cdScore: hit.cdScore, gloss: hit.gloss } : null;
}
export function sampleEverydayPhrases(opts: SampleEverydayOptions): PhrasePrompt[] {
  const rng = opts.rng ?? Math.random, count = Math.max(1, Math.min(24, Math.round(opts.count ?? 3))), countsByPhrase = opts.countsByPhrase ?? {};
  const seen = new Set(opts.seenPhrases ?? []), excludeSet = new Set(opts.excludeChars ?? []), charCounts = new Map<string, number>(), effBi = new Map<string, number>(), clsCounts = new Map<string, number>();
  for (const [bi, rawN] of Object.entries(opts.bigramCounts ?? {})) {
    const n = Math.max(0, Number(rawN) || 0), sep = bi.indexOf('|'); if (n > 0 && sep > 0) { effBi.set(bi, n); const ck = getOpticalClassPairKey(bi.slice(0, sep), bi.slice(sep + 1)); clsCounts.set(ck, (clsCounts.get(ck) || 0) + n); }
  }
  for (const [phrase, rawN] of Object.entries(countsByPhrase)) {
    const n = Math.max(0, Number(rawN) || 0); if (n <= 0) continue;
    const chars = Array.from(phrase).filter((c) => !/\s/.test(c));
    for (let i = 0; i < chars.length; i++) { charCounts.set(chars[i], (charCounts.get(chars[i]) || 0) + n); if (i + 1 < chars.length) { const bi = `${chars[i]}|${chars[i + 1]}`, prev = effBi.get(bi) || 0; if (n > prev) { effBi.set(bi, n); const ck = getOpticalClassPairKey(chars[i], chars[i + 1]); clsCounts.set(ck, (clsCounts.get(ck) || 0) + (n - prev)); } } }
  }
  const isKnown = opts.region !== 'other' && PHRASE_REGIONS.includes(opts.region as PhraseRegion), picked: PhrasePrompt[] = [];
  for (let step = 0; step < count; step++) {
    const others = isKnown ? PHRASE_REGIONS.filter((r) => r !== opts.region) : PHRASE_REGIONS;
    const targetRegion: PhraseRegion = opts.gameMode ? (isKnown && rng() < 0.78 ? (opts.region as PhraseRegion) : others[Math.floor(rng() * others.length) % others.length]) : (isKnown ? (opts.region as PhraseRegion) : 'tw');
    const pool = BY_REGION[targetRegion]; if (!pool.length) continue;
    const unseen = pool.filter((p) => !seen.has(p.phrase)), candidates = unseen.length ? unseen : pool;
    const scored = candidates.map((item) => {
      let cSum = 0, overlap = 0, bSum = 0, kSum = 0;
      for (const ch of item.uniqueChars) { cSum += Math.pow(1 + (charCounts.get(ch) || 0), -1.35); if (excludeSet.has(ch)) overlap++; }
      for (let i = 0; i < item.bigrams.length; i++) { bSum += Math.pow(1 + (effBi.get(item.bigrams[i]) || 0), -1.15); kSum += Math.pow(1 + (clsCounts.get(item.classPairs[i]) || 0), -0.95); }
      const d = Math.max(1, item.bigrams.length), gain = 0.45 * (cSum / Math.max(1, item.uniqueChars.length)) + 0.35 * (bSum / d) + 0.2 * (kSum / d);
      return { item, score: item.cdWeight * Math.pow(1 + (countsByPhrase[item.phrase] || 0), -1.55) * gain * (overlap > 0 ? Math.pow(0.35, overlap) : 1) };
    }).sort((a, b) => b.score - a.score || b.item.cdScore - a.item.cdScore);
    const frontier = scored.slice(0, Math.min(120, scored.length)), weights = frontier.map((f) => Math.pow(Math.max(1e-9, f.score), 1.6));
    let r = rng() * weights.reduce((a, b) => a + b, 0), idx = 0; for (let i = 0; i < weights.length; i++) { r -= weights[i]; if (r <= 0) { idx = i; break; } }
    const chosen = frontier[idx].item; seen.add(chosen.phrase);
    for (const ch of chosen.uniqueChars) charCounts.set(ch, (charCounts.get(ch) || 0) + 1);
    for (let i = 0; i < chosen.bigrams.length; i++) { effBi.set(chosen.bigrams[i], (effBi.get(chosen.bigrams[i]) || 0) + 1); clsCounts.set(chosen.classPairs[i], (clsCounts.get(chosen.classPairs[i]) || 0) + 1); }
    picked.push({ id: chosen.id, phrase: chosen.phrase, chars: chosen.chars, region: chosen.region, flags: chosen.flags, dir: pickPhraseDirection(chosen.region, rng), cdScore: chosen.cdScore, gloss: chosen.gloss });
  }
  return picked;
}
export const normalizePhraseRegion = (raw: unknown, fallbackPhrase?: string): RegionId => {
  const s = String(raw || '').trim().toLowerCase();
  return (s === 'cn' || s === 'jp' || s === 'kr' || s === 'tw' || s === 'hk' || s === 'other') ? s : s === 'tw_hk' ? 'tw' : ((fallbackPhrase ? lookupServerPhrase(fallbackPhrase)?.region : undefined) ?? 'other');
};
const MAX_PHRASE_STROKE_POINTS = 4096;
const MAX_PHRASE_TOTAL_POINTS = 32_768;

function decimatePhraseStroke(
  pts: Stroke,
  dt: number[] | undefined,
  p: number[] | undefined,
  tx: number[] | undefined,
  ty: number[] | undefined
): { pts: Stroke; dt?: number[]; p?: number[]; tx?: number[]; ty?: number[] } {
  if (pts.length <= MAX_PHRASE_STROKE_POINTS) return { pts, dt, p, tx, ty };
  const step = Math.ceil((pts.length - 1) / (MAX_PHRASE_STROKE_POINTS - 1));
  const keepIdx: number[] = [];
  for (let k = 0; k < pts.length; k += step) keepIdx.push(k);
  if (keepIdx[keepIdx.length - 1] !== pts.length - 1) keepIdx.push(pts.length - 1);
  const outPts = keepIdx.map((idx) => pts[idx]);
  let outDt: number[] | undefined;
  if (dt) {
    outDt = new Array<number>(keepIdx.length);
    outDt[0] = 0;
    for (let j = 1; j < keepIdx.length; j++) {
      let acc = 0;
      for (let k = keepIdx[j - 1] + 1; k <= keepIdx[j]; k++) acc += dt[k];
      outDt[j] = Math.min(60_000, acc);
    }
  }
  const outP = p ? keepIdx.map((idx) => p[idx]) : undefined;
  const outTx = tx && ty ? keepIdx.map((idx) => tx[idx]) : undefined;
  const outTy = tx && ty ? keepIdx.map((idx) => ty[idx]) : undefined;
  return { pts: outPts, dt: outDt, p: outP, tx: outTx, ty: outTy };
}

export function sanitizePhraseStrokes(raw: unknown): PhraseStrokeInput[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 160) return null;
  const out: PhraseStrokeInput[] = []; let rawTotalPts = 0;
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i]; if (!item || typeof item !== 'object') return null;
    const rec = item as Record<string, unknown>, rawPts = Array.isArray(rec.pts) ? rec.pts : Array.isArray(item) ? item : null;
    if (!rawPts || rawPts.length === 0 || (rawTotalPts += rawPts.length) > MAX_PHRASE_TOTAL_POINTS) return null;
    const pts: Stroke = []; for (let k = 0; k < rawPts.length; k++) { const pt = rawPts[k]; if (Array.isArray(pt) && pt.length >= 2) { const x = Number(pt[0]), y = Number(pt[1]); if (Number.isFinite(x) && Number.isFinite(y)) pts.push([x, y] as Point); } }
    if (pts.length === 0) return null;
    const normArr = (v: unknown, min: number, max: number) => Array.isArray(v) && v.length === pts.length ? v.map((n) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : 0)) : undefined;
    const rawDt = normArr(rec.dt, 0, 60_000), rawP = normArr(rec.p, 0, 1000), rawTx = normArr(rec.tx, -90, 90), rawTy = normArr(rec.ty, -90, 90); if (rawDt?.length) rawDt[0] = 0;
    const dec = decimatePhraseStroke(pts, rawDt, rawP, rawTx, rawTy);
    out.push({ pts: dec.pts, ...(dec.dt ? { dt: dec.dt } : {}), ...(dec.p ? { p: dec.p } : {}), ...(dec.tx && dec.ty ? { tx: dec.tx, ty: dec.ty } : {}), gapMs: i === 0 ? 0 : Math.max(0, Math.min(600_000, Math.round(Number(rec.gapMs) || 0))), pointerType: normalizePointerType(rec.pointerType) });
  }
  return out;
}
