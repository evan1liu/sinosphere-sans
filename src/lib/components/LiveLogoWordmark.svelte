<script lang="ts">
  import { LOGO_CHARS } from '$lib/constants';
  import { strokeToBrushPolygon } from '$lib/domain/brushStroke';
  import type { AtlasEntry } from '$lib/types';

  let { atlas = {}, darkMode = false }: { atlas?: Record<string, AtlasEntry>; darkMode?: boolean } = $props();

  const LIGHT_INKS = ['#181511', '#1f1a15', '#15120f', '#241e18', '#1a1612'];
  const DARK_INKS = ['#f2ede3', '#eae3d6', '#f5f0e7', '#e6dfd0', '#efe9de'];
  const DECKLE =
    'M 8 7 C 42 5.2, 84 8.0, 128 6.4 C 174 4.8, 220 7.6, 268 6.0 C 316 4.7, 366 7.8, 416 6.2 C 440 5.4, 456 6.5, 466 8.2 ' +
    'C 468.2 26, 465.6 52, 467.8 78 C 468.5 89, 467.2 96, 465.2 100.4 ' +
    'C 424 102.2, 376 99.6, 330 101.6 C 282 103.0, 232 99.8, 184 101.8 C 136 103.1, 86 99.9, 42 101.6 C 24 102.3, 13 101.2, 7.6 99.6 ' +
    'C 5.4 79, 8.0 54, 6.0 30 C 5.3 19, 6.4 12, 8 7 Z';
  const FIBERS: ReadonlyArray<[number, number, number, number, number, string, number]> = [
    [28, 20, 3.2, 0.8, 15, '#9d7c4c', 0.22],
    [118, 92, 2.4, 1.5, -20, '#c69a4b', 0.28],
    [164, 18, 3.6, 0.7, 28, '#8a6d44', 0.18],
    [244, 88, 2.1, 1.4, 10, '#c99f52', 0.3],
    [314, 17, 2.9, 0.8, -14, '#927347', 0.2],
    [392, 91, 3.4, 0.7, 22, '#8b6f47', 0.18],
    [432, 22, 2.2, 1.5, -35, '#c49849', 0.3],
    [76, 86, 2.6, 0.7, -8, '#8e7147', 0.16],
    [206, 24, 1.9, 1.2, 42, '#c89c4f', 0.24],
    [354, 82, 1.8, 1.2, -16, '#c49648', 0.26],
  ];
  const SCALE = Math.round((82 / 830) * 100) / 100;

  const glyphs = $derived.by(() => {
    const palette = darkMode ? DARK_INKS : LIGHT_INKS;
    return LOGO_CHARS.map(({ char, id }, i) => {
      const entry = atlas[id] || null;
      const cellX = 20 + i * 82;
      const tx = Math.round((cellX - 85 * (82 / 830)) * 100) / 100;
      const ty = Math.round((13 - 85 * (82 / 830)) * 100) / 100;
      if (!entry?.s?.length) return { ch: char, tx, ty, cellX, paths: null };
      const seq =
        Array.isArray(entry.o) && entry.o.length === entry.s.length
          ? entry.o
          : entry.s.map((_, k) => k);
      const paths = seq
        .map((cIdx, step) => {
          const pts = entry.s?.[cIdx];
          if (!pts) return null;
          const d = strokeToBrushPolygon(pts, {
            baseHalfWidth: 31.5,
            contrast: 1.14,
            seed: cIdx + i * 7,
          });
          return d
            ? {
                key: `${char}-${cIdx}`,
                d,
                fill: palette[(step + i) % palette.length],
                op: Math.round((0.94 + ((step * 3 + i) % 4) * 0.018) * 100) / 100,
              }
            : null;
        })
        .filter((p): p is { key: string; d: string; fill: string; op: number } => Boolean(p));
      return { ch: char, tx, ty, cellX, paths };
    });
  });
</script>

