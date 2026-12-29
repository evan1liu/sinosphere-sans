import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOG_BY_CHAR } from '$lib/server/catalog';
import { getDictionary } from '$lib/server/i18n';
import { classifyArrivalKind } from '$lib/domain/arrivalMetrics';
import {
  dedupePollutedReplayItems,
  getReplayRecord,
  isValidReplayId,
  resetReplayStoreForTest,
  sanitizeCreateReplayInput,
  saveReplayRecord,
} from '$lib/server/replays';
import { renderSessionCardBlob } from '$lib/utils/sessionCardPng';
import { POST as postReplay } from '../src/routes/api/replays/+server';
import { GET as getReplay } from '../src/routes/api/replays/[id]/+server';
import type { R2Bucket } from '$lib/server/api/d1Types';
import type { Stroke } from '$lib/types';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeMultiPointStrokes(count: number): Stroke[] {
  return Array.from({ length: count }, (_, i) => {
    const y = 120 + (i % 10) * 75;
    const x0 = 140 + Math.floor(i / 10) * 180;
    return [
      [x0, y],
      [x0 + 320, y + 20],
      [x0 + 520, y],
    ];
  });
}

function makeFakeR2(): { bucket: R2Bucket; objects: Map<string, string> } {
  const objects = new Map<string, string>();
  const bucket = {
    async head(key: string) {
      const val = objects.get(key);
      return val !== undefined ? ({ key, size: val.length } as never) : null;
    },
    async get(key: string) {
      const val = objects.get(key);
      if (val === undefined) return null;
      return {
        key,
        size: val.length,
        async text() { return val; },
        async json() { return JSON.parse(val); },
        async arrayBuffer() { return new TextEncoder().encode(val).buffer; },
      } as never;
    },
    async put(key: string, value: unknown) {
      objects.set(key, typeof value === 'string' ? value : String(value));
      return { key } as never;
    },
    async createMultipartUpload() {
      throw new Error('unused');
    },
  } as unknown as R2Bucket;
  return { bucket, objects };
}

beforeEach(() => {
  resetReplayStoreForTest();
});

