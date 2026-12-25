import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { compile } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';
import { handleApiRequest, resetWorkerCachesForTest } from '$lib/server/api/router';
import { parseDrawingsCursor, queryGlyphDrawings } from '$lib/server/api/storeFeeds';
import type { D1Database, D1PreparedStatement, WorkerEnv } from '$lib/server/api/d1Types';
import { STRINGS } from '$lib/server/i18n';
import { formatCompactTimeAgo } from '$lib/utils/timeAgo';
import type { GlyphDrawingsResponse, Stroke } from '$lib/types';

const ROOT = path.resolve(import.meta.dirname, '..');

function createMockD1() {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of ['0001_init.sql', '0002_sessions.sql', '0003_owner_idx.sql', '0005_perf_indexes.sql']) {
    sqlite.exec(fs.readFileSync(path.join(ROOT, 'migrations', f), 'utf8'));
  }
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement & { _sql: string } => ({
    bind: (...args: unknown[]) => makeStmt(sql, args),
    first: async <T>() => {
      const r = sqlite.prepare(sql).get(...(params as never[]));
      return (r === undefined ? null : r) as T | null;
    },
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...(params as never[])) as T[], success: true }),
    run: async () => ({
      success: true,
      meta: { changes: Number(sqlite.prepare(sql).run(...(params as never[])).changes) || 0 },
    }),
    _sql: sql,
  });
  const db: D1Database & { sqlite: DatabaseSync } = {
    sqlite,
    prepare: (sql: string) => makeStmt(sql),
    async batch<T>(stmts: D1PreparedStatement[]) {
      const out = [];
      for (const s of stmts) {
        const sql = (s as D1PreparedStatement & { _sql: string })._sql;
        out.push(/^\s*SELECT\b/i.test(sql) ? await s.all<T>() : await s.run());
      }
      return out as never;
    },
  };
  return db;
}

const makeStrokes = (count: number): Stroke[] =>
  Array.from({ length: count }, (_, i) => {
    const y = 140 + ((i * 700) / Math.max(1, count));
    return [[160, y], [500, y + 2], [840, y]];
  });

