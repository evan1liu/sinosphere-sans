import type { Stroke } from '$lib/types';

interface FontPackResponse {
  ok?: boolean;
  glyphs?: Array<{ c: string; s: Stroke[] }>;
}

/** Lazy-loads fontBuilder.js ONLY when the user clicks "Download Font (.ttf)". */
export async function downloadCommunityFont(): Promise<boolean> {
  const [res, { buildFontBundle }] = await Promise.all([
    fetch('/api/font-pack?download=1').then((r) => r.json() as Promise<FontPackResponse>),
    import('$lib/domain/fontBuilder'),
  ]);
  if (!res?.ok || !Array.isArray(res.glyphs) || res.glyphs.length === 0) return false;
  const entries = res.glyphs
    .filter((g) => typeof g.c === 'string' && g.c.length > 0 && Array.isArray(g.s))
    .map((g) => ({
      char: g.c,
      codepoint: g.c.codePointAt(0) ?? 0,
      strokes: g.s,
    }));
  const bundle = buildFontBundle(entries, {
    familyName: 'Sinosphere Sans',
    version: `Version 1.${res.glyphs.length}`,
  });
  for (let i = 0; i < bundle.length; i++) {
    const { filename, bytes } = bundle[i];
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: 'font/ttf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    if (i + 1 < bundle.length) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  return true;
}