describe('shareSession PNG export & stroke-number/reading scoping', () => {
  it('renders sumi-to-cinnabar strokes with ZERO number dots and ZERO pronunciations, and embeds short /r/<id> URL + QR when provided', async () => {
    const fillTextCalls: string[] = [];
    const arcCalls: unknown[][] = [];
    const fillRectCalls: unknown[][] = [];
    const strokeColors: string[] = [];

    const mockCtx = {
      _strokeStyle: '',
      get strokeStyle() { return this._strokeStyle; },
      set strokeStyle(v: string) { this._strokeStyle = v; },
      fillStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      save() {},
      restore() {},
      setLineDash() {},
      fillRect(...args: unknown[]) { fillRectCalls.push(args); },
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      arcTo() {},
      arc(...args: unknown[]) { arcCalls.push(args); },
      fill() {},
      stroke() { strokeColors.push(this._strokeStyle); },
      measureText(text: string) { return { width: String(text).length * 14 }; },
      fillText(text: string) { fillTextCalls.push(String(text)); },
    };

    const prevDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      createElement(tag: string) {
        expect(tag).toBe('canvas');
        return {
          width: 0,
          height: 0,
          getContext(kind: string) {
            expect(kind).toBe('2d');
            return mockCtx;
          },
          toBlob(cb: (blob: { type: string; size: number }) => void, mime: string) {
            cb({ type: mime, size: 1024 });
          },
        };
      },
    };

    try {
      const xianMeta = CATALOG_BY_CHAR['線']!;
      const ttyetMeta = CATALOG_BY_CHAR['뗽']!;
      const xiMeta = (CATALOG_BY_CHAR['熈'] || CATALOG_BY_CHAR['龍'])!;
      expect(xianMeta?.reading).toBeTruthy();
      expect(ttyetMeta?.reading).toBeTruthy();

      const blob = await renderSessionCardBlob({
        originId: 'tw',
        nickname: '',
        dict: getDictionary('en'),
        shareUrl: 'https://sinosphere-sans.com/r/k9m2p4x7',
        items: [
          { glyphId: xianMeta.id, meta: xianMeta, strokes: makeMultiPointStrokes(13) },
          { glyphId: ttyetMeta.id, meta: ttyetMeta, strokes: makeMultiPointStrokes(10) },
          { glyphId: xiMeta.id, meta: xiMeta, strokes: makeMultiPointStrokes(16) },
        ],
      });
      expect(blob?.type).toBe('image/png');
      expect(arcCalls.length).toBe(0);
      expect(fillTextCalls.filter((txt) => /^\d+$/.test(txt.trim()))).toEqual([]);

      const xianReading = xianMeta.reading!.split('/')[0].trim();
      const ttyetReading = ttyetMeta.reading!.split('/')[0].trim();
      expect(fillTextCalls.some((txt) => txt.includes(xianReading))).toBe(false);
      expect(fillTextCalls.some((txt) => txt.includes(ttyetReading))).toBe(false);

      expect(fillTextCalls).toContain('線  13 strokes');
      expect(fillTextCalls).toContain('뗽  10 strokes');
      expect(fillTextCalls).toContain(`${xiMeta.char}  16 strokes`);
      expect(fillTextCalls).toContain('sinosphere-sans.com/r/k9m2p4x7');
      // QR modules drew many fillRect squares beyond the 3 background bars
      expect(fillRectCalls.length).toBeGreaterThan(40);
      expect(strokeColors).toContain('rgb(22, 22, 20)');
      expect(strokeColors).toContain('rgb(184, 55, 44)');
    } finally {
      if (prevDocument === undefined) delete (globalThis as { document?: unknown }).document;
      else (globalThis as { document?: unknown }).document = prevDocument;
    }
  });

  it('scopes stroke number dots and per-region readings strictly to CharDetailPanel / DrawStudioModal', () => {
    const restrictedFiles = [
      'src/lib/components/DrawingSessionModal.svelte',
      'src/lib/components/SessionDrawPad.svelte',
      'src/lib/components/SessionResultsView.svelte',
      'src/lib/components/QuickDrawGlyphModal.svelte',
      'src/lib/components/RunCard.svelte',
      'src/lib/components/MatrixGrid.svelte',
      'src/lib/components/LetterView.svelte',
      'src/lib/components/LetterPaper.svelte',
      'src/lib/components/SpecimenHero.svelte',
      'src/lib/utils/sessionCardPng.ts',
    ];
    for (const rel of restrictedFiles) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      expect(src).not.toMatch(/\bshowNumbers\b/);
      expect(src).not.toMatch(/\bshortRomanization\b/);
      expect(src).not.toMatch(/\.reading\b/);
    }
    const detailSrc = [
      'src/lib/components/CharDetailPanel.svelte',
      'src/lib/components/CharDetailReadingsBar.svelte',
    ].map((rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')).join('\n');
    expect(detailSrc).toMatch(/\bshowNumbers\b/);
    expect(detailSrc).toContain('regional-readings-bar');
  });
});

