import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveGlyphParam } from '$lib/server/catalogQuery';
import {
  getCharLexicon,
  getCharLexiconCount,
  type CharLexiconEntry,
  type LexiconRegionId,
} from '$lib/server/charLexicon';
import { getRegionalReadings } from '$lib/server/regionalReadings';
import { getCharLexiconAsync } from '$lib/server/charLexicon';
vi.mock('$lib/state/appState.svelte', () => ({ getAppState: () => ({ openCharModal: vi.fn() }) }));
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import type { GlyphMeta } from '$lib/types';
import type { R2Bucket } from '$lib/server/api/d1Types';
import { speakRegionalText, stopPronunciationSpeech } from '$lib/utils/pronunciationAudio';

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

    expect(src).toContain('{#if activeEntry.sentence}');
    expect(src).toContain('{#if activeEntry.phrases.length > 0}');
    expect(src).toContain('matchesTargetChar');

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


async function renderLexiconSsr(props: Record<string, unknown>): Promise<string> {
  const stubPath = path.join('/tmp', 'sinosphere-char-lexicon-app-state-stub.ts');
  fs.writeFileSync(stubPath, 'export function getAppState(){ return { openCharModal() {} }; }');
  const server = await createServer({ configFile: false, plugins: [svelte({ configFile: false })], resolve: { alias: [{ find: /^\$lib\/state\/appState\.svelte$/, replacement: stubPath }, { find: '$lib', replacement: path.join(ROOT, 'src/lib') }] }, server: { middlewareMode: true }, appType: 'custom' });
  try {
    const [module, renderer] = await Promise.all([server.ssrLoadModule('/src/lib/components/CharLexiconSection.svelte'), server.ssrLoadModule('svelte/server')]);
    return String(renderer.render(module.default, { props }).body);
  } finally { await server.close(); }
}

describe('sharded async lexicon and SSR output', () => {
  const glyph = (char: string, scriptType = 'hanzi_shared'): GlyphMeta => ({
    id: `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`, char, scriptType,
    meaning: 'test meaning', reading: '', strokes: 1, group: 'core',
  } as unknown as GlyphMeta);
  const phraseRegion = { meaning: 'test', phrases: [{ text: '愛情', reading: 'ài qíng', gloss: 'love' }], sentence: { text: '愛能改變生活。', reading: 'ài néng gǎi biàn shēng huó', gloss: 'Love can change life.' } };
  const bucketFor = (data: Record<string, unknown>) => ({ get: vi.fn(async (key: string) => data[key] === undefined ? null : ({ json: async () => data[key] })) }) as unknown as R2Bucket;

  it('renders phrase, sentence, and clickable links in server HTML', async () => {
    const entry = { def: { en: 'love', 'zh-TW': '愛', 'zh-CN': '爱', ja: '愛', ko: '사랑' }, regions: { tw: phraseRegion }, links: [{ char: '爱', relation: 'simplified' as const }] };
    const html = await renderLexiconSsr({ lang: 'en', dict: { charLexiconTitle: 'Lexicon', lexiconRelatedForms: 'Related forms', lexiconLinkSimplified: 'Simplified', charCommonPhrases: 'Common phrases', region_tw: 'Taiwan' }, glyphMeta: glyph('愛'), lexicon: entry });
    expect(html).toContain('lexicon-card');
    expect(html).toContain('lexicon-phrase-card');
    expect(html).toContain('lexicon-sentence-block');
    expect(html).toContain('Simplified');
    expect(html).toContain('愛');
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
});
