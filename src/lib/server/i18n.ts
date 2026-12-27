import { LANGUAGES, STRINGS, matchLanguageTag, t } from './i18nStrings';
import type { LangCode } from '$lib/types';
import { VALID_LANGS } from '$lib/constants';
import type { Dict } from '$lib/i18n';

export { LANGUAGES, STRINGS, t };

const EXTRA_STRINGS: Record<LangCode, Dict> = {
  en: {
    draw: 'Draw',
    orderPrefix: 'Order',
    addToLetterAndTypeface: 'Add to letter & typeface',
    matchedDenominator: '{matched} of {total} drawings · {strokes} {strokeWord}',
    strokeWordSingular: 'stroke',
    strokeWordPlural: 'strokes',
    otherOrders: 'Other orders',
    relatedCharacters: 'Related characters',
    notFoundTitle: 'Page not found',
    notFoundDesc: 'This character, letter, or page does not exist in Sinosphere Sans.',
    backHome: 'Back to Home',
    phraseSaving: 'Saving…',
    phraseWriteVertically: 'Write vertically',
    themeLabel: 'Appearance',
    themeSystem: 'System',
    themeLight: 'Light',
    themeDark: 'Dark',
  },
  'zh-TW': {
    draw: '書寫',
    orderPrefix: '筆順',
    addToLetterAndTypeface: '加入信件與共創字體',
    matchedDenominator: '{matched} / {total} 份 · {strokes} 畫',
    strokeWordSingular: '畫',
    strokeWordPlural: '畫',
    otherOrders: '其他筆順',
    relatedCharacters: '相關字符',
    notFoundTitle: '找不到頁面',
    notFoundDesc: '漢字圈共書中找不到此字符、信件或頁面。',
    backHome: '返回首頁',
    phraseSaving: '儲存中…',
    phraseWriteVertically: '直排書寫',
    themeLabel: '外觀',
    themeSystem: '系統',
    themeLight: '淺色',
    themeDark: '深色',
  },
  'zh-HK': {
    draw: '書寫',
    orderPrefix: '筆順',
    addToLetterAndTypeface: '加入信件與共創字體',
    matchedDenominator: '{matched} / {total} 份 · {strokes} 畫',
    strokeWordSingular: '畫',
    strokeWordPlural: '畫',
    otherOrders: '其他筆順',
    relatedCharacters: '相關字符',
    notFoundTitle: '找不到頁面',
    notFoundDesc: '漢字圈共書中找不到此字符、信件或頁面。',
    backHome: '返回首頁',
    phraseSaving: '儲存中…',
    phraseWriteVertically: '直排書寫',
    themeLabel: '外觀',
    themeSystem: '系統',
    themeLight: '淺色',
    themeDark: '深色',
  },
  'zh-CN': {
    draw: '书写',
    orderPrefix: '笔顺',
    addToLetterAndTypeface: '加入信件与共创字体',
    matchedDenominator: '{matched} / {total} 份 · {strokes} 画',
    strokeWordSingular: '画',
    strokeWordPlural: '画',
    otherOrders: '其他笔顺',
    relatedCharacters: '相关字符',
    notFoundTitle: '找不到页面',
    notFoundDesc: '汉字圈共书中找不到此字符、信件或页面。',
    backHome: '返回首页',
    phraseSaving: '保存中…',
    phraseWriteVertically: '竖排书写',
    themeLabel: '外观',
    themeSystem: '系统',
    themeLight: '浅色',
    themeDark: '深色',
  },
  ja: {
    draw: '書く',
    orderPrefix: '書き順',
    addToLetterAndTypeface: '手紙と共有書体に追加',
    matchedDenominator: '{matched} / {total} 件 · {strokes} 画',
    strokeWordSingular: '画',
    strokeWordPlural: '画',
    otherOrders: 'その他の書き順',
    relatedCharacters: '関連する文字',
    notFoundTitle: 'ページが見つかりません',
    notFoundDesc: '漢字圏共書に該当する文字・手紙・ページは見つかりませんでした。',
    backHome: 'ホームへ戻る',
    phraseSaving: '保存中…',
    phraseWriteVertically: '縦書き',
    themeLabel: '外観',
    themeSystem: 'システム',
    themeLight: 'ライト',
    themeDark: 'ダーク',
  },
  ko: {
    draw: '쓰기',
    orderPrefix: '획순',
    addToLetterAndTypeface: '편지와 서체에 추가',
    matchedDenominator: '{matched} / {total}건 · {strokes}획',
    strokeWordSingular: '획',
    strokeWordPlural: '획',
    otherOrders: '기타 획순',
    relatedCharacters: '관련 글자',
    notFoundTitle: '페이지를 찾을 수 없습니다',
    notFoundDesc: '漢字圈共書에서 해당 글자, 편지 또는 페이지를 찾을 수 없습니다.',
    backHome: '홈으로 돌아가기',
    phraseSaving: '저장 중…',
    phraseWriteVertically: '세로쓰기',
    themeLabel: '화면 테마',
    themeSystem: '시스템',
    themeLight: '라이트',
    themeDark: '다크',
  },
};

const MERGED_CACHE: Partial<Record<LangCode, Dict>> = {};

export function detectRequestLanguage(cookieLang: string | undefined, acceptLanguage: string | null): LangCode {
  if (cookieLang && VALID_LANGS.has(cookieLang)) return cookieLang as LangCode;
  if (acceptLanguage) {
    for (const part of acceptLanguage.split(',')) {
      const tag = part.split(';')[0]?.trim();
      if (!tag) continue;
      const m = matchLanguageTag(tag);
      if (m && VALID_LANGS.has(m)) return m;
    }
  }
  return 'en';
}

export function getDictionary(lang: LangCode): Dict {
  const code: LangCode = VALID_LANGS.has(lang) ? lang : 'en';
  if (!MERGED_CACHE[code]) {
    MERGED_CACHE[code] = { ...STRINGS.en, ...(STRINGS[code] || {}), ...EXTRA_STRINGS[code] };
  }
  return MERGED_CACHE[code]!;
}
