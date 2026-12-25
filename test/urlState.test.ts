import { describe, expect, it } from 'vitest';
import {
  buildUrlWithState,
  charHref,
  isPlainLeftClick,
  parseUrlState,
  resolveGlyphToken,
  viewHref,
} from '$lib/server/urlState';

describe('urlState real paths & legacy compatibility', () => {
  it('resolves /char/:token (BMP, Hangul, Ext G, U+XXXX), core views, and legacy ?char=/#hash', () => {
    const aiPath = parseUrlState({ pathname: '/char/%E6%84%9B', search: '?region=kr&tab=jp', hash: '' });
    expect(aiPath.view).toBe('matrix');
    expect(aiPath.glyph?.id).toBe('U+611B');
    expect(aiPath.glyph?.char).toBe('愛');
    expect(aiPath.region).toBe('kr');
    expect(aiPath.tab).toBe('jp');

    expect(parseUrlState('/char/愛').glyph?.id).toBe('U+611B');
    expect(parseUrlState(`/char/${encodeURIComponent('𰻞')}`).glyph?.id).toBe('U+30EDE');
    expect(parseUrlState('/char/𰻞').glyph?.char).toBe('𰻞');
    expect(parseUrlState('/char/U+611B').glyph?.char).toBe('愛');
    expect(parseUrlState('/char/U%2B611B', '?region=tw', '').region).toBe('tw');
    expect(parseUrlState('/char/u+30ede').glyph?.char).toBe('𰻞');
    expect(parseUrlState('/char/U+3D000').glyph?.id).toBe('U+3D000');
    expect(parseUrlState('/char/U+18E00').glyph?.id).toBe('U+18E00');
    expect(parseUrlState('/char/U+FA11').glyph?.char).toBe('﨑');
    expect(parseUrlState('/?group=historical').tab).toBe('historical');
    expect(parseUrlState('/char/U+18CFF').glyph).toBeNull();

    expect(parseUrlState('/letter').view).toBe('letter');
    expect(parseUrlState('/letter').legacyHashView).toBeNull();
    expect(parseUrlState('/history/').view).toBe('history');
    expect(parseUrlState('/contributors', '?contributor=anon_abc12345', '').view).toBe('contributors');
    expect(parseUrlState('/contributors', '?contributor=anon_abc12345', '').contributor).toBe('anon_abc12345');
    expect(parseUrlState('/about').view).toBe('notes');
    expect(parseUrlState('/donations').view).toBe('donations');
    expect(parseUrlState('/l/ab12cd34').view).toBe('letter');
    expect(parseUrlState('/l/ab12cd34').letterId).toBe('ab12cd34');

    for (const [hash, expected] of [
      ['#letter', 'letter'], ['#history', 'history'], ['#contributors', 'contributors'],
      ['#about', 'notes'], ['#donations', 'donations'],
    ] as const) {
      const u = parseUrlState('/', '', hash);
      expect(u.view).toBe(expected);
      expect(u.legacyHashView).toBe(expected);
    }
    const encodedLetter = parseUrlState('/', '', '#letter=v2~wshg~~YQ~YQ');
    expect(encodedLetter.view).toBe('letter');
    expect(encodedLetter.legacyHashView).toBeNull();
    const replay = parseUrlState('/', '', '#replay=abc123');
    expect(replay.view).toBe('matrix');
    expect(replay.legacyHashView).toBeNull();

    const moon = parseUrlState('?char=%E6%9C%88');
    expect(moon.glyph?.id).toBe('U+6708');
    expect(moon.glyph?.char).toBe('月');
    const boKr = parseUrlState('?tab=kr&char=%EB%B3%B4&region=kr&q=%EB%B3%B4');
    expect(boKr.glyph?.id).toBe('U+BCF4');
    expect(boKr.region).toBe('kr');
    expect(boKr.tab).toBe('kr');
    expect(boKr.q).toBe('보');
    expect(parseUrlState('?g=U%2B6708&region=jp').glyph?.char).toBe('月');
    expect(parseUrlState(`?char=${encodeURIComponent('𰻞')}`).glyph?.id).toBe('U+30EDE');

    const invalid = parseUrlState('/char/%E0%A4%A', '?char=NOT_A_GLYPH&region=mars&tab=xx&contributor=../bad', '');
    expect(invalid.glyph).toBeNull();
    expect(invalid.region).toBeNull();
    expect(invalid.tab).toBe('all');
    expect(invalid.contributor).toBeNull();
    expect(parseUrlState('/char/愛extra').glyph).toBeNull();
    expect(parseUrlState('?region=kr').region).toBeNull();
  });

  it('emits clean real paths while preserving query params', () => {
    expect(charHref('愛')).toBe('/char/%E6%84%9B');
    expect(charHref({ char: '𰻞' })).toBe(`/char/${encodeURIComponent('𰻞')}`);
    expect(viewHref('matrix')).toBe('/');
    expect(viewHref('letter')).toBe('/letter');
    expect(viewHref('notes')).toBe('/about');
    expect(viewHref('donations')).toBe('/donations');
    expect(isPlainLeftClick({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false })).toBe(true);
    expect(isPlainLeftClick({ button: 0, metaKey: true, ctrlKey: false, shiftKey: false, altKey: false })).toBe(false);
    expect(isPlainLeftClick({ button: 1, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false })).toBe(false);

    expect(buildUrlWithState({ pathname: '/', search: '?tab=kr&utm_source=x', hash: '' }, { glyph: resolveGlyphToken('보'), region: null }))
      .toBe('/char/%EB%B3%B4?tab=kr&utm_source=x');
    expect(buildUrlWithState({ pathname: '/char/%EB%B3%B4', search: '?tab=kr&utm_source=x', hash: '' }, { region: 'kr' }))
      .toBe('/char/%EB%B3%B4?tab=kr&utm_source=x&region=kr');
    expect(buildUrlWithState({ pathname: '/char/%EB%B3%B4', search: '?tab=kr&utm_source=x&region=kr', hash: '' }, { glyph: null }))
      .toBe('/?tab=kr&utm_source=x');
    expect(buildUrlWithState({ pathname: '/', search: '?tab=kr&q=test', hash: '' }, { tab: 'all' })).toBe('/?q=test');
    expect(buildUrlWithState({ pathname: '/', search: '?contributor=anon_abc12345', hash: '#contributors' }, { view: 'contributors' }))
      .toBe('/contributors?contributor=anon_abc12345');
    expect(buildUrlWithState({ pathname: '/l/abc12345', search: '', hash: '' }, { view: 'matrix', contributor: null })).toBe('/');
    expect(buildUrlWithState({ pathname: '/char/%E6%84%9B', search: '?tab=tw&region=tw', hash: '' }, { view: 'donations', glyph: null, region: null }))
      .toBe('/donations?tab=tw');
    expect(buildUrlWithState({ pathname: '/', search: '', hash: '#about' }, { view: 'notes' })).toBe('/about');
    expect(buildUrlWithState({ pathname: '/', search: '', hash: '' }, { view: 'letter' })).toBe('/letter');
  });
});
