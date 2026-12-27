import type { LangCode } from '$lib/types';
import rawLexiconData from './data/charLexiconData.json';

export type LexiconRegionId = 'cn' | 'tw' | 'hk' | 'jp' | 'kr';

export interface CharLexiconPhrase {
  text: string;
  reading: string;
  gloss: string;
}

export interface CharLexiconSentence {
  text: string;
  reading: string;
  gloss: string;
}

export interface CharLexiconRegionEntry {
  meaning: string;
  phrases: CharLexiconPhrase[];
  sentence: CharLexiconSentence;
}

export interface CharLexiconEntry {
  def: Record<LangCode, string>;
  regions: Partial<Record<LexiconRegionId, CharLexiconRegionEntry>>;
}

const LEXICON_DATA = rawLexiconData as Record<string, CharLexiconEntry>;
const LEXICON_COUNT = Object.keys(LEXICON_DATA).length;

export function getCharLexicon(char: string): CharLexiconEntry | null {
  const key = String(char || '').trim();
  if (!key) return null;
  if (!Object.prototype.hasOwnProperty.call(LEXICON_DATA, key)) return null;
  return LEXICON_DATA[key] ?? null;
}

export function getCharLexiconCount(): number {
  return LEXICON_COUNT;
}