describe('short /r/<id> replay persistence, arrival metrics & link-safe sharing UX', () => {
  it('persists sanitized replays to R2 and retrieves them cleanly via /api/replays', async () => {
    const { bucket, objects } = makeFakeR2();
    const payload = {
      originId: 'jp',
      nickname: '  Sora  ',
      items: [
        {
          glyphId: 'U+611B',
          char: '愛',
          flags: '🇹🇼 🇭🇰 🇯🇵 🇰🇷',
          strokes: makeMultiPointStrokes(4),
        },
      ],
    };

    const postRes = await postReplay({
      request: new Request('https://sinosphere-sans.com/api/replays', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.10' },
        body: JSON.stringify(payload),
      }),
      locals: { bucket, ctx: null } as unknown as App.Locals,
    } as never);

    expect(postRes.status).toBe(201);
    const created = (await postRes.json()) as { ok: boolean; id: string; url: string };
    expect(created.ok).toBe(true);
    expect(isValidReplayId(created.id)).toBe(true);
    expect(created.url).toBe(`/r/${created.id}`);
    expect(objects.has(`replays/v1/${created.id}.json`)).toBe(true);

    // Clear in-memory LRU to prove R2 read works on cold isolates
    resetReplayStoreForTest();
    const getRes = await getReplay({
      params: { id: created.id },
      locals: { bucket, ctx: null } as unknown as App.Locals,
    } as never);

    expect(getRes.status).toBe(200);
    const fetched = (await getRes.json()) as { ok: boolean; replay: { id: string; nickname: string; items: unknown[] } };
    expect(fetched.ok).toBe(true);
    expect(fetched.replay.id).toBe(created.id);
    expect(fetched.replay.nickname).toBe('Sora');
    expect(fetched.replay.items).toHaveLength(1);
  });

  it('rejects empty or invalid replay payloads', () => {
    expect(sanitizeCreateReplayInput(null)).toBeNull();
    expect(sanitizeCreateReplayInput({ originId: 'jp', items: [] })).toBeNull();
    expect(sanitizeCreateReplayInput({ originId: 'jp', items: [{ glyphId: 'bad', strokes: [] }] })).toBeNull();
  });

  it('round-trips via in-memory fallback when R2 bucket is unavailable', async () => {
    const clean = sanitizeCreateReplayInput({
      originId: 'tw',
      nickname: 'Evan',
      items: [{ glyphId: 'U+5FC3', char: '心', strokes: makeMultiPointStrokes(3) }],
    });
    expect(clean).not.toBeNull();
    const saved = await saveReplayRecord(null, clean!);
    const loaded = await getReplayRecord(null, saved.id, null);
    expect(loaded?.id).toBe(saved.id);
    expect(loaded?.items[0].char).toBe('心');
  });

  it('classifies /r/<id> visits as arrival_replay alongside legacy #replay= links', () => {
    expect(classifyArrivalKind({ pathname: '/r/k9m2p4x7' })).toBe('arrival_replay');
    expect(classifyArrivalKind({ pathname: '/r/ab12cd34/' })).toBe('arrival_replay');
    expect(classifyArrivalKind({ pathname: '/', hash: '#replay=v2~jp~~' })).toBe('arrival_replay');
    expect(classifyArrivalKind({ pathname: '/r/' })).toBe('arrival_home');
  });

  it('never attaches files to navigator.share, copies links on desktop, and separates Save image in SessionResultsView', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/lib/components/SessionResultsView.svelte'), 'utf8');
    // Must create short /api/replays links
    expect(src).toContain("'/api/replays'");
    // Must NOT pass `files` to navigator.share (which drops url on iOS/X/LINE/KakaoTalk)
    expect(src).not.toContain('canShare({ files');
    expect(src).not.toMatch(/navigator\.share\(\{[^}]*files\s*:/s);
    expect(src).toMatch(/navigator\.share\(\{\s*title,\s*url:\s*shareUrl\s*\}\)/);
    // Must copy link on desktop via clipboard API
    expect(src).toContain('navigator.clipboard.writeText(shareUrl)');
    // Must have dedicated Save image button that tracks share_save_image instead of falsely logging replay_share
    expect(src).toContain('id="download-image-card-btn"');
    expect(src).toContain("trackEvent('share_save_image'");
  });

  it('registers /api/replays and /api/og/ as SvelteKit-local routes in hooks.server.ts', () => {
    const hooksSrc = fs.readFileSync(path.join(ROOT, 'src/hooks.server.ts'), 'utf8');
    expect(hooksSrc).toContain("'/api/replays'");
    expect(hooksSrc).toContain("'/api/og/'");
  });

  it('posts raw single-char items (not buildShareCardItems) alongside phrases in SessionResultsView', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/lib/components/SessionResultsView.svelte'), 'utf8');
    // requestShortReplayUrl & computeShareSignature must not take shareItems / buildShareCardItems
    expect(src).toMatch(/function computeShareSignature\(validName:\s*string\)/);
    expect(src).toMatch(/function requestShortReplayUrl\(validName:\s*string\)/);
    expect(src).not.toMatch(/requestShortReplayUrl\([^)]*shareItems/);
    expect(src).not.toMatch(/computeShareSignature\([^)]*shareItems/);
    // POST /api/replays body serializes raw `items.map(...)` and `phrases: phraseItems.map(...)`
    expect(src).toMatch(/fetch\('\/api\/replays'[\s\S]*?items:\s*items\.map\(/);
    expect(src).toMatch(/items\.length === 0 && phraseItems\.length === 0/);
    // Legacy hash/PNG fallback keeps buildShareCardItems()
    expect(src).toMatch(/buildReplayUrl\(\{\s*originId,\s*nickname:\s*validName,\s*items:\s*buildShareCardItems\(\)\s*\}\)/);
    expect(src).toMatch(/renderSessionCardBlob\(\{[\s\S]*?items:\s*buildShareCardItems\(\)/);
  });

  it('deduplicates leaked trailing phrase chars on sanitize & R2 load while keeping genuine records intact', async () => {
    const singles = ['一', '二', '三', '四', '五', '六', '七', '八'];
    const mk = (ch: string) => ({ glyphId: `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`, char: ch, strokes: makeMultiPointStrokes(2) });
    const phrases = [
      { id: 'p1', phrase: '駕駛', region: 'tw' as const, dir: 'h' as const, strokes: makeMultiPointStrokes(3) },
      { id: 'p2', phrase: '國王', region: 'tw' as const, dir: 'h' as const, strokes: makeMultiPointStrokes(3) },
    ];
    const polluted = [...singles, '駕', '駛'].map(mk);

    expect(dedupePollutedReplayItems(polluted, phrases).map((i) => i.char)).toEqual(singles);
    expect(sanitizeCreateReplayInput({ originId: 'tw', nickname: 'Evan', items: polluted, phrases })?.items.map((i) => i.char)).toEqual(singles);
    expect(dedupePollutedReplayItems([...singles, '九', '駕'].map(mk), [phrases[0]]).map((i) => i.char)).toEqual([...singles, '九']);
    expect(dedupePollutedReplayItems(singles.map(mk), phrases)).toHaveLength(8);
    expect(dedupePollutedReplayItems([...singles, '水', '火'].map(mk), phrases)).toHaveLength(10);

    const { bucket, objects } = makeFakeR2();
    const id = 'ab23cd45';
    objects.set(`replays/v1/${id}.json`, JSON.stringify({ v: 1, id, originId: 'tw', nickname: 'Legacy', items: polluted, phrases, createdAt: '2026-12-27T00:00:00.000Z' }));
    const healed = await getReplayRecord(bucket, id, null);
    expect(healed?.items.map((i) => i.char)).toEqual(singles);
    expect(healed?.phrases?.map((p) => p.phrase)).toEqual(['駕駛', '國王']);
  });

  it('rescales wide desktop phrase strokes (x > 1000) uniformly without right-edge clamping', () => {
    const wide: Stroke[] = [[[40, 80], [640, 80], [1280, 280]], [[1040, 120], [1240, 260]]];
    const out = sanitizeCreateReplayInput({ originId: 'tw', items: [], phrases: [{ id: 'p-wide', phrase: '你好嗎', region: 'tw', dir: 'h', strokes: wide }] })!.phrases![0].strokes;
    const s = 1000 / 1280;
    expect(out[0][0][0]).toBeCloseTo(40 * s, 0);
    expect(out[0][out[0].length - 1]).toEqual([1000, expect.closeTo(280 * s, 0)]);
    expect(out[1][0][0]).toBeCloseTo(1040 * s, 0);
    expect(out[1][1][0]).toBeCloseTo(1240 * s, 0);
    const mobile: Stroke[] = [[[40, 60], [320, 180]]];
    expect(sanitizeCreateReplayInput({ originId: 'tw', items: [], phrases: [{ id: 'p-mob', phrase: '早安', region: 'tw', dir: 'h', strokes: mobile }] })!.phrases![0].strokes[0]).toEqual(mobile[0]);
  });
});
