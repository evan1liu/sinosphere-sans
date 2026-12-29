import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  bopomofoToSpeakable,
  buildTtsAudioUrl,
  hangulJamoToSpeakable,
  hepburnToHiragana,
  kanaToSpeakable,
  pickBestVoice,
  pinyinToMandarinChar,
  resetPronunciationAudioStateForTest,
  resolveSpeechTarget,
  romanizedKoreanToHangul,
  speakRegionalReading,
  speakRegionalText,
  stopPronunciationSpeech,
} from '$lib/utils/pronunciationAudio';
import {
  GET as ttsGet,
  _TTS_CACHE_MAX_AGE_SECONDS as TTS_CACHE_MAX_AGE_SECONDS,
  _normalizeTtsLang as normalizeTtsLang,
  _parseByteRange as parseByteRange,
  _sanitizeTtsText as sanitizeTtsText,
} from '../src/routes/api/tts/+server';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

describe('Regional pronunciation audio resolution & playback (#3050, #3570)', () => {
  afterEach(() => {
    resetPronunciationAudioStateForTest();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('resolves CN, TW, HK, JP, KR, shared CN/TW uiLang preference, and fallback targets', () => {
    expect(resolveSpeechTarget({ flags: '🇨🇳', reading: 'ài' }, '爱')).toEqual({
      lang: 'zh-CN', text: '爱', voiceLangPrefixes: ['zh-cn', 'zh-hans-cn', 'zh-hans', 'zh'],
    });
    expect(resolveSpeechTarget({ flags: '🇹🇼', reading: 'ài' }, '愛')).toEqual({
      lang: 'zh-TW', text: '愛', voiceLangPrefixes: ['zh-tw', 'zh-hant-tw', 'zh-hant'],
    });
    expect(resolveSpeechTarget({ flags: '🇭🇰', reading: 'oi3' }, '愛')).toEqual({
      lang: 'zh-HK', text: '愛', voiceLangPrefixes: ['zh-hk', 'yue-hk', 'yue', 'zh-hant-hk'],
    });
    expect(resolveSpeechTarget({ flags: '', reading: 'oi3' }, '愛', 'zh-HK')).toEqual({
      lang: 'zh-HK', text: '愛', voiceLangPrefixes: ['zh-hk', 'yue-hk', 'yue', 'zh-hant-hk'],
    });
    expect(resolveSpeechTarget({ flags: '🇹🇼🇭🇰', reading: 'ài' }, '愛', 'zh-HK').lang).toBe('zh-HK');
    expect(resolveSpeechTarget({ flags: '🇹🇼🇭🇰', reading: 'ài' }, '愛', 'zh-TW').lang).toBe('zh-TW');
    expect(resolveSpeechTarget({ flags: '🇨🇳🇹🇼', reading: 'shān' }, '山', 'en')).toEqual({
      lang: 'zh-CN', text: '山', voiceLangPrefixes: ['zh-cn', 'zh-tw', 'zh'],
    });
    expect(resolveSpeechTarget({ flags: '🇨🇳🇹🇼', reading: 'shān' }, '山', 'zh-TW')).toEqual({
      lang: 'zh-TW', text: '山', voiceLangPrefixes: ['zh-tw', 'zh-cn', 'zh'],
    });
    expect(resolveSpeechTarget({ flags: '🇯🇵', reading: 'やま / サン' }, '山')).toEqual({
      lang: 'ja-JP', text: 'やま', voiceLangPrefixes: ['ja-jp', 'ja'],
    });
    expect(resolveSpeechTarget({ flags: '🇯🇵', reading: 'san · やま' }, '山').text).toBe('やま');
    expect(resolveSpeechTarget({ flags: '🇯🇵', reading: 'san' }, '山')).toEqual({
      lang: 'ja-JP', text: 'さん', voiceLangPrefixes: ['ja-jp', 'ja'],
    });
    expect(resolveSpeechTarget({ flags: '🇯🇵', reading: '???' }, '山').text).toBe('山');
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: '산, 뫼' }, '山')).toEqual({
      lang: 'ko-KR', text: '산', voiceLangPrefixes: ['ko-kr', 'ko'],
    });
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'san' }, '山').text).toBe('산');
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: '???' }, '山').text).toBe('山');
    expect(resolveSpeechTarget({ flags: '', reading: 'shān' }, '山')).toEqual({
      lang: 'zh-CN', text: '山', voiceLangPrefixes: ['zh'],
    });
  });

  it('converts ALL Hangul Compatibility Jamo (U+3131..U+3163) and modern Hangul Jamo to speakable Korean syllables', () => {
    // Specific bug report case: /char/ㅄ (U+3144, reading 'bs')
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'bs' }, 'ㅄ')).toEqual({
      lang: 'ko-KR',
      text: '비읍 시옷',
      voiceLangPrefixes: ['ko-kr', 'ko'],
    });
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'g' }, 'ㄱ').text).toBe('기역');
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'kk' }, 'ㄲ').text).toBe('쌍기역');
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'gs' }, 'ㄳ').text).toBe('기역 시옷');
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'lg' }, 'ㄺ').text).toBe('리을 기역');
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'a' }, 'ㅏ').text).toBe('아');
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'ui' }, 'ㅢ').text).toBe('의');
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'i' }, 'ㅣ').text).toBe('이');

    // Modern Unicode Hangul Jamo (U+1100..U+11FF)
    expect(hangulJamoToSpeakable('\u1100')).toBe('기역');
    expect(hangulJamoToSpeakable('\u1161')).toBe('아');
    expect(hangulJamoToSpeakable('\u11B9')).toBe('비읍 시옷');

    // Exhaustive coverage: every Compatibility Jamo U+3131..U+3163 resolves to precomposed Hangul syllables
    for (let cp = 0x3131; cp <= 0x3163; cp += 1) {
      const ch = String.fromCodePoint(cp);
      const spoken = hangulJamoToSpeakable(ch);
      expect(spoken, `U+${cp.toString(16)}`).toBeTruthy();
      expect(spoken).toMatch(/^[\uAC00-\uD7A3 ]+$/);
    }
  });

  it('converts ALL Bopomofo (U+3105..U+312F), small Kana, Japanese symbols, and rare CJK Ext B-J to speakable text', () => {
    expect(resolveSpeechTarget({ flags: '🇹🇼', reading: 'b' }, 'ㄅ')).toEqual({
      lang: 'zh-TW',
      text: '波',
      voiceLangPrefixes: ['zh-tw', 'zh-hant-tw', 'zh-hant'],
    });
    expect(resolveSpeechTarget({ flags: '🇹🇼', reading: 'p' }, 'ㄆ').text).toBe('坡');
    expect(resolveSpeechTarget({ flags: '🇹🇼', reading: 'zh' }, 'ㄓ').text).toBe('知');
    expect(resolveSpeechTarget({ flags: '🇹🇼', reading: 'er' }, 'ㄦ').text).toBe('兒');

    // Exhaustive coverage: all 43 Bopomofo U+3105..U+312F map to BMP Hanzi
    for (let cp = 0x3105; cp <= 0x312f; cp += 1) {
      const spoken = bopomofoToSpeakable(String.fromCodePoint(cp));
      expect(spoken, `U+${cp.toString(16)}`).toMatch(/^[\u4E00-\u9FFF]$/);
    }

    // Small Kana & Japanese symbols that produce silence in TTS if spoken bare
    expect(resolveSpeechTarget({ flags: '🇯🇵', reading: 'tsu' }, 'っ').text).toBe('つ');
    expect(resolveSpeechTarget({ flags: '🇯🇵', reading: 'a' }, 'ぁ').text).toBe('あ');
    expect(resolveSpeechTarget({ flags: '🇯🇵', reading: 'ya' }, 'ゃ').text).toBe('や');
    expect(resolveSpeechTarget({ flags: '🇯🇵', reading: 'tsu' }, 'ッ').text).toBe('ツ');
    expect(resolveSpeechTarget({ flags: '🇯🇵', reading: 'chōonpu' }, 'ー').text).toBe('ちょうおんぷ');
    expect(resolveSpeechTarget({ flags: '🇨🇳🇯🇵🇹🇼🇭🇰', reading: 'noma' }, '々')).toEqual({
      lang: 'ja-JP',
      text: 'のま',
      voiceLangPrefixes: ['ja-jp', 'ja'],
    });
    expect(kanaToSpeakable('ㇰ')).toBe('ク');

    // Rare non-BMP CJK Extension B-J fallback via tone-aware Pinyin -> BMP homophone
    expect(resolveSpeechTarget({ flags: '🇨🇳🇹🇼', reading: 'hē' }, '𠀀', 'zh-TW')).toEqual({
      lang: 'zh-TW',
      text: '喝',
      voiceLangPrefixes: ['zh-tw', 'zh-cn', 'zh'],
    });
    expect(resolveSpeechTarget({ flags: '🇨🇳🇹🇼', reading: 'biáng' }, '𰻞').text).toBe('比昂');
    expect(pinyinToMandarinChar('zǒu')).toBe('走');
    // Normal BMP characters keep their original glyph untouched
    expect(resolveSpeechTarget({ flags: '🇨🇳🇹🇼', reading: 'zǒu' }, '走').text).toBe('走');
  });

  it('converts romanized Korean (RR) and Japanese (Hepburn) readings to Hangul/Hiragana while preserving raw Hangul/kana chars', () => {
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'ja' }, '字').text).toBe('자');
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'gu' }, '口').text).toBe('구');
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'ae' }, '愛').text).toBe('애');
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'eom' }, '嚴').text).toBe('엄');
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'han' }, '韓').text).toBe('한');
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'gyeong' }, '京').text).toBe('경');
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'ui' }, '義').text).toBe('의');
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'won' }, '元').text).toBe('원');
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'weon' }, '元').text).toBe('원');
    expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'eom' }, '엄').text).toBe('엄');
    expect(romanizedKoreanToHangul('bad-token!')).toBeNull();

    expect(resolveSpeechTarget({ flags: '🇯🇵', reading: 'ai / mederu' }, '愛').text).toBe('あい');
    expect(resolveSpeechTarget({ flags: '🇯🇵', reading: 'ji / aza' }, '字').text).toBe('じ');
    expect(resolveSpeechTarget({ flags: '🇯🇵', reading: 'kou / kuchi' }, '口').text).toBe('こう');
    expect(resolveSpeechTarget({ flags: '🇯🇵', reading: 'shitsu' }, '室').text).toBe('しつ');
    expect(resolveSpeechTarget({ flags: '🇯🇵', reading: 'ryoku' }, '力').text).toBe('りょく');
    expect(resolveSpeechTarget({ flags: '🇯🇵', reading: 'n' }, 'ん').text).toBe('ん');
    expect(resolveSpeechTarget({ flags: '🇯🇵', reading: 'n' }, '无').text).toBe('ん');
    expect(resolveSpeechTarget({ flags: '🇯🇵', reading: 'kka' }, '課').text).toBe('っか');
    expect(resolveSpeechTarget({ flags: '🇯🇵', reading: 'a' }, 'あ').text).toBe('あ');
    expect(resolveSpeechTarget({ flags: '🇯🇵', reading: 'ka' }, 'カ').text).toBe('カ');
    expect(hepburnToHiragana('akk')).toBeNull();
    expect(hepburnToHiragana('xyz')).toBeNull();
  });

  it('picks best voice by normalized prefix order, skipping Apple Eloquence novelty voices in favor of natural voices', () => {
    expect(pickBestVoice([], ['zh-hk'])).toBeNull();
    expect(pickBestVoice([makeVoice('en-US')], ['ja-jp', 'ja'])).toBeNull();

    const eddyTw = makeVoice('zh-TW', { name: 'Eddy (Chinese (Taiwan))', voiceURI: 'com.apple.eloquence.zh-TW.Eddy', localService: true });
    const floTw = makeVoice('zh-TW', { name: 'Flo (Chinese (Taiwan))', voiceURI: 'com.apple.eloquence.zh-TW.Flo', localService: true });
    const meijiaTw = makeVoice('zh-TW', { name: 'Meijia', voiceURI: 'com.apple.voice.compact.zh-TW.Meijia', localService: true });
    const tingtingCn = makeVoice('zh-CN', { name: 'Tingting', voiceURI: 'com.apple.voice.compact.zh-CN.Tingting', localService: true });
    expect(pickBestVoice([eddyTw, floTw, meijiaTw, tingtingCn], ['zh-tw', 'zh-cn', 'zh'])).toBe(meijiaTw);

    const eddyCn = makeVoice('zh-CN', { name: 'Eddy (Chinese (China mainland))', localService: true });
    expect(pickBestVoice([eddyCn, tingtingCn], ['zh-cn', 'zh-hans-cn', 'zh'])).toBe(tingtingCn);

    const eddyJp = makeVoice('ja-JP', { name: 'Eddy (Japanese (Japan))', localService: true });
    const shelleyJp = makeVoice('ja-JP', { name: 'Shelley (Japanese (Japan))', localService: true });
    const kyokoJp = makeVoice('ja-JP', { name: 'Kyoko', voiceURI: 'com.apple.voice.compact.ja-JP.Kyoko', localService: true });
    expect(pickBestVoice([eddyJp, shelleyJp, kyokoJp], ['ja-jp', 'ja'])).toBe(kyokoJp);

    const grandmaKr = makeVoice('ko-KR', { name: 'Grandma (Korean (South Korea))', localService: true });
    const yunaKr = makeVoice('ko-KR', { name: 'Yuna', voiceURI: 'com.apple.voice.compact.ko-KR.Yuna', localService: true });
    expect(pickBestVoice([grandmaKr, yunaKr], ['ko-kr', 'ko'])).toBe(yunaKr);

    const eddyHk = makeVoice('zh-HK', { name: 'Eddy (Chinese (Hong Kong))', localService: true });
    const googleHk = makeVoice('zh-HK', { name: 'Google 粤語（香港）', localService: false });
    expect(pickBestVoice([eddyHk, googleHk], ['zh-hk', 'yue-hk', 'yue'])).toBe(googleHk);

    const hkCompact = makeVoice('zh_HK', { name: 'Sinji (Compact)', voiceURI: 'com.apple.voice.compact.zh-HK.Sinji', localService: true });
    const hkFull = makeVoice('zh-HK', { name: 'Sinji', voiceURI: 'com.apple.voice.enhanced.zh-HK.Sinji', localService: true });
    const hkRemote = makeVoice('zh-HK', { name: 'Google HK', localService: false });
    expect(pickBestVoice([hkRemote, hkCompact, hkFull], ['zh-hk', 'yue-hk'])).toBe(hkFull);

    const yueVoice = makeVoice('yue-HK', { name: 'Cantonese', localService: true });
    expect(pickBestVoice([tingtingCn, yueVoice], ['zh-hk', 'yue-hk', 'yue'])).toBe(yueVoice);
  });

  it('guards speechSynthesis.cancel() on idle Safari/WebKit browsers, resumes paused synth, and caches voiceschanged', () => {
    expect(speakRegionalReading({ flags: '🇭🇰', reading: 'oi3' }, '愛')).toBe(false);

    const spoken: Array<{ text: string; lang: string; rate: number; voice: SpeechSynthesisVoice | null }> = [];
    const cancel = vi.fn();
    const resume = vi.fn();
    let speaking = false;
    let pending = false;
    let paused = true;
    let voicesList: SpeechSynthesisVoice[] = [];
    const listeners: Record<string, Array<() => void>> = {};
    const krVoice = makeVoice('ko-KR', { name: 'Yuna' });

    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    vi.stubGlobal('window', {
      speechSynthesis: {
        get speaking() { return speaking; },
        get pending() { return pending; },
        get paused() { return paused; },
        cancel,
        resume,
        getVoices: () => voicesList,
        addEventListener: (ev: string, fn: () => void) => {
          (listeners[ev] ||= []).push(fn);
        },
        speak: (u: FakeUtterance) => {
          spoken.push({ text: u.text, lang: u.lang, rate: u.rate, voice: u.voice });
          u.onstart?.();
          u.onend?.();
        },
      },
    });

    const onStart = vi.fn();
    const onEnd = vi.fn();
    // Idle browser (speaking=false, pending=false): MUST NOT call cancel() before speak()!
    expect(speakRegionalReading({ flags: '🇰🇷', reading: 'bs' }, 'ㅄ', 'en', { onStart, onEnd })).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(0);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(spoken[0]).toEqual({ text: '비읍 시옷', lang: 'ko-KR', rate: 0.9, voice: null });
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(1);

    // Simulate Safari/Chrome firing voiceschanged after initial empty getVoices()
    voicesList = [krVoice];
    for (const fn of listeners.voiceschanged || []) fn();

    // When speaking=true, cancel() MUST be invoked before speaking the next item
    speaking = true;
    paused = false;
    expect(speakRegionalText('kr', 'ㅄ')).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(spoken[1]).toEqual({ text: '비읍 시옷', lang: 'ko-KR', rate: 0.9, voice: krVoice });
  });

  it('plays /api/tts via a single gesture-unlocked HTMLAudioElement and falls back to speechSynthesis on error', async () => {
    const createdAudios: FakeAudio[] = [];
    class FakeAudio {
      src = '';
      preload = '';
      currentTime = 0;
      duration = 1.2;
      onplaying: (() => void) | null = null;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onloadedmetadata: (() => void) | null = null;
      play = vi.fn(() => Promise.resolve());
      pause = vi.fn();
      constructor() {
        createdAudios.push(this);
      }
    }

    const spokenFallback: Array<{ text: string; lang: string }> = [];
    vi.stubGlobal('Audio', FakeAudio);
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    vi.stubGlobal('window', {
      speechSynthesis: {
        speaking: false,
        pending: false,
        paused: false,
        cancel: vi.fn(),
        getVoices: () => [makeVoice('ko-KR', { name: 'Yuna' })],
        speak: (u: FakeUtterance) => {
          spokenFallback.push({ text: u.text, lang: u.lang });
          u.onstart?.();
          u.onend?.();
        },
      },
    });

    const onStart1 = vi.fn();
    const onEnd1 = vi.fn();
    expect(speakRegionalReading({ flags: '🇰🇷', reading: 'bs' }, 'ㅄ', 'en', { onStart: onStart1, onEnd: onEnd1 })).toBe(true);
    expect(createdAudios).toHaveLength(1);
    expect(createdAudios[0].src).toBe(buildTtsAudioUrl('ko-KR', '비읍 시옷'));
    expect(createdAudios[0].play).toHaveBeenCalledTimes(1);
    createdAudios[0].onplaying?.();
    createdAudios[0].onended?.();
    expect(onStart1).toHaveBeenCalledTimes(1);
    expect(onEnd1).toHaveBeenCalledTimes(1);

    // Second click MUST reuse the exact same Audio instance (preserves iPadOS Safari gesture unlock)
    expect(speakRegionalText('hk', '唔早啦，我走先！')).toBe(true);
    expect(createdAudios).toHaveLength(1);
    expect(createdAudios[0].src).toBe(`/api/tts?lang=zh-HK&text=${encodeURIComponent('唔早啦，我走先！')}`);
    expect(createdAudios[0].play).toHaveBeenCalledTimes(2);

    // Simulate /api/tts network/502 error -> automatically falls back to speechSynthesis!
    const onStartErr = vi.fn();
    const onEndErr = vi.fn();
    expect(speakRegionalReading({ flags: '🇰🇷', reading: 'bs' }, 'ㅄ', 'en', { onStart: onStartErr, onEnd: onEndErr })).toBe(true);
    createdAudios[0].onerror?.();
    expect(spokenFallback).toEqual([{ text: '비읍 시옷', lang: 'ko-KR' }]);
    expect(onStartErr).toHaveBeenCalledTimes(1);
    expect(onEndErr).toHaveBeenCalledTimes(1);

    // During brief cooldown after server failure, next click goes straight to speechSynthesis synchronously
    expect(speakRegionalReading({ flags: '🇹🇼', reading: 'b' }, 'ㄅ')).toBe(true);
    expect(spokenFallback.at(-1)).toEqual({ text: '波', lang: 'zh-TW' });
  });

  it('validates, sanitizes, edge-caches, and serves HTTP Range requests on /api/tts', async () => {
    expect(normalizeTtsLang('zh-HK')).toBe('yue');
    expect(normalizeTtsLang('zh-Hant-HK')).toBe('yue');
    expect(normalizeTtsLang('hk')).toBe('yue');
    expect(normalizeTtsLang('yue-HK')).toBe('yue');
    expect(normalizeTtsLang('zh-TW')).toBe('zh-TW');
    expect(normalizeTtsLang('zh-CN')).toBe('zh-CN');
    expect(normalizeTtsLang('ja-JP')).toBe('ja');
    expect(normalizeTtsLang('ko-KR')).toBe('ko');
    expect(normalizeTtsLang('en-US')).toBeNull();
    expect(sanitizeTtsText('  비읍\u0000  시옷 \n ')).toBe('비읍 시옷');
    expect(parseByteRange('bytes=0-1', 256)).toEqual({ start: 0, end: 1 });
    expect(parseByteRange('bytes=200-', 256)).toEqual({ start: 200, end: 255 });
    expect(parseByteRange('bytes=-10', 256)).toEqual({ start: 246, end: 255 });
    expect(parseByteRange('bytes=999-1000', 256)).toBe('unsatisfiable');

    const fakeMp3 = new Uint8Array(512);
    fakeMp3[0] = 0xff;
    fakeMp3[1] = 0xf3;
    for (let i = 2; i < fakeMp3.length; i += 1) fakeMp3[i] = i & 0xff;

    const cacheStore = new Map<string, Response>();
    const fakeCache = {
      match: vi.fn(async (req: Request) => cacheStore.get(req.url)?.clone()),
      put: vi.fn(async (req: Request, res: Response) => {
        cacheStore.set(req.url, res.clone());
      }),
    };
    vi.stubGlobal('caches', { default: fakeCache });

    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response(fakeMp3, {
      status: 200,
      headers: { 'Content-Type': 'audio/mpeg' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    const waitUntilCalls: Promise<unknown>[] = [];
    const callGet = (qs: string, headers: Record<string, string> = {}) =>
      ttsGet({
        url: new URL(`https://sinosphere-sans.com/api/tts?${qs}`),
        request: new Request(`https://sinosphere-sans.com/api/tts?${qs}`, { headers }),
        platform: { context: { waitUntil: (p: Promise<unknown>) => waitUntilCalls.push(p) } },
      } as unknown as Parameters<typeof ttsGet>[0]);

    // Validation rejects bad lang, missing text, and oversized text
    expect((await callGet('lang=en&text=hello')).status).toBe(400);
    expect((await callGet('lang=ko&text=%20%20')).status).toBe(400);
    expect((await callGet(`lang=ko&text=${encodeURIComponent('가'.repeat(201))}`)).status).toBe(400);

    // HK Cantonese request maps to upstream tl=yue and caches for 30 days
    const missRes = await callGet(`lang=zh-HK&text=${encodeURIComponent('走先')}`);
    expect(missRes.status).toBe(200);
    expect(missRes.headers.get('content-type')).toBe('audio/mpeg');
    expect(missRes.headers.get('x-cache')).toBe('MISS');
    expect(missRes.headers.get('cache-control')).toBe(`public, max-age=${TTS_CACHE_MAX_AGE_SECONDS}, immutable`);
    expect(missRes.headers.get('accept-ranges')).toBe('bytes');
    expect((await missRes.arrayBuffer()).byteLength).toBe(512);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('tl=yue');
    await Promise.all(waitUntilCalls);
    expect(fakeCache.put).toHaveBeenCalledTimes(1);

    // Second request (even using alias lang=hk) hits Edge Cache and supports iPadOS Safari Range: bytes=0-1
    const rangeRes = await callGet(`lang=hk&text=${encodeURIComponent('走先')}`, { Range: 'bytes=0-1' });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('x-cache')).toBe('HIT');
    expect(rangeRes.headers.get('content-range')).toBe('bytes 0-1/512');
    expect(rangeRes.headers.get('content-length')).toBe('2');
    expect(new Uint8Array(await rangeRes.arrayBuffer())).toEqual(new Uint8Array([0xff, 0xf3]));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Upstream returning HTML/non-audio fails over to gtx client, then returns 502 no-store without caching
    fetchMock.mockResolvedValue(new Response('<html>captcha</html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    }));
    const errRes = await callGet(`lang=ko&text=${encodeURIComponent('비읍 시옷')}`);
    expect(errRes.status).toBe(502);
    expect(errRes.headers.get('cache-control')).toBe('no-store');
    expect(fetchMock).toHaveBeenCalledTimes(3); // 1 prior + 2 retries (tw-ob, gtx)
  });

  it('compiles CharDetailPanel.svelte, SessionDrawPad.svelte, and Icon.svelte with zero Svelte warnings and wires clickable reading chips', () => {
    for (const rel of [
      'src/lib/components/CharDetailPanel.svelte',
      'src/lib/components/CharDetailReadingsBar.svelte',
      'src/lib/components/SessionDrawPad.svelte',
      'src/lib/components/Icon.svelte',
    ]) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      for (const target of ['server', 'client'] as const) {
        const out = compile(src, { filename: rel, generate: target });
        expect(out.warnings, `${rel} (${target})`).toEqual([]);
      }
    }
    const detailSrc = [
      'src/lib/components/CharDetailPanel.svelte',
      'src/lib/components/CharDetailReadingsBar.svelte',
    ].map((rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')).join('\n');
    expect(detailSrc).toContain('regional-reading-chip regional-reading-btn');
    expect(detailSrc).toContain('handleSpeakReading(item, idx)');
    expect(detailSrc).toContain('<Icon name="volume-2"');
    expect(detailSrc).toContain('stopPronunciationSpeech()');
    const hooksSrc = fs.readFileSync(path.join(ROOT, 'src/hooks.server.ts'), 'utf8');
    expect(hooksSrc).toMatch(/LOCAL_API_PATHS[\s\S]*'\/api\/tts'/);
    // Regression guard: Svelte 5 $effect must track primitive glyphId, not glyphMeta.id on an object ref
    expect(detailSrc).toContain('const glyphId = $derived(glyphMeta.id);');
    expect(detailSrc).not.toMatch(/\$effect\(\(\)\s*=>\s*\{\s*void glyphMeta\.id;\s*speakingIdx/);
  });

  it('resolves 竇 (U+7AC7) across locales, handles NFD macrons/tone marks, and hardens WebKit sharedAudio reuse', () => {
    for (const ui of ['en', 'zh-TW', 'zh-HK', 'zh-CN', 'ja', 'ko'] as const) {
      expect(resolveSpeechTarget({ flags: '🇹🇼', reading: 'dòu' }, '竇', ui).lang).toBe('zh-TW');
      expect(resolveSpeechTarget({ flags: '🇹🇼', reading: 'dòu' }, '竇', ui).text).toBe('竇');
      expect(resolveSpeechTarget({ flags: '🇯🇵', reading: 'tou / ana' }, '竇', ui)).toEqual({
        lang: 'ja-JP',
        text: 'とう',
        voiceLangPrefixes: ['ja-jp', 'ja'],
      });
      expect(resolveSpeechTarget({ flags: '🇰🇷', reading: 'du' }, '竇', ui)).toEqual({
        lang: 'ko-KR',
        text: '두',
        voiceLangPrefixes: ['ko-kr', 'ko'],
      });
      expect(resolveSpeechTarget({ flags: '🇭🇰', reading: 'dau6' }, '竇', ui).lang).toBe('zh-HK');
      expect(resolveSpeechTarget({ flags: '🇭🇰', reading: 'dau6' }, '竇', ui).text).toBe('竇');
    }

    // NFD decomposed macron & Pinyin tone mark must resolve identically to NFC
    expect(hepburnToHiragana('ko\u0304')).toBe('こう');
    expect(pinyinToMandarinChar('do\u0300u')).toBe('豆');

    const srcSets: string[] = [];
    const currentTimeWrites: number[] = [];
    let audioRef: WebKitFakeAudio | null = null;
    class WebKitFakeAudio {
      private _src = '';
      private _currentTime = 0;
      preload = '';
      playsInline = false;
      readyState = 0;
      error: unknown = null;
      attrs: Record<string, string> = {};
      onplaying: (() => void) | null = null;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onloadedmetadata: (() => void) | null = null;
      play = vi.fn(() => Promise.resolve());
      pause = vi.fn();
      setAttribute(name: string, val: string) { this.attrs[name] = val; }
      get src() { return this._src; }
      set src(v: string) { this._src = v; srcSets.push(v); }
      get currentTime() { return this._currentTime; }
      set currentTime(v: number) {
        if (this.readyState === 0) throw new Error('InvalidStateError');
        this._currentTime = v;
        currentTimeWrites.push(v);
      }
      constructor() { audioRef = this; }
    }

    vi.stubGlobal('Audio', WebKitFakeAudio);
    vi.stubGlobal('window', {});

    // First play: readyState=0, must set playsInline + attr and NOT throw on currentTime=0
    expect(speakRegionalReading({ flags: '🇹🇼', reading: 'dòu' }, '竇', 'en')).toBe(true);
    expect(audioRef!.playsInline).toBe(true);
    expect(audioRef!.attrs.playsinline).toBe('');
    expect(srcSets).toHaveLength(1);
    expect(currentTimeWrites).toHaveLength(0);

    // Same-URL replay once buffered (readyState >= 2): must reuse element without reassigning src
    audioRef!.readyState = 4;
    expect(speakRegionalReading({ flags: '🇹🇼', reading: 'dòu' }, '竇', 'en')).toBe(true);
    expect(srcSets).toHaveLength(1);
    expect(currentTimeWrites.length).toBeGreaterThanOrEqual(1);
    expect(audioRef!.play).toHaveBeenCalledTimes(2);

    // Different URL must assign src
    expect(speakRegionalReading({ flags: '🇯🇵', reading: 'tou / ana' }, '竇', 'en')).toBe(true);
    expect(srcSets).toHaveLength(2);
    expect(srcSets[1]).toBe(buildTtsAudioUrl('ja-JP', 'とう'));
  });
});
