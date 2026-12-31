export interface LetterPaperTheme {
  id: string; code: string; swatch: string; swatchRing: string; outerBg: string;
  paperBg: string; border: string; innerFrame: string; ruleColor: string;
  marginRule?: string; mutedText: string; headerText: string; defaultInk: string;
  activeStroke: string; dark: boolean;
}
export interface LetterInkTheme { id: string; code: string; light: string; dark: string; swatch: string; }
export interface LetterSealTheme { id: string; code: string; char: string; shape: 'square' | 'wax' | 'oval'; bg: string; }

export const LETTER_PAPERS: ReadonlyArray<LetterPaperTheme> = [
  { id: 'washi', code: 'w', swatch: '#fdfbf5', swatchRing: '#d8ceb9', outerBg: '#f3efe6', paperBg: '#fdfbf5', border: '#ded5c3', innerFrame: '#ebe3d3', ruleColor: 'rgba(180, 165, 140, 0.25)', mutedText: '#7a7265', headerText: '#4c463d', defaultInk: '#1b1a17', activeStroke: '#b8372c', dark: false },
  { id: 'lined', code: 'l', swatch: '#fffdf9', swatchRing: '#c4b8a3', outerBg: '#efeae0', paperBg: '#fffdf9', border: '#dcd2c0', innerFrame: '#e9dfd0', ruleColor: '#e2d7c5', marginRule: 'rgba(184, 55, 44, 0.24)', mutedText: '#766e62', headerText: '#47423a', defaultInk: '#1d3557', activeStroke: '#b8372c', dark: false },
  { id: 'genko', code: 'g', swatch: '#fdf8ee', swatchRing: '#cc887a', outerBg: '#f1ebe0', paperBg: '#fdf8ee', border: '#d6a498', innerFrame: '#cf8e80', ruleColor: 'rgba(196, 114, 98, 0.45)', mutedText: '#8c6258', headerText: '#6e3f35', defaultInk: '#1b1a17', activeStroke: '#b8372c', dark: false },
  { id: 'sakura', code: 's', swatch: '#fdf3f4', swatchRing: '#e2bcc2', outerBg: '#f4eaec', paperBg: '#fdf4f5', border: '#e6c9ce', innerFrame: '#eed7db', ruleColor: 'rgba(196, 134, 146, 0.28)', mutedText: '#87676e', headerText: '#5e3d44', defaultInk: '#3d242a', activeStroke: '#b8372c', dark: false },
  { id: 'night', code: 'n', swatch: '#181d29', swatchRing: '#49536b', outerBg: '#0e1118', paperBg: '#181d29', border: '#2f374b', innerFrame: '#293144', ruleColor: 'rgba(218, 198, 160, 0.16)', mutedText: '#9aa2b5', headerText: '#d9d0be', defaultInk: '#efe5d0', activeStroke: '#e5b963', dark: true },
];

export const LETTER_INKS: ReadonlyArray<LetterInkTheme> = [
  { id: 'sumi', code: 'k', light: '#1b1a17', dark: '#efe5d0', swatch: '#1b1a17' },
  { id: 'indigo', code: 'b', light: '#1e3a5f', dark: '#b5d0ef', swatch: '#1e3a5f' },
  { id: 'sepia', code: 'p', light: '#623c22', dark: '#e2c598', swatch: '#623c22' },
  { id: 'order', code: 'o', light: '#b8372c', dark: '#e39a54', swatch: 'linear-gradient(135deg, #1b1a17 45%, #b8372c 100%)' },
];

export const LETTER_SEALS: ReadonlyArray<LetterSealTheme> = [
  { id: 'gong', code: 'g', char: '書', shape: 'square', bg: '#b8372c' },
  { id: 'ai', code: 'a', char: '愛', shape: 'wax', bg: '#a32622' },
  { id: 'fu', code: 'f', char: '福', shape: 'oval', bg: '#b8372c' },
  { id: 'hana', code: 'h', char: '花', shape: 'wax', bg: '#8f3a47' },
];

export const LETTER_PAPER_MAP: Record<string, LetterPaperTheme> = Object.fromEntries(LETTER_PAPERS.map((p) => [p.id, p]));
export const LETTER_PAPER_BY_CODE: Record<string, string> = Object.fromEntries(LETTER_PAPERS.map((p) => [p.code, p.id]));
export const LETTER_INK_MAP: Record<string, LetterInkTheme> = Object.fromEntries(LETTER_INKS.map((i) => [i.id, i]));
export const LETTER_INK_BY_CODE: Record<string, string> = Object.fromEntries(LETTER_INKS.map((i) => [i.code, i.id]));
export const LETTER_SEAL_MAP: Record<string, LetterSealTheme> = Object.fromEntries(LETTER_SEALS.map((s) => [s.id, s]));
export const LETTER_SEAL_BY_CODE: Record<string, string> = Object.fromEntries(LETTER_SEALS.map((s) => [s.code, s.id]));

export function resolveDefaultLetterPaper(isDark: boolean): string { return isDark ? 'night' : 'washi'; }

export function getPaperTheme(id: string): LetterPaperTheme { return LETTER_PAPER_MAP[id] || LETTER_PAPERS[0]; }
export function getSealTheme(id: string): LetterSealTheme { return LETTER_SEAL_MAP[id] || LETTER_SEALS[0]; }

export function resolveInkStyle(paperId: string, inkId: string): {
  colorByOrder: boolean; strokeColor: string; activeColor: string; darkMode: boolean;
} {
  const paper = getPaperTheme(paperId);
  const ink = LETTER_INK_MAP[inkId] || LETTER_INKS[0];
  return { colorByOrder: ink.id === 'order', strokeColor: paper.dark ? ink.dark : ink.light, activeColor: paper.activeStroke, darkMode: paper.dark };
}

export function isNarrowPunct(ch: string): boolean { return /^[，。、！？：；·…,.!?:;「」『』（）()~～—]$/.test(ch); }

export function formatLetterDate(lang = 'en', date = new Date()): string {
  const y = date.getFullYear(), m = date.getMonth() + 1, d = date.getDate();
  if (lang === 'zh-TW' || lang === 'zh-HK' || lang === 'zh-CN' || lang === 'ja') return `${y}年${m}月${d}日`;
  if (lang === 'ko') return `${y}년 ${m}월 ${d}일`;
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}
