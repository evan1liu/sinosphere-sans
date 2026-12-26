import type { RequestHandler } from './$types';
import type { FontGlyphEntry, FontKerningPair } from '$lib/domain/fontBuilder';
import { fetchEmpiricalKerning, fetchSingleCharCrowdData } from '$lib/server/phraseStore';
import { buildTrueTypeFontFast } from '$lib/server/wasmCore';

const FALLBACK_SAMPLE_CHARS = Array.from('我們時間沒有知道可以ありがとう思うコーヒー사람시간點解唔該');

export const GET: RequestHandler = async ({ url, locals }) => {
  const rawPhrase = (url.searchParams.get('phrase') || '').trim();
  const phraseChars = Array.from(rawPhrase).filter((ch) => !/\s/.test(ch));

  const { list: kernList } = await fetchEmpiricalKerning(locals.phraseDb, 'h');
  const charSet = new Set<string>(phraseChars);
  for (const kp of kernList) {
    if (charSet.size >= 120) break;
    if (kp.leftChar) charSet.add(kp.leftChar);
    if (kp.rightChar) charSet.add(kp.rightChar);
  }
  if (charSet.size < 8) {
    for (const ch of FALLBACK_SAMPLE_CHARS) {
      charSet.add(ch);
      if (charSet.size >= 32) break;
    }
  }

  const chars = Array.from(charSet);
  const { singleCharAtlas, singleCharMeta } = await fetchSingleCharCrowdData(locals, chars);

  const entries: FontGlyphEntry[] = [];
  for (const ch of chars) {
    const meta = singleCharMeta[ch];
    const atlas = meta ? singleCharAtlas[meta.id] : undefined;
    const cp = ch.codePointAt(0);
    if (cp === undefined || !atlas?.s?.length) continue;
    entries.push({ char: ch, codepoint: cp, strokes: atlas.s });
  }

  const kerningPairs: FontKerningPair[] = [];
  for (const kp of kernList) {
    if (kp.kernUnits === 0) continue;
    const leftCp = kp.leftChar.codePointAt(0);
    const rightCp = kp.rightChar.codePointAt(0);
    if (leftCp !== undefined && rightCp !== undefined) {
      kerningPairs.push({ leftCp, rightCp, value: kp.kernUnits });
    }
  }

  const ttfBytes = buildTrueTypeFontFast(entries, {
    familyName: 'Sinosphere Sans Phrases',
    version: 'Version 1.000',
    kerningPairs,
  });

  return new Response(new Uint8Array(ttfBytes), {
    status: 200,
    headers: {
      'Content-Type': 'font/ttf',
      'Content-Disposition': 'attachment; filename="SinosphereSans-Phrases-Kerning.ttf"',
      'Cache-Control': 'no-store',
      'X-Phrase-Glyph-Count': String(entries.length),
      'X-Phrase-Kerning-Pairs': String(kerningPairs.length),
    },
  });
};
