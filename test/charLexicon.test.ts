import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { resolveGlyphParam } from '$lib/server/catalogQuery';
import { LANGUAGES as CLIENT_LANGUAGES } from '$lib/constants';
import { LANGUAGES as SERVER_LANGUAGES } from '$lib/server/i18nStrings';
import {
  ALL_REGIONS,
  REGION_FLAGS,
  deriveFlaggedRegions,
  getCharLexicon,
  getCharLexiconAsync,
  getCharLexiconCount,
  type CharLexiconEntry,
  type LexiconRegionId,
} from '$lib/server/charLexicon';
import { getRegionalReadings } from '$lib/server/regionalReadings';
vi.mock('$lib/state/appState.svelte', () => ({ getAppState: () => ({ openCharModal: vi.fn() }) }));
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import type { GlyphMeta } from '$lib/types';
import type { R2Bucket } from '$lib/server/api/d1Types';
import { speakRegionalText, stopPronunciationSpeech } from '$lib/utils/pronunciationAudio';
import {
  alignZhuyinToText,
  formatReadingForLocale,
  formatRegionMeaningForLocale,
  isLikelyRawEnglish,
  pinyinSyllableToZhuyin,
  pinyinToZhuyin,
  pinyinToZhuyinSyllables,
  segmentPinyinWord,
} from '$lib/utils/zhuyin';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_PATH = path.join(ROOT, 'src/lib/server/data/charLexiconData.json');
const VALID_REGIONS = new Set<LexiconRegionId>(['cn', 'tw', 'hk', 'jp', 'kr']);
const REQUIRED_LANGS = ['en', 'zh-TW', 'zh-CN', 'ja', 'ko'] as const;

const HIRA_BASIC_46 = Array.from(
  'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん'
);
const KATA_BASIC_46 = Array.from(
  'アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲン'
);
const HK_CANTONESE_22 = Array.from('嘅咗喺嘢冇佢啲靚咁嗰搵嚟㗎啩攞摷噏啱哋唞瞓攰');

function makeVoice(
  lang: string,
  opts: { name?: string; voiceURI?: string; localService?: boolean } = {}
): SpeechSynthesisVoice {
  return {
    lang,
    name: opts.name ?? lang,
    voiceURI: opts.voiceURI ?? opts.name ?? lang,
    localService: opts.localService ?? true,
    default: false,
  } as SpeechSynthesisVoice;
}

