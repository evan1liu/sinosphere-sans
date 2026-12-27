import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MAX_LETTER_LEN,
  encodeLetterPayload,
  decodeLetterPayload,
  buildLetterUrl,
  buildLetterTimeline,
  findPendingLookupChars,
  splitGraphemes,
} from '$lib/utils/letterShare';
import { getLatinGlyph } from '$lib/domain/latinStrokes';
import { resolveDefaultLetterPaper } from '$lib/domain/letterThemes';
import { CATALOG_BY_CHAR } from '$lib/server/catalog';
import type { AtlasEntry } from '$lib/types';

describe('letterShare & latinStrokes', () => {
  it('chooses the calm paper default for the resolved site theme', () => {
    expect(resolveDefaultLetterPaper(true)).toBe('night');
    expect(resolveDefaultLetterPaper(false)).toBe('washi');
  });

  it('round-trips v2 themed stationery and remains v1 backward-compatible', () => {
    const input = {
      text: '生日快樂！\nありがとう · 사랑해 🎉',
      to: 'Mina',
      from: 'Evan 漢',
      paper: 'genko',
      ink: 'indigo',
      dir: 'v' as const,
      seal: 'ai',
      colorByOrder: false,
    };
    const encoded = encodeLetterPayload(input);
    expect(encoded).toMatch(/^v2~gbva~[A-Za-z0-9\-_]+~[A-Za-z0-9\-_]+~[A-Za-z0-9\-_]+$/);
    expect(decodeLetterPayload(`#letter=${encoded}`)).toEqual(input);

    const v1Decoded = decodeLetterPayload('#letter=v1~1~RXZhbg~55Sf5pel5b-r5qiC');
    expect(v1Decoded).toEqual({
      text: '生日快樂',
      to: '',
      from: 'Evan',
      paper: 'washi',
      ink: 'order',
      dir: 'h',
      seal: 'gong',
      colorByOrder: true,
    });

    const bare = encodeLetterPayload({ text: '平安喜樂' });
    expect(decodeLetterPayload(bare)).toEqual({
      text: '平安喜樂',
      to: '',
      from: '',
      paper: 'washi',
      ink: 'sumi',
      dir: 'h',
      seal: 'gong',
      colorByOrder: false,
    });
    expect(buildLetterUrl({ text: '平安喜樂' })).toBe(`/letter#letter=${bare}`);
  });

  it('enforces MAX_LETTER_LEN and 32-char from truncation by graphemes', () => {
    const longText = '🎂'.repeat(MAX_LETTER_LEN + 25);
    const longFrom = '字'.repeat(45);
    const encoded = encodeLetterPayload({ text: longText, from: longFrom, colorByOrder: false });
    const decoded = decodeLetterPayload(encoded);
    expect(decoded).toBeTruthy();
    expect(Array.from(decoded!.text).length).toBe(MAX_LETTER_LEN);
    expect(Array.from(decoded!.from).length).toBe(32);
  });

  it('returns null for empty, whitespace-only, or malformed inputs', () => {
    for (const bad of ['', '#letter=', 'v2~0~~YQ', 'v1~2~~YQ', 'v1~0~~***', encodeLetterPayload({ text: '   \n  ' })]) {
      expect(decodeLetterPayload(bad)).toBeNull();
    }
  });

  it('computes stroke-length-proportional timing and aggregate hands/flags', () => {
    const yi = CATALOG_BY_CHAR['一']!;
    const ai = CATALOG_BY_CHAR['愛']!;
    const atlas: Record<string, AtlasEntry> = {
      [yi.id]: { n: 12, s: [[[100, 500], [900, 500]]], o: [0] },
      [ai.id]: {
        n: 30,
        s: [
          [[480, 140], [520, 180]],
          [[150, 400], [850, 400]],
        ],
        o: [0, 1],
      },
    };
    const tl = buildLetterTimeline('一愛\n!', atlas, CATALOG_BY_CHAR);
    expect(tl.lines.length).toBe(2);
    expect(tl.totalSteps).toBe(5);
    expect(tl.totalHands).toBe(42);
    expect(tl.uniqueFlags).toContain('🇨🇳');
    expect(tl.steps[2].drawMs).toBeGreaterThan(tl.steps[1].drawMs);
    expect(tl.steps[1].gapMs).toBe(95);
    expect(tl.steps[2].gapMs).toBe(210);
    expect(tl.lines[0][1].narrow).toBe(false);
    expect(tl.lines[1][0].kind).toBe('latin');
    expect(tl.lines[1][0].narrow).toBe(true);
  });

  it('renders proportional handwritten Latin/digits and intact multi-codepoint emojis', () => {
    const sample = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!?.,:;-~()/+&@#%';
    for (const ch of sample) {
      expect(Boolean(CATALOG_BY_CHAR[ch])).toBe(false);
      const g = getLatinGlyph(ch);
      expect(g && g.strokes.length > 0 && g.advance > 0 && g.advance <= 1).toBe(true);
    }
    expect(getLatinGlyph('i')!.advance).toBeLessThan(getLatinGlyph('g')!.advance);
    expect(getLatinGlyph('g')!.advance).toBeLessThan(getLatinGlyph('m')!.advance);

    const emojiMsg = '聖誕節快樂🎄❤️🇯🇵👨‍👩‍👧\ngg 2026!';
    const decoded = decodeLetterPayload(encodeLetterPayload({ text: emojiMsg }));
    expect(decoded?.text).toBe(emojiMsg);
    expect(splitGraphemes('🎄❤️🇯🇵👨‍👩‍👧').length).toBe(4);

    const tl = buildLetterTimeline(emojiMsg, {}, CATALOG_BY_CHAR);
    expect(tl.lines.length).toBe(2);
    const emojis = tl.lines[0].filter((tok) => tok.kind === 'emoji');
    expect(emojis.map((e) => e.ch)).toEqual(['🎄', '❤️', '🇯🇵', '👨‍👩‍👧']);
    const latins = tl.lines[1].filter((tok) => tok.kind === 'latin');
    expect(latins.map((l) => l.ch)).toEqual(['g', 'g', '2', '0', '2', '6', '!']);

    const bang = CATALOG_BY_CHAR['！']!;
    const tlBang = buildLetterTimeline(
      'gg!',
      { [bang.id]: { n: 25, s: [[[500, 180], [500, 620]], [[500, 790], [500, 810]]], o: [0, 1] } },
      CATALOG_BY_CHAR
    );
    expect(tlBang.lines[0][2].kind).toBe('glyph');
    expect(tlBang.lines[0][2].meta?.id).toBe(bang.id);
  });

  it('keeps aliased punctuation lookup keys available for pending-letter suppression', () => {
    expect(findPendingLookupChars('!', {}, new Set(), {}, new Set())).toEqual(['！']);
  });

  it('keeps rapidly typed characters like 修 pending after cancelled debounce timers until actually fetched', () => {
    const xiu = CATALOG_BY_CHAR['修']!;
    const hao = CATALOG_BY_CHAR['好']!;
    const metaByChar: Record<string, typeof xiu | null> = {};
    const inFlight = new Set<string>();
    const atlas: Record<string, AtlasEntry> = {};

    // Simulate rapid typing: user types 修, debounce timer is cancelled before firing, then 好 arrives.
    expect(findPendingLookupChars('修', metaByChar, inFlight, atlas)).toEqual(['修']);
    expect(findPendingLookupChars('修好', metaByChar, inFlight, atlas)).toEqual(['修', '好']);

    // Once actually dispatched, in-flight chars are skipped while newly typed chars remain pending.
    inFlight.add('修');
    inFlight.add('好');
    expect(findPendingLookupChars('修好了', metaByChar, inFlight, atlas)).toEqual(['了']);

    // On transient incomplete atlas (n > 0 without stroke array s), char retries once, never loops forever.
    inFlight.delete('修');
    inFlight.delete('好');
    const retried = new Set<string>();
    metaByChar['修'] = xiu;
    metaByChar['好'] = hao;
    atlas[xiu.id] = { n: 23 };
    atlas[hao.id] = { n: 40, s: [[[200, 200], [800, 800]]] };
    expect(findPendingLookupChars('修好', metaByChar, inFlight, atlas, retried)).toEqual(['修']);
    retried.add('修');
    expect(findPendingLookupChars('修好', metaByChar, inFlight, atlas, retried)).toEqual([]);

    // Once strokes arrive, it is also settled without retried guard.
    atlas[xiu.id] = { n: 23, s: [[[300, 200], [200, 500]]] };
    expect(findPendingLookupChars('修好', metaByChar, inFlight, atlas)).toEqual([]);
  });

  it('redirects bare /letter to /my-font?tab=letter while preserving legacy #letter= hashes and keeping loading cells invisible', () => {
    const root = process.cwd();
    const letterPage = fs.readFileSync(path.join(root, 'src/routes/letter/+page.svelte'), 'utf8');
    const letterServer = fs.readFileSync(path.join(root, 'src/routes/letter/+page.server.ts'), 'utf8');
    const letterCss = fs.readFileSync(path.join(root, 'src/lib/styles/letter.css'), 'utf8');
    const hero = fs.readFileSync(path.join(root, 'src/lib/components/SpecimenHero.svelte'), 'utf8');

    expect(letterServer).toContain("redirectTarget: '/my-font?tab=letter'");
    expect(letterPage).toContain("window.location.hash.startsWith('#letter=')");
    expect(letterPage).toContain('goto(target, { replaceState: true })');
    expect(letterPage).toContain('<LetterView');
    expect(hero).not.toContain('hero-letter-cta');

    // Pending loading cells must stay completely borderless and invisible (no gray box flash).
    expect(letterCss).toMatch(/\.letter-glyph-cell\.is-loading-glyph\s*\{[^}]*opacity:\s*0;[^}]*border-color:\s*transparent;[^}]*background:\s*transparent;/);
    expect(letterCss).not.toContain('opacity: 0.34;');
  });
});