<span class="brand-xuan-plaque" id="brand-logo-badge" aria-label="漢字圈共書">
  <svg class="brand-xuan-svg" viewBox="0 0 474 108" width="168" height="38" role="img" aria-label="漢字圈共書">
    <defs>
      <linearGradient id="xd-bg-logo" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color={darkMode ? '#22201c' : '#fcf7e9'} />
        <stop offset="52%" stop-color={darkMode ? '#1c1a16' : '#f8f0dc'} />
        <stop offset="100%" stop-color={darkMode ? '#161411' : '#f2e7ce'} />
      </linearGradient>
      <filter id="xd-deckle-logo" x="-3%" y="-6%" width="106%" height="114%">
        <feTurbulence type="fractalNoise" baseFrequency="0.06" numOctaves="3" seed="19" result="e" />
        <feDisplacementMap in="SourceGraphic" in2="e" scale="2.1" xChannelSelector="R" yChannelSelector="G" />
      </filter>
      <filter id="xd-grain-logo" x="0%" y="0%" width="100%" height="100%">
        <feTurbulence type="fractalNoise" baseFrequency="0.48" numOctaves="3" seed="23" result="g" />
        <feColorMatrix type="matrix" values="0 0 0 0 0.48  0 0 0 0 0.36  0 0 0 0 0.20  0.13 0 0 0 0" in="g" result="tg" />
        <feComposite in="tg" in2="SourceGraphic" operator="atop" />
      </filter>
      <filter id="xd-ink-logo" x="-4%" y="-6%" width="108%" height="112%">
        <feTurbulence type="fractalNoise" baseFrequency="0.16" numOctaves="2" seed="9" result="n" />
        <feDisplacementMap in="SourceGraphic" in2="n" scale="1.7" xChannelSelector="R" yChannelSelector="G" />
      </filter>
    </defs>
    <g filter="url(#xd-deckle-logo)">
      <path
        d={DECKLE}
        fill="url(#xd-bg-logo)"
        stroke={darkMode ? '#6d5e49' : '#7d6749'}
        stroke-opacity={darkMode ? '0.38' : '0.22'}
        stroke-width="1.2"
        filter="url(#xd-grain-logo)"
      />
    </g>
    {#each FIBERS as [x, y, rx, ry, rot, fill, op], idx (idx)}
      <ellipse cx={x} cy={y} rx={rx} ry={ry} transform={`rotate(${rot} ${x} ${y})`} {fill} opacity={darkMode ? op * 0.65 : op} />
    {/each}
    <g filter="url(#xd-ink-logo)">
      {#each glyphs as g (g.ch)}
        {#if g.paths && g.paths.length > 0}
          <g transform={`translate(${g.tx} ${g.ty}) scale(${SCALE})`}>
            {#each g.paths as p (p.key)}
              <path d={p.d} fill={p.fill} fill-opacity={p.op} />
            {/each}
          </g>
        {:else}
          <text x={g.cellX + 41} y="75" text-anchor="middle" font-family="var(--font-serif)" font-size="64" font-weight="600" fill={darkMode ? '#f1ece2' : '#1a1612'}>
            {g.ch}
          </text>
        {/if}
      {/each}
    </g>
    <g transform="translate(432 54)" filter="url(#xd-ink-logo)" opacity={darkMode ? '0.94' : '0.88'}>
      <rect x="0" y="0" width="23" height="34" rx="5.5" fill={darkMode ? '#dc5446' : '#b8372c'} />
      <rect x="2.2" y="2.2" width="18.6" height="29.6" rx="3.8" fill="none" stroke="#faf4e4" stroke-width="1.15" stroke-opacity="0.72" />
      <path d="M 6.2 8.2 H 16.8 M 7.4 12.2 H 15.6 M 11.5 5.4 V 16.4 M 6.4 16.4 H 16.6 M 7.6 20.4 H 15.4 V 27.6 H 7.6 Z M 7.8 24.0 H 15.2" fill="none" stroke="#faf4e4" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="0.92" />
    </g>
  </svg>
</span>