describe('Character lexicon data & server helper (#3389, #3571)', () => {
  it('loads curated multi-region and region-exclusive character entries accurately', () => {
    expect(getCharLexiconCount()).toBeGreaterThanOrEqual(500);
    expect(getCharLexicon('')).toBeNull();
    expect(getCharLexicon('NOT_A_CHAR_ZZZ')).toBeNull();

    const zou = getCharLexicon('走');
    expect(zou).not.toBeNull();
    expect(Object.keys(zou!.regions).sort()).toEqual(['cn', 'hk', 'jp', 'kr', 'tw']);
    expect(zou!.regions.cn!.meaning).not.toBe(zou!.regions.jp!.meaning);
    expect(zou!.regions.tw!.meaning).toMatch(/步行|走/);
    expect(zou!.regions.jp!.meaning).toMatch(/走/);
    expect(zou!.regions.jp!.phrases.some((p) => /run/i.test(p.gloss))).toBe(true);
    expect(zou!.regions.cn!.phrases.some((p) => /walk/i.test(p.gloss))).toBe(true);

    const cnOnly = getCharLexicon('爱');
    expect(cnOnly).not.toBeNull();
    expect(Object.keys(cnOnly!.regions)).toEqual(['cn']);

    const jpOnly = getCharLexicon('桜');
    expect(jpOnly).not.toBeNull();
    expect(Object.keys(jpOnly!.regions)).toEqual(['jp']);

    const krOnly = getCharLexicon('한');
    expect(krOnly).not.toBeNull();
    expect(Object.keys(krOnly!.regions)).toEqual(['kr']);
  });

  it('covers ㅄ (U+3144) with rich Korean compound final consonant definition, phrases, and sentence', () => {
    const bs = getCharLexicon('ㅄ');
    expect(bs).not.toBeNull();
    expect(Object.keys(bs!.regions)).toEqual(['kr']);
    expect(bs!.def.en).toMatch(/compound final|bieup-siot|겹받침/i);
    expect(bs!.def.ko).toMatch(/겹받침|비읍 시옷/);

    const kr = bs!.regions.kr!;
    expect(kr.meaning).toMatch(/겹받침|비읍 시옷/);
    const phraseTexts = kr.phrases.map((p) => p.text);
    expect(phraseTexts).toContain('값');
    expect(phraseTexts).toContain('없다');
    expect(phraseTexts).toContain('가엾다');
    expect(kr.sentence).toBeDefined();
    expect(kr.sentence!.text).toContain('값');
    expect(kr.sentence!.reading.length).toBeGreaterThan(0);
    expect(kr.sentence!.gloss.length).toBeGreaterThan(0);
  });

  it('covers all 51 Hangul Compatibility Jamo, 37 Bopomofo, 46 Hiragana, 46 Katakana, and 22 HK Cantonese chars', () => {
    const raw = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8')) as Record<string, CharLexiconEntry>;

    for (let cp = 0x3131; cp <= 0x3163; cp++) {
      const ch = String.fromCodePoint(cp);
      expect(raw[ch], `Hangul Jamo ${ch} (U+${cp.toString(16).toUpperCase()})`).toBeDefined();
      expect(Object.keys(raw[ch].regions)).toEqual(['kr']);
    }

    for (let cp = 0x3105; cp <= 0x3129; cp++) {
      const ch = String.fromCodePoint(cp);
      expect(raw[ch], `Bopomofo ${ch} (U+${cp.toString(16).toUpperCase()})`).toBeDefined();
      expect(Object.keys(raw[ch].regions)).toEqual(['tw']);
    }

    for (const ch of HIRA_BASIC_46) {
      expect(raw[ch], `Hiragana ${ch}`).toBeDefined();
      expect(Object.keys(raw[ch].regions)).toEqual(['jp']);
    }

    for (const ch of KATA_BASIC_46) {
      expect(raw[ch], `Katakana ${ch}`).toBeDefined();
      expect(Object.keys(raw[ch].regions)).toEqual(['jp']);
    }

    for (const ch of HK_CANTONESE_22) {
      expect(raw[ch], `HK Cantonese ${ch}`).toBeDefined();
      expect(Object.keys(raw[ch].regions)).toEqual(['hk']);
    }
  });

  it('synthesizes principled fallback entries for non-curated Hanzi, Hangul syllables, kana, rare CJK, and historical scripts', () => {
    const raw = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8')) as Record<string, CharLexiconEntry>;

    // 1. Non-curated Traditional/Kanji Hanzi: 貪
    expect(raw['貪']).toBeUndefined();
    const tanMeta = resolveGlyphParam('貪');
    expect(tanMeta).not.toBeNull();
    const tanReadings = getRegionalReadings(tanMeta!);
    const tanEntry = getCharLexicon('貪', tanMeta!, tanReadings);
    expect(tanEntry).not.toBeNull();
    expect(tanEntry!.def.en.length).toBeGreaterThan(0);
    expect(tanEntry!.regions.tw?.phrases.some((p) => p.text.includes('貪'))).toBe(true);
    expect(tanEntry!.regions.hk?.phrases.some((p) => p.text.includes('貪'))).toBe(true);
    expect(tanEntry!.regions.jp?.phrases.some((p) => p.text.includes('貪'))).toBe(true);
    expect(tanEntry!.regions.cn).toBeUndefined();

    // Also works with 1-arg backward-compatible call
    const tanOneArg = getCharLexicon('貪');
    expect(tanOneArg).not.toBeNull();
    expect(tanOneArg!.regions.tw?.phrases.length).toBeGreaterThan(0);

    // 2. Non-curated Simplified Hanzi: 贪 (CN only)
    const tanSimpMeta = resolveGlyphParam('贪');
    expect(tanSimpMeta).not.toBeNull();
    const tanSimp = getCharLexicon('贪', tanSimpMeta!, getRegionalReadings(tanSimpMeta!));
    expect(tanSimp).not.toBeNull();
    expect(Object.keys(tanSimp!.regions)).toEqual(['cn']);
    expect(tanSimp!.regions.cn!.phrases.some((p) => p.text.includes('贪'))).toBe(true);

    // 3. Non-curated Hangul syllable: 값 (contains ㅄ batchim) & 글
    expect(raw['값']).toBeUndefined();
    const gapMeta = resolveGlyphParam('값');
    expect(gapMeta).not.toBeNull();
    const gapEntry = getCharLexicon('값', gapMeta!, getRegionalReadings(gapMeta!));
    expect(gapEntry).not.toBeNull();
    expect(Object.keys(gapEntry!.regions)).toEqual(['kr']);
    expect(gapEntry!.def.en).toContain('ㄱ + ㅏ + ㅄ');
    expect(gapEntry!.def.ko).toContain('ㄱ + ㅏ + ㅄ');

    expect(raw['없']).toBeUndefined();
    const eopMeta = resolveGlyphParam('없');
    const eopEntry = getCharLexicon('없', eopMeta!, getRegionalReadings(eopMeta!));
    expect(eopEntry).not.toBeNull();
    expect(eopEntry!.regions.kr!.phrases.some((p) => p.text.includes('없'))).toBe(true);

    // 4. Non-curated voiced Hiragana: ゔ
    expect(raw['ゔ']).toBeUndefined();
    const vuMeta = resolveGlyphParam('ゔ');
    expect(vuMeta).not.toBeNull();
    const vuEntry = getCharLexicon('ゔ', vuMeta!, getRegionalReadings(vuMeta!));
    expect(vuEntry).not.toBeNull();
    expect(Object.keys(vuEntry!.regions)).toEqual(['jp']);
    expect(vuEntry!.regions.jp!.meaning.length).toBeGreaterThan(0);

    // 5. Rare CJK Hanzi: 亽 (U+4EBD)
    const rareMeta = resolveGlyphParam('亽');
    expect(rareMeta).not.toBeNull();
    const rareEntry = getCharLexicon('亽', rareMeta!, getRegionalReadings(rareMeta!));
    expect(rareEntry).not.toBeNull();
    for (const lang of REQUIRED_LANGS) {
      expect(rareEntry!.def[lang].trim().length).toBeGreaterThan(0);
    }

    // 6. Historical glyph: Tangut 𗀀 (U+17000) — no fake modern country tabs
    const tangutMeta = resolveGlyphParam('U+17000');
    expect(tangutMeta).not.toBeNull();
    const tangutEntry = getCharLexicon(tangutMeta!.char, tangutMeta!, getRegionalReadings(tangutMeta!));
    expect(tangutEntry).not.toBeNull();
    expect(Object.keys(tangutEntry!.regions)).toEqual([]);
    expect(tangutEntry!.def.en).toMatch(/Tangut/i);
  });

  it('validates every curated entry in charLexiconData.json and checks bundle size', () => {
    const stat = fs.statSync(DATA_PATH);
    expect(stat.size).toBeLessThan(1_500_000);

    const raw = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8')) as Record<string, CharLexiconEntry>;
    const entries = Object.entries(raw);
    expect(entries.length).toBe(getCharLexiconCount());
    expect(entries.length).toBeGreaterThanOrEqual(500);

    for (const [char, entry] of entries) {
      expect(Array.from(char).length, `single char key: ${char}`).toBe(1);
      for (const lang of REQUIRED_LANGS) {
        expect(typeof entry.def?.[lang], `${char}.def.${lang}`).toBe('string');
        expect(entry.def[lang].trim().length, `${char}.def.${lang}`).toBeGreaterThan(0);
      }

      const regionKeys = Object.keys(entry.regions || {}) as LexiconRegionId[];
      expect(regionKeys.length, `${char} has regions`).toBeGreaterThan(0);

      for (const r of regionKeys) {
        expect(VALID_REGIONS.has(r), `${char} valid region ${r}`).toBe(true);
        const reg = entry.regions[r]!;
        expect(reg.meaning.trim().length, `${char}.${r}.meaning`).toBeGreaterThan(0);
        expect(Array.isArray(reg.phrases) && reg.phrases.length > 0, `${char}.${r}.phrases`).toBe(true);
        for (const p of reg.phrases) {
          expect(p.text.trim().length, `${char}.${r}.phrase.text`).toBeGreaterThan(0);
          expect(p.reading.trim().length, `${char}.${r}.phrase.reading`).toBeGreaterThan(0);
          expect(p.gloss.trim().length, `${char}.${r}.phrase.gloss`).toBeGreaterThan(0);
        }
        expect(reg.sentence, `${char}.${r}.sentence`).toBeDefined();
        expect(reg.sentence!.text.trim().length, `${char}.${r}.sentence.text`).toBeGreaterThan(0);
        expect(reg.sentence!.reading.trim().length, `${char}.${r}.sentence.reading`).toBeGreaterThan(0);
        expect(reg.sentence!.gloss.trim().length, `${char}.${r}.sentence.gloss`).toBeGreaterThan(0);
      }
    }
  });
});

