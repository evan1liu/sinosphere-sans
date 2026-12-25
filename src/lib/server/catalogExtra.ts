import data from './data/catalogExtraData.json';

interface CatalogExtraData {
  EXTRA_HANZI_CHUNKS: string[];
  EXTRA_READING_VOCAB: string;
  EXTRA_TOP_READINGS: string;
  KS_X_1001_HANGUL_BITSET_B64: string;
  TOP_HANGUL_SYLLABLES: string;
}

const typed = data as CatalogExtraData;

export const EXTRA_HANZI_CHUNKS: ReadonlyArray<string> = typed.EXTRA_HANZI_CHUNKS;
export const EXTRA_READING_VOCAB: string = typed.EXTRA_READING_VOCAB;
export const EXTRA_TOP_READINGS: string = typed.EXTRA_TOP_READINGS;
export const KS_X_1001_HANGUL_BITSET_B64: string = typed.KS_X_1001_HANGUL_BITSET_B64;
export const TOP_HANGUL_SYLLABLES: string = typed.TOP_HANGUL_SYLLABLES;
