import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  hepburnToHiragana,
  pickBestVoice,
  resolveSpeechTarget,
  romanizedKoreanToHangul,
  speakRegionalReading,
  stopPronunciationSpeech,
} from '$lib/utils/pronunciationAudio';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeVoice(lang: string, opts: { name?: string; voiceURI?: string; localService?: boolean } = {}): SpeechSynthesisVoice {
  return {
    lang,
    name: opts.name ?? lang,
    voiceURI: opts.voiceURI ?? opts.name ?? lang,
    localService: opts.localService ?? true,
    default: false,
  } as SpeechSynthesisVoice;
}

describe('Regional pronunciation Web Speech audio (#3050)', () => {
  afterEach(() => {
    stopPronunciationSpeech();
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

  it('speaks safely with Web Speech API mock and returns false when unsupported', () => {
    expect(speakRegionalReading({ flags: '🇭🇰', reading: 'oi3' }, '愛')).toBe(false);

    const spoken: Array<{ text: string; lang: string; rate: number; voice: SpeechSynthesisVoice | null }> = [];
    const cancel = vi.fn();
    const hkVoice = makeVoice('zh-HK', { name: 'Sinji' });
    class FakeUtterance {
      text: string;
      lang = '';
      rate = 1;
      voice: SpeechSynthesisVoice | null = null;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) { this.text = text; }
    }
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    vi.stubGlobal('window', {
      speechSynthesis: {
        cancel,
        getVoices: () => [hkVoice],
        speak: (u: FakeUtterance) => {
          spoken.push({ text: u.text, lang: u.lang, rate: u.rate, voice: u.voice });
          u.onstart?.();
          u.onend?.();
        },
      },
    });

    const onStart = vi.fn();
    const onEnd = vi.fn();
    expect(speakRegionalReading({ flags: '🇭🇰', reading: 'oi3' }, '愛', 'en', { onStart, onEnd })).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(spoken).toEqual([{ text: '愛', lang: 'zh-HK', rate: 0.9, voice: hkVoice }]);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('compiles CharDetailPanel.svelte and Icon.svelte with zero Svelte warnings and wires clickable reading chips', () => {
    for (const rel of ['src/lib/components/CharDetailPanel.svelte', 'src/lib/components/Icon.svelte']) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      for (const target of ['server', 'client'] as const) {
        const out = compile(src, { filename: rel, generate: target });
        expect(out.warnings, `${rel} (${target})`).toEqual([]);
      }
    }
    const detailSrc = fs.readFileSync(path.join(ROOT, 'src/lib/components/CharDetailPanel.svelte'), 'utf8');
    expect(detailSrc).toContain('regional-reading-chip regional-reading-btn');
    expect(detailSrc).toContain('handleSpeakReading(item, idx)');
    expect(detailSrc).toContain('<Icon name="volume-2"');
    expect(detailSrc).toContain('stopPronunciationSpeech()');
  });
});
