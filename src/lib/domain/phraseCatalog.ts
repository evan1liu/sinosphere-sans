/**
 * Shared client-safe types, direction weighting, translation helper, and compact offline
 * fallback for Freehand Phrases. The full 18,000-word everyday open-corpus lexicon and
 * submodular coverage sampler live server-side (`$lib/server/phraseAtlas.ts`) so zero
 * corpus JSON is shipped into the client browser bundle (`R492`).
 */
import { REGION_FLAG_MAP } from '$lib/constants';
import type { LangCode, RegionId } from '$lib/types';

export type PhraseRegion = 'cn' | 'jp' | 'kr' | 'tw' | 'hk';

export interface PhrasePrompt {
  id: string;
  phrase: string;
  chars: string[];
  region: PhraseRegion;
  flags: string;
  /** Default writing direction (assigned stochastically per pick). */
  dir: 'h' | 'v';
  /** Normalized log Contextual-Diversity score (100..1000). */
  cdScore?: number;
  /** Short English dictionary gloss for non-native / cross-region writers. */
  gloss?: string;
}

const REGION_TO_NATIVE_LANG: Record<PhraseRegion, LangCode> = {
  cn: 'zh-CN', jp: 'ja', kr: 'ko', tw: 'zh-TW', hk: 'zh-TW',
};

const FALLBACK_SEEDS: ReadonlyArray<[PhraseRegion, string, string]> = [
  ['cn', '我们', 'we; us'], ['cn', '时间', 'time'],
  ['tw', '我們', 'we; us'], ['tw', '時間', 'time'],
  ['hk', '點解', 'why'], ['hk', '唔該', 'please; thank you'],
  ['jp', '時間', 'time'], ['jp', '思う', 'to think'],
  ['kr', '사람', 'person'], ['kr', '시간', 'time'],
];

export const FALLBACK_PHRASE_PROMPTS: ReadonlyArray<PhrasePrompt> = FALLBACK_SEEDS.map(([region, phrase, gloss], i) => ({
  id: `fb-${region}-${i}`, phrase, chars: Array.from(phrase), region,
  flags: REGION_FLAG_MAP[region] || '🌐', dir: 'h', cdScore: 1000, gloss,
}));

/** Weighted random H/V orientation strongly preferring horizontal (`KR 94%`, `CN/JP/TW/HK 82%`). */
export function pickPhraseDirection(region: RegionId | string, rng: () => number = Math.random): 'h' | 'v' {
  const hProb = region === 'kr' ? 0.94 : 0.82;
  return rng() < hProb ? 'h' : 'v';
}

/** Shows the dictionary gloss only when helpful to non-native / English UI writers. */
export function getPhraseTranslation(prompt: PhrasePrompt | null | undefined, lang: LangCode): string {
  if (!prompt?.gloss) return '';
  if (lang === REGION_TO_NATIVE_LANG[prompt.region]) return '';
  return prompt.gloss;
}

export function fallbackGamePhrase(region: RegionId, seenPhrases: ReadonlyArray<string> = [], rng: () => number = Math.random): PhrasePrompt {
  const seen = new Set(seenPhrases);
  const own = FALLBACK_PHRASE_PROMPTS.filter((p) => p.region === region && !seen.has(p.phrase));
  const pool = own.length > 0 ? own : FALLBACK_PHRASE_PROMPTS.filter((p) => !seen.has(p.phrase));
  const base = pool[Math.floor(rng() * Math.max(1, pool.length))] ?? FALLBACK_PHRASE_PROMPTS[0];
  return { ...base, dir: pickPhraseDirection(base.region, rng) };
}