describe('speakRegionalText audio helper (#3389)', () => {
  afterEach(() => {
    stopPronunciationSpeech();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('returns false when speechSynthesis is unavailable or text is blank', () => {
    expect(speakRegionalText('tw', '走路')).toBe(false);
    expect(speakRegionalText('cn', '   ')).toBe(false);
  });

  it('selects exact BCP-47 lang and regional voice prefixes for tw, hk, cn, jp, and kr', () => {
    const voices = [
      makeVoice('zh-CN', { name: 'Tingting', localService: true }),
      makeVoice('zh-TW', { name: 'Meijia', localService: true }),
      makeVoice('zh-HK', { name: 'Sinji', localService: true }),
      makeVoice('ja-JP', { name: 'Kyoko', localService: true }),
      makeVoice('ko-KR', { name: 'Yuna', localService: true }),
    ];

    const spoken: Array<{ text: string; lang: string; voice: SpeechSynthesisVoice | null }> = [];
    const cancel = vi.fn();

    class FakeUtterance {
      text: string;
      lang = '';
      rate = 1;
      voice: SpeechSynthesisVoice | null = null;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }

    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    vi.stubGlobal('window', {
      speechSynthesis: {
        cancel,
        getVoices: () => voices,
        speak: (u: FakeUtterance) => {
          spoken.push({ text: u.text, lang: u.lang, voice: u.voice });
          u.onstart?.();
          u.onend?.();
        },
      },
    });

    const cases: Array<{ region: LexiconRegionId; text: string; expectedLang: string; expectedVoice: string }> = [
      { region: 'tw', text: '天氣涼爽，我決定走路回家。', expectedLang: 'zh-TW', expectedVoice: 'Meijia' },
      { region: 'hk', text: '唔早啦，我走先，聽日見！', expectedLang: 'zh-HK', expectedVoice: 'Sinji' },
      { region: 'cn', text: '从这里走路去地铁站只要五分钟。', expectedLang: 'zh-CN', expectedVoice: 'Tingting' },
      { region: 'jp', text: '毎朝公園の中を三十分走ります。', expectedLang: 'ja-JP', expectedVoice: 'Kyoko' },
      { region: 'kr', text: '고속도로에서 안전하게 주행하세요.', expectedLang: 'ko-KR', expectedVoice: 'Yuna' },
    ];

    for (const c of cases) {
      const onStart = vi.fn();
      const onEnd = vi.fn();
      expect(speakRegionalText(c.region, c.text, { onStart, onEnd })).toBe(true);
      expect(onStart).toHaveBeenCalledTimes(1);
      expect(onEnd).toHaveBeenCalledTimes(1);
    }

    expect(cancel).toHaveBeenCalledTimes(cases.length);
    expect(spoken.map((s) => ({ text: s.text, lang: s.lang, voice: s.voice?.name }))).toEqual(
      cases.map((c) => ({ text: c.text, lang: c.expectedLang, voice: c.expectedVoice }))
    );

    const yueVoice = makeVoice('yue-HK', { name: 'Cantonese', localService: true });
    const cnVoice = makeVoice('zh-CN', { name: 'Tingting', localService: true });
    vi.stubGlobal('window', {
      speechSynthesis: {
        cancel,
        getVoices: () => [cnVoice, yueVoice],
        speak: (u: FakeUtterance) => {
          spoken.push({ text: u.text, lang: u.lang, voice: u.voice });
          u.onend?.();
        },
      },
    });
    expect(speakRegionalText('hk', '走先')).toBe(true);
    expect(spoken.at(-1)?.voice).toBe(yueVoice);
  });

  it('gives long sentences a longer safety timeout than short readings before ending', () => {
    vi.useFakeTimers();
    class FakeUtterance {
      text: string;
      lang = '';
      rate = 1;
      voice: SpeechSynthesisVoice | null = null;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    vi.stubGlobal('window', {
      speechSynthesis: {
        cancel: vi.fn(),
        getVoices: () => [],
        speak: (u: FakeUtterance) => {
          u.onstart?.();
        },
      },
    });

    const onEnd = vi.fn();
    const longSentence = '從這裡走路去捷運站只要五分鐘，沿路風景非常漂亮。';
    expect(speakRegionalText('tw', longSentence, { onEnd })).toBe(true);

    vi.advanceTimersByTime(3500);
    expect(onEnd).not.toHaveBeenCalled();

    vi.advanceTimersByTime(9000);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });
});

describe('CharLexiconSection component & full-page-only scoping (#3389, #3571)', () => {
  it('compiles CharLexiconSection.svelte cleanly with zero Svelte warnings and mounts ONLY on /char/[char]', () => {
    const rel = 'src/lib/components/CharLexiconSection.svelte';
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const target of ['server', 'client'] as const) {
      const out = compile(src, { filename: rel, generate: target });
      expect(out.warnings, `${rel} (${target})`).toEqual([]);
    }

    const zhuyinRel = 'src/lib/components/ZhuyinRuby.svelte';
    const zhuyinSrc = fs.readFileSync(path.join(ROOT, zhuyinRel), 'utf8');
    for (const target of ['server', 'client'] as const) {
      const out = compile(zhuyinSrc, { filename: zhuyinRel, generate: target });
      expect(out.warnings, `${zhuyinRel} (${target})`).toEqual([]);
    }

    const detailRels = ['src/lib/components/CharDetailPanel.svelte', 'src/lib/components/CharDetailReadingsBar.svelte'];
    const detailSrc = detailRels.map((rel) => {
      const part = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      for (const target of ['server', 'client'] as const) {
        const out = compile(part, { filename: rel, generate: target });
        expect(out.warnings, `${rel} (${target})`).toEqual([]);
      }
      return part;
    }).join('\n');

    expect(src).toContain('{#if activeEntry.sentence}');
    expect(src).toContain('{#if activeEntry.phrases.length > 0}');
    expect(src).toContain('matchesTargetChar');
    expect(src).toContain("const REGION_ORDER: ReadonlyArray<LexiconRegionId> = ['cn', 'jp', 'kr', 'tw', 'hk']");
    expect(detailSrc).toContain("normFlags.includes('🇹🇼')");
    expect(detailSrc).toContain('FLAG_POPULATION_ORDER');

    const pageSrc = fs.readFileSync(path.join(ROOT, 'src/routes/char/[char]/+page.svelte'), 'utf8');
    const detailIdx = pageSrc.indexOf('<CharDetailPanel');
    const lexiconIdx = pageSrc.indexOf('<CharLexiconSection');
    const relatedIdx = pageSrc.indexOf('<RelatedCharactersGrid');
    expect(detailIdx).toBeGreaterThan(-1);
    expect(lexiconIdx).toBeGreaterThan(detailIdx);
    expect(relatedIdx).toBeGreaterThan(lexiconIdx);

    const modalSrc = fs.readFileSync(path.join(ROOT, 'src/lib/components/DrawStudioModal.svelte'), 'utf8');
    expect(modalSrc).not.toContain('CharLexiconSection');
  });
});


let sharedLexiconServer: Awaited<ReturnType<typeof createServer>> | null = null;
let sharedLexiconMod: { module: any; renderer: any } | null = null;
async function renderLexiconSsr(props: Record<string, unknown>): Promise<string> {
  if (!sharedLexiconServer) {
    const stubPath = path.join('/tmp', 'sinosphere-char-lexicon-app-state-stub.ts');
    fs.writeFileSync(stubPath, 'export function getAppState(){ return { openCharModal() {} }; }');
    sharedLexiconServer = await createServer({ configFile: false, plugins: [svelte({ configFile: false })], resolve: { alias: [{ find: /^\$lib\/state\/appState\.svelte$/, replacement: stubPath }, { find: '$lib', replacement: path.join(ROOT, 'src/lib') }] }, server: { middlewareMode: true, hmr: false }, appType: 'custom' });
    const [module, renderer] = await Promise.all([sharedLexiconServer.ssrLoadModule('/src/lib/components/CharLexiconSection.svelte'), sharedLexiconServer.ssrLoadModule('svelte/server')]);
    sharedLexiconMod = { module, renderer };
  }
  return String(sharedLexiconMod!.renderer.render(sharedLexiconMod!.module.default, { props }).body);
}
afterAll(async () => {
  if (sharedLexiconServer) {
    await sharedLexiconServer.close();
    sharedLexiconServer = null;
    sharedLexiconMod = null;
  }
});

describe('sharded async lexicon and SSR output', () => {
  const glyph = (char: string, scriptType = 'hanzi_shared'): GlyphMeta => ({
    id: `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`, char, scriptType,
    meaning: 'test meaning', reading: '', strokes: 1, group: 'core',
  } as unknown as GlyphMeta);
  const phraseRegion = { meaning: 'test', phrases: [{ text: '愛情', reading: 'ài qíng', gloss: 'love' }], sentence: { text: '愛能改變生活。', reading: 'ài néng gǎi biàn shēng huó', gloss: 'Love can change life.' } };
  const bucketFor = (data: Record<string, unknown>) => ({ get: vi.fn(async (key: string) => data[key] === undefined ? null : ({ json: async () => data[key] })) }) as unknown as R2Bucket;

  it('renders phrase, sentence, and clickable links in server HTML', async () => {
    const entry = { def: { en: 'love', 'zh-TW': '愛', 'zh-HK': '愛', 'zh-CN': '爱', ja: '愛', ko: '사랑' }, regions: { tw: phraseRegion }, links: [{ char: '爱', relation: 'simplified' as const }] };
    const html = await renderLexiconSsr({ lang: 'en', dict: { charLexiconTitle: 'Lexicon', lexiconRelatedForms: 'Related forms', lexiconLinkSimplified: 'Simplified', charCommonPhrases: 'Common phrases', region_tw: 'Taiwan' }, glyphMeta: glyph('愛'), lexicon: entry });
    expect(html).toContain('lexicon-card');
    expect(html).toContain('lexicon-phrase-card');
    expect(html).toContain('lexicon-sentence-block');
    expect(html).toContain('Simplified');
    expect(html).toContain('愛');
  });

  it('converts Pinyin to Zhuyin, aligns syllables to Hanzi, and enforces native locale phonetics with zero English leaks', async () => {
    // 1. Unit tests for zhuyin.ts
    expect(pinyinSyllableToZhuyin('bà')).toBe('ㄅㄚˋ');
    expect(pinyinSyllableToZhuyin('ba')).toBe('˙ㄅㄚ');
    expect(pinyinSyllableToZhuyin('ba5')).toBe('˙ㄅㄚ');
    expect(pinyinSyllableToZhuyin('lǎo')).toBe('ㄌㄠˇ');
    expect(pinyinSyllableToZhuyin('nǚ')).toBe('ㄋㄩˇ');
    expect(pinyinSyllableToZhuyin('lüè')).toBe('ㄌㄩㄝˋ');
    expect(pinyinSyllableToZhuyin('qù')).toBe('ㄑㄩˋ');
    expect(pinyinSyllableToZhuyin('zhī')).toBe('ㄓ');
    expect(pinyinSyllableToZhuyin('yī')).toBe('ㄧ');
    expect(pinyinSyllableToZhuyin('yuán')).toBe('ㄩㄢˊ');
    expect(segmentPinyinWord('bàba')).toEqual(['bà', 'ba']);
    expect(segmentPinyinWord('chéngshì')).toEqual(['chéng', 'shì']);
    expect(segmentPinyinWord("Xī'ān")).toEqual(['Xī', 'ān']);
    expect(pinyinToZhuyin('bà ba · ㄅㄚˋ ˙ㄅㄚ')).toBe('ㄅㄚˋ ˙ㄅㄚ');
    expect(pinyinToZhuyin('xíng / háng')).toBe('ㄒㄧㄥˊ / ㄏㄤˊ');
    expect(pinyinToZhuyin('Nǐ bàba hǎo ma? Nǐ māma ne?')).toBe('ㄋㄧˇ ㄅㄚˋ ˙ㄅㄚ ㄏㄠˇ ˙ㄇㄚ ㄋㄧˇ ㄇㄚ ˙ㄇㄚ ˙ㄋㄜ');

    const alignedSentence = alignZhuyinToText('你爸爸好嗎？你媽媽呢？', 'Nǐ bàba hǎo ma? Nǐ māma ne?');
    expect(alignedSentence.aligned).not.toBeNull();
    expect(alignedSentence.aligned!.filter((t) => t.isHanzi).map((t) => t.zhuyin)).toEqual([
      'ㄋㄧˇ', 'ㄅㄚˋ', '˙ㄅㄚ', 'ㄏㄠˇ', '˙ㄇㄚ', 'ㄋㄧˇ', 'ㄇㄚ', '˙ㄇㄚ', '˙ㄋㄜ',
    ]);

    expect(isLikelyRawEnglish('crafty; artful')).toBe(true);
    expect(isLikelyRawEnglish('(maai4) crafty; artful')).toBe(true);
    expect(isLikelyRawEnglish('愛、喜愛、珍惜')).toBe(false);
    expect(formatReadingForLocale('あいじょう (aijō)', 'jp', 'ja')).toBe('あいじょう');
    expect(formatReadingForLocale('Asa okite, atsui ocha o nomimashita.', 'jp', 'ja')).toBe('');
    expect(formatReadingForLocale('aejeong', 'kr', 'ko')).toBe('');
    expect(formatReadingForLocale('bà ba · ㄅㄚˋ ˙ㄅㄚ', 'tw', 'zh-TW')).toBe('ㄅㄚˋ ˙ㄅㄚ');
    expect(formatRegionMeaningForLocale('(bà) father, papa', 'tw', 'zh-TW')).toBe('ㄅㄚˋ');
    expect(formatRegionMeaningForLocale('(maai4) crafty; artful', 'hk', 'zh-HK')).toBe('maai4');
    expect(formatRegionMeaningForLocale('(bà · ㄅㄚˋ) 稱謂。子女對父親的稱呼。', 'tw', 'zh-TW')).toBe('(ㄅㄚˋ) 稱謂。子女對父親的稱呼。');
    expect(formatRegionMeaningForLocale('(mái · ㄇㄞˊ) 【集韻】莫佳切，音䁲。意黠也。', 'tw', 'zh-TW')).toBe('(ㄇㄞˊ) 【集韻】莫佳切，音䁲。意黠也。');
    expect(formatRegionMeaningForLocale('crafty; artful', 'hk', 'zh-TW')).toBe('');

    // 2. R2 shard for 爸 (English-only def.en, mixed Pinyin+Zhuyin phrases, compound Pinyin sentence)
    const baShard = {
      def: { en: 'father, papa' },
      regions: {
        tw: {
          meaning: '(bà) father, papa',
          phrases: [
            { text: '爸爸', reading: 'bà ba · ㄅㄚˋ ˙ㄅㄚ', gloss: '(coll.) father; dad' },
            { text: '老爸', reading: 'lǎo bà · ㄌㄠˇ ㄅㄚˋ', gloss: 'father; dad' },
          ],
          sentence: { text: '你爸爸好嗎？你媽媽呢？', reading: 'Nǐ bàba hǎo ma? Nǐ māma ne?', gloss: 'How is your father? And your mom?' },
        },
        hk: {
          meaning: '(baa1) father, papa',
          phrases: [{ text: '爸爸', reading: 'baa1 baa1', gloss: '(coll.) father; dad' }],
          sentence: { text: '佢細個嗰陣爸爸好縱佢。', reading: 'keoi5 sai3 go3 go2 zan6 baa1 baa1 hou2 zung3 keoi5.', gloss: 'As a child, dad spoiled them.' },
        },
        cn: {
          meaning: '(bà) father, papa',
          phrases: [{ text: '爸爸', reading: 'bà ba', gloss: '(coll.) father; dad' }],
          sentence: { text: '你爸爸好吗？', reading: 'Nǐ bàba hǎo ma?', gloss: 'How is your father?' },
        },
      },
    };
    const baMeta = resolveGlyphParam('爸')!;
    const baEntry = await getCharLexiconAsync('爸', baMeta, getRegionalReadings(baMeta), bucketFor({ 'lexicon/v1/0072.json': { '爸': baShard } }));
    expect(baEntry).not.toBeNull();
    expect(baEntry!.def.en).toBe('father, papa');
    expect(baEntry!.def['zh-TW']).toContain('ㄅㄚˋ');
    expect(baEntry!.def['zh-TW']).not.toContain('father');
    expect(baEntry!.def['zh-HK']).toContain('baa1');
    expect(baEntry!.def['zh-HK']).not.toContain('father');

    // zh-TW SSR on 爸: inline Zhuyin beside chars, ZERO Pinyin, ZERO English
    const twHtml = await renderLexiconSsr({
      lang: 'zh-TW',
      dict: { charLexiconTitle: '字義與用法', charCommonPhrases: '常見詞語', charExampleSentence: '例句', region_tw: '臺灣', region_hk: '香港', region_cn: '中國', playPronounceChar: '朗讀發音', playInspectChar: '查看字形詳情' },
      glyphMeta: baMeta,
      lexicon: baEntry,
    });
    expect(twHtml).toContain('id="lexicon-panel-tw"');
    expect(twHtml).toContain('lexicon-char-zhuyin-pair');
    expect(twHtml).toContain('zhuyin-ruby');
    expect(twHtml).toContain('ㄅ');
    expect(twHtml).not.toContain('bà ba');
    expect(twHtml).not.toContain('Nǐ bàba');
    expect(twHtml).not.toContain('father');
    expect(twHtml).not.toContain('How is your father');
    expect(twHtml).not.toContain('lexicon-phrase-gloss');
    expect(twHtml).not.toContain('lexicon-sentence-gloss');
    expect(twHtml).not.toContain('lexicon-def-sub');

    // zh-HK SSR on 爸: defaults to HK tab, Jyutping only, ZERO Pinyin, ZERO English
    const hkHtml = await renderLexiconSsr({
      lang: 'zh-HK',
      dict: { charLexiconTitle: '字義與用法', charCommonPhrases: '常見詞語', charExampleSentence: '例句', region_tw: '臺灣', region_hk: '香港', region_cn: '中國', playPronounceChar: '朗讀發音', playInspectChar: '查看字形詳情' },
      glyphMeta: baMeta,
      lexicon: baEntry,
    });
    expect(hkHtml).toContain('id="lexicon-panel-hk"');
    expect(hkHtml).toContain('baa1 baa1');
    expect(hkHtml).not.toContain('father');
    expect(hkHtml).not.toContain('bà ba');
    expect(hkHtml).not.toContain('spoiled');

    // ja SSR on 愛: Kana only, ZERO (aijō) romaji, ZERO English
    const aiCurated = getCharLexicon('愛')!;
    const jaHtml = await renderLexiconSsr({
      lang: 'ja',
      dict: { charLexiconTitle: '意味と用例', charCommonPhrases: 'よく使う言葉', charExampleSentence: '例文', region_jp: '日本', playPronounceChar: '発音を聞く', playInspectChar: '字形を見る' },
      glyphMeta: glyph('愛'),
      lexicon: aiCurated,
    });
    expect(jaHtml).toContain('id="lexicon-panel-jp"');
    expect(jaHtml).toContain('あいじょう');
    expect(jaHtml).not.toContain('aijō');
    expect(jaHtml).not.toContain('Ai o komete');
    expect(jaHtml).not.toContain('affection');

    // ko SSR on 花 (flagged across all 5 regions including kr): Hangul only, ZERO romaji, ZERO English
    const huaCurated = getCharLexicon('花')!;
    const koHtml = await renderLexiconSsr({
      lang: 'ko',
      dict: { charLexiconTitle: '뜻과 용례', charCommonPhrases: '자주 쓰이는 표현', charExampleSentence: '예문', region_cn: '중국', region_jp: '일본', region_kr: '한국', region_tw: '대만', region_hk: '홍콩', playPronounceChar: '발음 듣기', playInspectChar: '글자 정보 보기' },
      glyphMeta: resolveGlyphParam('花')!,
      lexicon: huaCurated,
    });
    expect(koHtml).toContain('id="lexicon-panel-kr"');
    expect(koHtml).not.toContain('hwabyeong');
    expect(koHtml).not.toContain('flower');

    // 3. Rare char 㜥 (U+3725) with English-only R2 shard and no phrases/sentences
    const rareChar = '㜥';
    const rareMeta = resolveGlyphParam(rareChar)!;
    const rareBucket = bucketFor({
      'lexicon/v1/0037.json': {
        '㜥': {
          def: { en: 'crafty; artful' },
          regions: { hk: { meaning: '(maai4) crafty; artful', phrases: [] } },
        },
      },
    });
    const rareEntry = await getCharLexiconAsync(rareChar, rareMeta, getRegionalReadings(rareMeta), rareBucket);
    expect(rareEntry).not.toBeNull();
    expect(rareEntry!.def.en).toBe('crafty; artful');
    for (const l of ['zh-TW', 'zh-HK', 'zh-CN', 'ja', 'ko'] as const) {
      expect(rareEntry!.def[l]).not.toMatch(/crafty|artful/i);
    }
    const rareTwHtml = await renderLexiconSsr({
      lang: 'zh-TW',
      dict: { charLexiconTitle: '字義與用法', region_hk: '香港', lexiconRareNoUsage: '罕用字或古字，現代日常用語中較少見常見詞語與例句。' },
      glyphMeta: rareMeta,
      lexicon: rareEntry,
    });
    expect(rareTwHtml).not.toMatch(/crafty|artful/i);
    expect(rareTwHtml).toContain('罕用字或古字');
    expect(rareTwHtml).toContain('lexicon-rare-note');
  });

  it('uses exact R2 shard keys and caches shard misses/hits in the isolate', async () => {
    const a = glyph('愛');
    const aBucket = bucketFor({ 'lexicon/v1/0061.json': { '愛': { def: { en: 'deep affection' }, regions: { tw: phraseRegion, cn: phraseRegion }, links: [{ char: '爱', relation: 'simplified' }] }, '爱': { def: { en: 'love' }, regions: { jp: phraseRegion }, links: [{ char: '愛', relation: 'traditional' }] } } });
    const first = await getCharLexiconAsync('愛', a, [], aBucket);
    const second = await getCharLexiconAsync('愛', a, [], aBucket);
    expect(first?.def).toEqual(getCharLexicon('愛')!.def);
    expect(first?.links?.[0].char).toBe('爱');
    expect(second).toEqual(first);
    expect((aBucket.get as unknown as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);

    const rare = String.fromCodePoint(0x30ede);
    const rareBucket = bucketFor({});
    const missingFirst = await getCharLexiconAsync(rare, glyph(rare), [], rareBucket);
    const missingSecond = await getCharLexiconAsync(rare, glyph(rare), [], rareBucket);
    expect(missingFirst).not.toBeNull();
    expect(missingSecond).toEqual(missingFirst);
    expect((rareBucket.get as unknown as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith('lexicon/v1/030e.json');
    expect((rareBucket.get as unknown as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
  });

  it('preserves curated content while merging only missing R2 regions and links', async () => {
    const curated = getCharLexicon('愛')!;
    const extra = { char: '爱', relation: 'simplified' as const };
    const bucket = bucketFor({ 'lexicon/v1/0061.json': { '愛': { def: { en: 'overwritten' }, regions: { kr: phraseRegion }, links: [extra] } } });
    const result = await getCharLexiconAsync('愛', glyph('愛'), [], bucket);
    expect(result?.def).toEqual(curated.def);
    expect(result?.regions.tw).toEqual(curated.regions.tw);
    expect(result?.regions).toHaveProperty('cn');
    expect(result?.links).toEqual([extra]);
    expect(result?.links).toEqual([extra]);
  });

  it('enriches historical metadata with a modern form and falls back without R2', async () => {
    const sealChar = String.fromCodePoint(0x3d000);
    const meta = { ...glyph(sealChar, 'seal'), id: 'U+3D000' };
    const bucket = bucketFor({ 'meta/v1/3d000.json': { 'U+3D000': { meaning: 'A ceremonial vessel used in ancient ritual and bronze culture with an extended scholarly description (U+3D000)', reading: 'ding', sourceRef: 'U+1234 corpus', modernHanzi: '鼎' } } });
    const result = await getCharLexiconAsync(sealChar, meta, [], bucket);
    expect(result?.def.en).toContain('A ceremonial vessel');
    expect(result?.def.en).not.toContain('U+3D000');
    expect(result?.links).toContainEqual({ char: '鼎', relation: 'modern' });
    const fallbackChar = '亽';
    const fallbackMeta = resolveGlyphParam(fallbackChar)!;
    const fallback = await getCharLexiconAsync(fallbackChar, fallbackMeta, getRegionalReadings(fallbackMeta), null);
    expect(fallback).toEqual(getCharLexicon(fallbackChar, fallbackMeta, getRegionalReadings(fallbackMeta)));
  });

  it('defaults to a usage-bearing region while keeping explicit region choices', async () => {
    const entry = { def: { en: 'test' }, regions: { cn: { meaning: '', phrases: [] }, jp: phraseRegion } };
    const html = await renderLexiconSsr({ lang: 'zh-CN', dict: {}, glyphMeta: glyph('漢'), lexicon: entry });
    expect(html).toContain('id="lexicon-panel-jp"');
    const explicit = await renderLexiconSsr({ lang: 'zh-CN', dict: {}, glyphMeta: glyph('漢'), lexicon: entry, selectedRegion: 'cn' });
    expect(explicit).toContain('id="lexicon-panel-cn"');
  });

  it('enforces canonical CN -> JP -> KR -> TW -> HK order across LANGUAGES, ALL_REGIONS, REGION_FLAGS, and SSR tabs (#3813)', async () => {
    const expectedLangs = ['en', 'zh-CN', 'ja', 'ko', 'zh-TW', 'zh-HK'];
    expect(CLIENT_LANGUAGES.map((l) => l.code)).toEqual(expectedLangs);
    expect(SERVER_LANGUAGES.map((l) => l.code)).toEqual(expectedLangs);
    expect(ALL_REGIONS).toEqual(['cn', 'jp', 'kr', 'tw', 'hk']);
    expect(REGION_FLAGS).toEqual([
      ['🇨🇳', 'cn'],
      ['🇯🇵', 'jp'],
      ['🇰🇷', 'kr'],
      ['🇹🇼', 'tw'],
      ['🇭🇰', 'hk'],
    ]);

    const huaMeta = resolveGlyphParam('花')!;
    const huaLex = getCharLexicon('花', huaMeta, getRegionalReadings(huaMeta))!;
    const twHtml = await renderLexiconSsr({
      lang: 'zh-TW',
      dict: { region_cn: '中國', region_jp: '日本', region_kr: '韓國', region_tw: '臺灣', region_hk: '香港' },
      glyphMeta: huaMeta,
      lexicon: huaLex,
    });
    const tabIds = Array.from(twHtml.matchAll(/id="lexicon-tab-(cn|jp|kr|tw|hk)"/g)).map((m) => m[1]);
    expect(tabIds).toEqual(['cn', 'jp', 'kr', 'tw', 'hk']);
    // Still auto-selects Taiwan tab when UI language is zh-TW
    expect(twHtml).toContain('id="lexicon-panel-tw"');
  });

  it('rejects Hokkien POJ/Jyutping/English gibberish and eliminates Pinyin leaks on Taiwan tab (#3810)', async () => {
    // Structural rejection of Hokkien POJ, Jyutping, Hanzi, and English prose
    expect(pinyinToZhuyinSyllables('Chit ê lâng si̍t-chāi bē-khuai-tit.')).toEqual([]);
    expect(pinyinToZhuyinSyllables('si̍t-chāi')).toEqual([]);
    expect(pinyinToZhuyinSyllables('bē-khuai-tit')).toEqual([]);
    expect(pinyinToZhuyinSyllables('[Announcement]')).toEqual([]);
    expect(pinyinToZhuyinSyllables('faa6 maai6')).toEqual([]);
    expect(pinyinToZhuyinSyllables('漢字 huā')).toEqual([]);
    expect(alignZhuyinToText('這個人實在袂佝得。', 'Chit ê lâng si̍t-chāi bē-khuai-tit.')).toEqual({
      aligned: null,
      fallbackZhuyin: '',
    });

    // Pure Zhuyin without Pinyin on Taiwan meaning & readings across locales
    expect(formatRegionMeaningForLocale('huā · ㄏㄨㄚ', 'tw', 'zh-TW')).toBe('ㄏㄨㄚ');
    expect(formatRegionMeaningForLocale('(huā · ㄏㄨㄚ) 花朵', 'tw', 'zh-TW')).toBe('(ㄏㄨㄚ) 花朵');
    expect(formatRegionMeaningForLocale('（huā · ㄏㄨㄚ）花朵', 'tw', 'zh-TW')).toBe('(ㄏㄨㄚ) 花朵');
    expect(formatReadingForLocale('huā yuán · ㄏㄨㄚ ㄩㄢˊ', 'tw', 'en')).toBe('ㄏㄨㄚ ㄩㄢˊ');

    // SSR on 花 Taiwan tab even under English UI shows vertical Zhuyin with ZERO Pinyin while keeping English gloss
    const huaMeta = resolveGlyphParam('花')!;
    const huaLex = getCharLexicon('花', huaMeta, getRegionalReadings(huaMeta))!;
    const enTwHtml = await renderLexiconSsr({
      lang: 'en',
      dict: { region_cn: 'China', region_jp: 'Japan', region_kr: 'Korea', region_tw: 'Taiwan', region_hk: 'Hong Kong' },
      glyphMeta: huaMeta,
      lexicon: huaLex,
      selectedRegion: 'tw',
    });
    expect(enTwHtml).toContain('id="lexicon-panel-tw"');
    expect(enTwHtml).toContain('zhuyin-ruby');
    expect(enTwHtml).not.toContain('huā yuán');
    expect(enTwHtml).not.toContain('Yángmíngshān');
    expect(enTwHtml).toContain('lexicon-phrase-gloss');
  });

  it('renders ZhuyinRuby with compact 3-symbol height data-len="3" and authentic asymmetric SVG 3rd-tone glyph (#3812)', async () => {
    const shuiMeta = resolveGlyphParam('水')!;
    const entry: CharLexiconEntry = {
      def: { en: 'water', 'zh-TW': '水', 'zh-HK': '水', 'zh-CN': '水', ja: '水', ko: '물' },
      regions: {
        tw: {
          meaning: '液體、河流。',
          phrases: [
            { text: '水溝', reading: 'shuǐ gōu · ㄕㄨㄟˇ ㄍㄡ', gloss: 'gutter' },
            { text: '爸爸', reading: 'bà ba · ㄅㄚˋ ˙ㄅㄚ', gloss: 'dad' },
          ],
          sentence: { text: '水溝裡的水很清澈。', reading: 'Shuǐgōu lǐ de shuǐ hěn qīngchè.', gloss: 'The water in the gutter is clear.' },
        },
      },
    };
    const html = await renderLexiconSsr({
      lang: 'zh-TW',
      dict: { region_tw: '臺灣' },
      glyphMeta: shuiMeta,
      lexicon: entry,
      selectedRegion: 'tw',
    });
    // 3-symbol stack (ㄕㄨㄟˇ) gets compact data-len="3" and custom asymmetric SVG 3rd-tone glyph (not raw 'ˇ' text!)
    expect(html).toContain('data-len="3"');
    expect(html).toContain('data-tone="3"');
    expect(html).toContain('zhuyin-tone-3');
    expect(html).toContain('M1.4 5.6 L4.6 9.6 L10.8 1.8');
    // 2-symbol stack (ㄍㄡ) gets data-len="2" and data-tone="1"
    expect(html).toContain('data-len="2"');
    expect(html).toContain('data-tone="1"');
    // Neutral tone (˙ㄅㄚ) gets crisp SVG dot above column
    expect(html).toContain('zhuyin-neutral-svg');
    // No raw Unicode caron U+02C7 rendered in tone mark
    expect(html).not.toContain('ˇ');
  });

  it('renders localized t[lang] translations on cross-region phrases & sentences without leaking English (#3811)', async () => {
    const huaMeta = resolveGlyphParam('花')!;
    const entry: CharLexiconEntry = {
      def: { en: 'flower', 'zh-TW': '花朵', 'zh-HK': '花朵', 'zh-CN': '花朵', ja: '花', ko: '꽃' },
      regions: {
        tw: {
          meaning: '花朵',
          phrases: [
            { text: '花園', reading: 'huā yuán', gloss: 'garden', t: { 'zh-TW': '花園', ja: '庭園' } },
          ],
          sentence: {
            text: '花園裡開滿了花。',
            reading: 'Huāyuán lǐ kāimǎn le huā.',
            gloss: 'The garden is full of flowers.',
            t: { 'zh-TW': '花園裡開滿了花。', ja: '庭に花がいっぱい咲いている。' },
          },
        },
        hk: {
          meaning: '花朵',
          phrases: [
            { text: '行花市', reading: 'haang4 faa1 si5', gloss: 'visit the flower market', t: { 'zh-TW': '逛花市', 'zh-CN': '逛花市' } },
            { text: '無翻譯詞', reading: 'mou4 faan1 jik6 ci4', gloss: 'untranslated English', t: { 'zh-TW': 'raw English fallback' } },
          ],
          sentence: {
            text: '過年我哋成家去行花市。',
            reading: 'Gwo3 nin4 ngo5 dei6 sing4 gaa1 heoi3 haang4 faa1 si5.',
            gloss: 'For New Year our whole family visits the flower market.',
            t: { 'zh-TW': '過年我們全家去逛花市。' },
          },
        },
        jp: {
          meaning: '花',
          phrases: [
            { text: '花見', reading: 'はなみ (hanami)', gloss: 'cherry blossom viewing', t: { 'zh-TW': '賞花' } },
          ],
          sentence: {
            text: '週末に家族でお花見をしました。',
            reading: 'Shūmatsu ni kazoku de ohanami o shimashita.',
            gloss: 'On the weekend I went cherry-blossom viewing with my family.',
            t: { 'zh-TW': '週末和家人去賞花了。' },
          },
        },
      },
    };

    // zh-TW viewing HK tab -> renders zh-TW translations, never English
    const twOnHk = await renderLexiconSsr({ lang: 'zh-TW', dict: { region_hk: '香港' }, glyphMeta: huaMeta, lexicon: entry, selectedRegion: 'hk' });
    expect(twOnHk).toContain('逛花市');
    expect(twOnHk).toContain('過年我們全家去逛花市。');
    expect(twOnHk).not.toContain('visit the flower market');
    expect(twOnHk).not.toContain('raw English fallback');

    // zh-TW viewing JP tab -> renders zh-TW translations
    const twOnJp = await renderLexiconSsr({ lang: 'zh-TW', dict: { region_jp: '日本' }, glyphMeta: huaMeta, lexicon: entry, selectedRegion: 'jp' });
    expect(twOnJp).toContain('賞花');
    expect(twOnJp).toContain('週末和家人去賞花了。');
    expect(twOnJp).not.toContain('cherry blossom viewing');

    // zh-TW viewing own TW tab -> suppresses redundant echo where t['zh-TW'] === text
    const twOnTw = await renderLexiconSsr({ lang: 'zh-TW', dict: { region_tw: '臺灣' }, glyphMeta: huaMeta, lexicon: entry, selectedRegion: 'tw' });
    expect(twOnTw).not.toContain('lexicon-phrase-gloss');
    expect(twOnTw).not.toContain('lexicon-sentence-gloss');

    // ja viewing TW tab -> renders ja translation symmetrically [R268]
    const jaOnTw = await renderLexiconSsr({ lang: 'ja', dict: { region_tw: '台湾' }, glyphMeta: huaMeta, lexicon: entry, selectedRegion: 'tw' });
    expect(jaOnTw).toContain('庭園');
    expect(jaOnTw).toContain('庭に花がいっぱい咲いている。');
  });

  it('guarantees strict parity between character country flags and Meaning & Usage tabs in canonical order (#3829 / R549)', async () => {
    // 1. 實 has 4 flags (🇯🇵🇰🇷🇹🇼🇭🇰), even if R2 shard only has tw + hk -> all 4 tabs appear in CN->JP->KR->TW->HK order
    const shiMeta = resolveGlyphParam('實')!;
    expect(deriveFlaggedRegions(shiMeta)).toEqual(['jp', 'kr', 'tw', 'hk']);
    const partialShardBucket = bucketFor({
      'lexicon/v1/005b.json': {
        '實': {
          def: { en: 'real, true, solid', 'zh-TW': '真實、實在', 'zh-HK': '真實、實在', 'zh-CN': '真实、实在', ja: '実・まこと', ko: '열매·실제' },
          regions: {
            tw: { meaning: '真實、實在。', phrases: [{ text: '實在', reading: 'shí zài · ㄕˊ ㄗㄞˋ', gloss: 'really' }] },
            hk: { meaning: '真實、實在。', phrases: [{ text: '實際', reading: 'sat6 zai3', gloss: 'actual' }] },
          },
        },
      },
    });
    const shiLex = await getCharLexiconAsync('實', shiMeta, getRegionalReadings(shiMeta), partialShardBucket);
    expect(shiLex).not.toBeNull();
    expect(Object.keys(shiLex!.regions)).toEqual(['jp', 'kr', 'tw', 'hk']);
    expect(shiLex!.regions.jp!.meaning).not.toMatch(/real, true, solid/i);
    expect(shiLex!.regions.kr!.meaning).not.toMatch(/real, true, solid/i);

    const shiHtml = await renderLexiconSsr({
      lang: 'zh-TW',
      dict: { region_jp: '日本', region_kr: '韓國', region_tw: '臺灣', region_hk: '香港' },
      glyphMeta: shiMeta,
      lexicon: shiLex,
    });
    const shiTabs = Array.from(shiHtml.matchAll(/id="lexicon-tab-(cn|jp|kr|tw|hk)"/g)).map((m) => m[1]);
    expect(shiTabs).toEqual(['jp', 'kr', 'tw', 'hk']);

    // 2. Curated character 們 (4 flags 🇯🇵🇰🇷🇹🇼🇭🇰, curated JSON only had tw+hk) backfills jp+kr to match its 4 flags
    const menMeta = resolveGlyphParam('們')!;
    const menLex = getCharLexicon('們', menMeta, getRegionalReadings(menMeta))!;
    expect(Object.keys(menLex.regions)).toEqual(deriveFlaggedRegions(menMeta));
    expect(Object.keys(menLex.regions)).toEqual(['jp', 'kr', 'tw', 'hk']);

    // 3. Curated character 愛 (3 flags 🇯🇵🇹🇼🇭🇰) exposes exact same 3 flagged tabs in canonical order
    const aiMeta = resolveGlyphParam('愛')!;
    const aiLex = getCharLexicon('愛', aiMeta, getRegionalReadings(aiMeta))!;
    expect(Object.keys(aiLex.regions)).toEqual(['jp', 'tw', 'hk']);
    const aiHtml = await renderLexiconSsr({
      lang: 'en',
      dict: { region_jp: 'Japan', region_tw: 'Taiwan', region_hk: 'Hong Kong' },
      glyphMeta: aiMeta,
      lexicon: aiLex,
    });
    const aiTabs = Array.from(aiHtml.matchAll(/id="lexicon-tab-(cn|jp|kr|tw|hk)"/g)).map((m) => m[1]);
    expect(aiTabs).toEqual(['jp', 'tw', 'hk']);
  });
});