function insertDrawing(
  sqlite: DatabaseSync,
  row: {
    id: string;
    ownerId?: string;
    name?: string;
    glyphId: string;
    char: string;
    region: string;
    strokesJson: string;
    matchedOrder?: string;
    createdAt: string;
  }
) {
  sqlite
    .prepare(
      `INSERT INTO drawings (id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, matched_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      row.id,
      row.ownerId ?? 'anon_secret_owner',
      'sess_private',
      row.name ?? 'Private Nickname',
      row.glyphId,
      row.char,
      row.region,
      row.strokesJson,
      row.matchedOrder ?? '0-1-2',
      row.createdAt
    );
}

describe('Per-character Writings gallery API, i18n, and Svelte compilation (#2792)', () => {
  it('orders newest-first, paginates cleanly across timestamp ties with zero overlap/drop, filters regions (tw+tw_hk), preserves >24 strokes, and leaks zero PII', async () => {
    const db = createMockD1();
    const s3 = JSON.stringify(makeStrokes(3));

    // Seed 7 real drawings for U+5C71 (including a 3-way created_at tie + legacy tw_hk + empty migrated row + another glyph)
    insertDrawing(db.sqlite, { id: 'd_old', glyphId: 'U+5C71', char: '山', region: 'cn', strokesJson: s3, createdAt: '2026-12-20T00:00:00Z' });
    insertDrawing(db.sqlite, { id: 'd_tie1', glyphId: 'U+5C71', char: '山', region: 'tw', strokesJson: s3, createdAt: '2026-12-21T00:00:00Z' });
    insertDrawing(db.sqlite, { id: 'd_tie2', glyphId: 'U+5C71', char: '山', region: 'tw_hk', strokesJson: s3, createdAt: '2026-12-21T00:00:00Z' });
    insertDrawing(db.sqlite, { id: 'd_tie3', glyphId: 'U+5C71', char: '山', region: 'jp', strokesJson: s3, createdAt: '2026-12-21T00:00:00Z' });
    insertDrawing(db.sqlite, { id: 'd_mig_empty', ownerId: 'migrated', glyphId: 'U+5C71', char: '山', region: 'tw', strokesJson: '[]', createdAt: '2026-12-22T00:00:00Z' });
    insertDrawing(db.sqlite, { id: 'd_mid', glyphId: 'U+5C71', char: '山', region: 'kr', strokesJson: s3, createdAt: '2026-12-23T00:00:00Z' });
    insertDrawing(db.sqlite, { id: 'd_new1', glyphId: 'U+5C71', char: '山', region: 'hk', strokesJson: s3, createdAt: '2026-12-24T00:00:00Z' });
    insertDrawing(db.sqlite, { id: 'd_new2', glyphId: 'U+5C71', char: '山', region: 'other', strokesJson: s3, createdAt: '2026-12-25T00:00:00Z' });
    insertDrawing(db.sqlite, { id: 'd_other_glyph', glyphId: 'U+611B', char: '愛', region: 'tw', strokesJson: s3, createdAt: '2026-12-25T12:00:00Z' });

    // Walk full keyset pagination with page size 2 across ties
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let pageIdx = 0; pageIdx < 6; pageIdx++) {
      const page = await queryGlyphDrawings(db, 'U+5C71', {
        cursor: cursor ? parseDrawingsCursor(cursor) : null,
        limit: 2,
      });
      for (const item of page.drawings) {
        seen.push(item.id);
        expect(Object.keys(item).sort()).toEqual(['createdAt', 'id', 'matchedOrder', 'region', 'strokeCount', 'strokes']);
        expect(JSON.stringify(item)).not.toContain('ownerId');
        expect(JSON.stringify(item)).not.toContain('anon_secret_owner');
        expect(JSON.stringify(item)).not.toContain('Private Nickname');
      }
      if (!page.hasMore) {
        expect(page.nextCursor).toBeNull();
        break;
      }
      expect(page.nextCursor).toBeTruthy();
      cursor = page.nextCursor;
    }
    expect(seen).toEqual(['d_new2', 'd_new1', 'd_mid', 'd_tie1', 'd_tie2', 'd_tie3', 'd_old']);

    // Region filter: 'tw' includes both 'tw' and legacy 'tw_hk' normalized to 'tw'
    const twPage = await queryGlyphDrawings(db, 'U+5C71', { region: 'tw', limit: 24 });
    expect(twPage.region).toBe('tw');
    expect(twPage.drawings.map((d) => d.id)).toEqual(['d_tie1', 'd_tie2']);
    expect(twPage.drawings.every((d) => d.region === 'tw')).toBe(true);

    const jpPage = await queryGlyphDrawings(db, 'U+5C71', { region: 'jp', limit: 24 });
    expect(jpPage.drawings.map((d) => d.id)).toEqual(['d_tie3']);

    // Dense 58-stroke character (𰻞 U+30EDE) preserves all 58 strokes (> 24!) and caps >96 at 96
    insertDrawing(db.sqlite, {
      id: 'd_biang',
      glyphId: 'U+30EDE',
      char: '𰻞',
      region: 'cn',
      strokesJson: JSON.stringify(makeStrokes(58)),
      matchedOrder: Array.from({ length: 58 }, (_, i) => i).join('-'),
      createdAt: '2026-12-25T10:00:00Z',
    });
    insertDrawing(db.sqlite, {
      id: 'd_ultra',
      glyphId: 'U+30EDE',
      char: '𰻞',
      region: 'cn',
      strokesJson: JSON.stringify(makeStrokes(110)),
      createdAt: '2026-12-25T09:00:00Z',
    });
    const dense = await queryGlyphDrawings(db, 'U+30EDE', { limit: 24 });
    expect(dense.drawings[0].id).toBe('d_biang');
    expect(dense.drawings[0].strokeCount).toBe(58);
    expect(dense.drawings[0].strokes.length).toBe(58);
    expect(dense.drawings[1].strokes.length).toBe(96);

    // Verify SQLite uses idx_drawings_glyph (no full table scan)
    const plan = db.sqlite
      .prepare(
        `EXPLAIN QUERY PLAN SELECT rowid, id, region, strokes_json, matched_order, created_at
         FROM drawings WHERE glyph_id = ?1 AND strokes_json != '[]' AND length(strokes_json) > 2
         ORDER BY created_at DESC, rowid ASC LIMIT ?2`
      )
      .all('U+5C71', 25) as Array<{ detail?: string }>;
    expect(plan.map((p) => p.detail || '').join(' ')).toContain('idx_drawings_glyph');
  });

  it('routes GET/HEAD /api/glyphs/:id/drawings with private no-cache, char resolution, and strict 400/404 validation', async () => {
    resetWorkerCachesForTest();
    const db = createMockD1();
    const env: WorkerEnv = { DB: db };
    insertDrawing(db.sqlite, {
      id: 'd_ai_1',
      glyphId: 'U+611B',
      char: '愛',
      region: 'tw_hk',
      strokesJson: JSON.stringify(makeStrokes(13)),
      createdAt: '2026-12-25T11:00:00Z',
    });

    const okRes = await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2B611B/drawings?region=tw&limit=100'), env);
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('cache-control')).toBe('private, no-cache');
    const body = (await okRes.json()) as GlyphDrawingsResponse;
    expect(body.ok).toBe(true);
    expect(body.glyphId).toBe('U+611B');
    expect(body.drawings.length).toBe(1);
    expect(body.drawings[0].id).toBe('d_ai_1');
    expect(body.drawings[0].region).toBe('tw');
    expect(body.drawings[0].strokeCount).toBe(13);

    // Character param resolution + HEAD support
    const byChar = await handleApiRequest(new Request(`https://sinosphere-sans.com/api/glyphs/${encodeURIComponent('愛')}/drawings`), env);
    expect(byChar.status).toBe(200);
    expect(((await byChar.json()) as GlyphDrawingsResponse).drawings[0].id).toBe('d_ai_1');

    const headRes = await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2B611B/drawings', { method: 'HEAD' }), env);
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('cache-control')).toBe('private, no-cache');
    expect(await headRes.text()).toBe('');

    // Validation errors: invalid cursor, invalid region, invalid glyph token, unknown glyph
    expect((await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2B611B/drawings?cursor=not_valid_base64!!!'), env)).status).toBe(400);
    expect((await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2B611B/drawings?region=mars'), env)).status).toBe(400);
    expect((await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/invalid_multi/drawings'), env)).status).toBe(400);
    expect((await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2B18CFF/drawings'), env)).status).toBe(404);
  });

  it('ships all 5 i18n keys across all 5 languages with zero middle dots and formats compact timestamps', () => {
    const newKeys = ['tabStrokeOrder', 'tabWritings', 'backToAverage', 'noWritingsYet', 'viewingSingleWriting'] as const;
    for (const lang of ['en', 'zh-TW', 'zh-CN', 'ja', 'ko'] as const) {
      for (const key of newKeys) {
        const val = STRINGS[lang][key];
        expect(val, `${lang}.${key}`).toBeTruthy();
        expect(val, `${lang}.${key} must not contain middle dot`).not.toContain('·');
      }
    }
    const now = Date.parse('2026-12-25T12:00:00Z');
    expect(formatCompactTimeAgo('2026-12-25T11:59:40Z', now)).toBe('20s');
    expect(formatCompactTimeAgo('2026-12-25T11:58:00Z', now)).toBe('2m');
    expect(formatCompactTimeAgo('2026-12-25T10:00:00Z', now)).toBe('2h');
    expect(formatCompactTimeAgo('2026-12-22T12:00:00Z', now)).toBe('3d');
  });

  it('compiles CharDetailPanel, StrokeOrderVariants, and GlyphWritingsGallery for SSR and client with 0 warnings and clean invariants', () => {
    for (const file of ['CharDetailPanel.svelte', 'StrokeOrderVariants.svelte', 'GlyphWritingsGallery.svelte']) {
      const src = fs.readFileSync(path.join(ROOT, 'src/lib/components', file), 'utf8');
      expect(src, `${file} must not contain middle dot`).not.toContain('·');
      for (const target of ['server', 'client'] as const) {
        const out = compile(src, { filename: file, generate: target });
        expect(out.warnings, `${file} (${target}) warnings`).toEqual([]);
      }
    }
    const gallerySrc = fs.readFileSync(path.join(ROOT, 'src/lib/components/GlyphWritingsGallery.svelte'), 'utf8');
    expect(gallerySrc).toContain('IntersectionObserver');
    expect(gallerySrc).toContain('STROKE_WIDTH.STANDARD');
    expect(gallerySrc).toContain('autoFit');
    expect(gallerySrc).not.toMatch(/<button[^>]*class="writing-tile"[\s\S]*?<button/);
  });
});
