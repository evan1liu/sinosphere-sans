/**
 * Isolated D1 persistence for Freehand Phrase Capture.
 * Writes strictly to `locals.phraseDb` (`PHRASE_DB` staging binding); never touches production `DB`.
 */
import { REGION_FLAG_MAP } from '$lib/constants';
import { simplify } from '$lib/domain/averaging';
import { analyzePhraseCapture, buildEmpiricalBayesKerning, buildOcrSubsequences, type EmpiricalKerningEntry, type KerningObservation, type PhraseAnalysis } from '$lib/domain/phraseAnalysis';
import {
  decodePhraseMetaBlob, decodePhraseStrokesBlob, encodePhraseMetaBlob, encodePhraseStrokesBlob,
  normalizePhraseStrokes, type PhraseMetaPayload, type PhraseStrokeInput,
} from '$lib/domain/phraseCodec';
import type { PointerTypeCode } from '$lib/domain/drawingMetaCodec';
import type { BinaryOrTextPayload } from '$lib/domain/strokeCodec';
import { readDb, type D1Database } from '$lib/server/api/d1Types';
import type { Point, RegionId, RunPhraseItem, Stroke } from '$lib/types';
import { lookupServerPhrase } from './phraseAtlas';

export { getPhraseCorpusStats, lookupServerPhrase, normalizePhraseRegion, sampleEverydayPhrases, sanitizePhraseStrokes, type PhraseCorpusStats, type SampleEverydayOptions } from './phraseAtlas';

export interface D1PhraseDrawingRow {
  id: string; phrase: string; region: string; dir: string;
  stroke_count: number; char_count: number; display_name?: string | null;
  strokes_blob: BinaryOrTextPayload; meta_blob?: BinaryOrTextPayload;
  kerning_json?: string | null; created_at: string;
}

export interface D1KerningPairRow {
  pair_key: string; left_char: string; right_char: string; dir: string;
  sample_count: number; sum_kern_em: number; sum_edge_gap_em: number; updated_at: string;
}

export interface PhraseRecentItem {
  id: string; phrase: string; region: string; dir: 'h' | 'v';
  strokeCount: number; charCount: number; displayName: string; createdAt: string;
  strokes: Stroke[]; gapsMs: number[]; pointerType: string;
  meta: PhraseMetaPayload | null; analysis: PhraseAnalysis;
}

export interface SavePhraseInput {
  phrase: string; region: RegionId; dir: 'h' | 'v'; strokes: PhraseStrokeInput[];
  canvasW: number; canvasH: number; undoCount?: number; clearCount?: number; durationMs?: number;
  sessionId?: string | null; ownerId?: string | null; displayName?: string | null;
  osFamily?: string; uiLang?: string; cfCountry?: string;
}

export async function fetchPhraseCounts(
  db: D1Database | null
): Promise<{ counts: Record<string, number>; bigramCounts: Record<string, number>; totalPhraseDrawings: number; kerningCount: number }> {
  if (!db) return { counts: {}, bigramCounts: {}, totalPhraseDrawings: 0, kerningCount: 0 };
  try {
    const rdb = readDb(db);
    const [grouped, kPairs] = await Promise.all([
      rdb.prepare('SELECT phrase, COUNT(*) AS cnt FROM phrase_drawings GROUP BY phrase').all<{ phrase: string; cnt: number }>(),
      rdb.prepare('SELECT left_char, right_char, SUM(sample_count) AS cnt FROM phrase_kerning_pairs GROUP BY left_char, right_char').all<{ left_char: string; right_char: string; cnt: number }>(),
    ]);
    const counts: Record<string, number> = {};
    const bigramCounts: Record<string, number> = {};
    let total = 0, kerningCount = 0;
    for (const row of grouped.results || []) { const n = Number(row.cnt) || 0; counts[row.phrase] = n; total += n; }
    for (const row of kPairs.results || []) {
      const n = Number(row.cnt) || 0;
      if (row.left_char && row.right_char && n > 0) { bigramCounts[`${row.left_char}|${row.right_char}`] = n; kerningCount += 1; }
    }
    return { counts, bigramCounts, totalPhraseDrawings: total, kerningCount };
  } catch { return { counts: {}, bigramCounts: {}, totalPhraseDrawings: 0, kerningCount: 0 }; }
}

export async function fetchEmpiricalKerning(
  db: D1Database | null,
  dir: 'h' | 'v'
): Promise<{ list: EmpiricalKerningEntry[]; pairs: Record<string, EmpiricalKerningEntry>; classPriors: Record<string, { meanEm: number; sampleCount: number }> }> {
  if (!db) return { list: [], pairs: {}, classPriors: {} };
  try {
    const res = await readDb(db)
      .prepare('SELECT pair_key, left_char, right_char, dir, sample_count, sum_kern_em, sum_edge_gap_em, updated_at FROM phrase_kerning_pairs WHERE dir = ? ORDER BY sample_count DESC, updated_at DESC LIMIT 2000')
      .bind(dir).all<D1KerningPairRow>();
    const observations: KerningObservation[] = [];
    for (const row of res.results || []) {
      const sampleCount = Math.max(0, Number(row.sample_count) || 0);
      if (sampleCount > 0) observations.push({ leftChar: row.left_char, rightChar: row.right_char, dir: row.dir === 'v' ? 'v' : 'h', sampleCount, sumKernEm: Number(row.sum_kern_em) || 0 });
    }
    return buildEmpiricalBayesKerning(observations, 4, 20);
  } catch { return { list: [], pairs: {}, classPriors: {} }; }
}

export async function savePhraseDrawing(
  db: D1Database,
  input: SavePhraseInput
): Promise<{ id: string; analysis: PhraseAnalysis; kerningPairs: EmpiricalKerningEntry[]; totalPhraseDrawings: number }> {
  const analysis = analyzePhraseCapture(input.phrase, input.strokes, input.dir);
  const { strokes: normStrokes, rawBbox } = normalizePhraseStrokes(input.strokes.map((s) => s.pts), input.canvasW, input.canvasH);
  const normInputs: PhraseStrokeInput[] = input.strokes.map((s, i) => ({ ...s, pts: normStrokes[i] ?? s.pts }));
  const storedAnalysis = analyzePhraseCapture(input.phrase, normInputs, input.dir);

  const ptr: PointerTypeCode = input.strokes.find((s) => s.pointerType && s.pointerType !== 'unknown')?.pointerType ?? 'unknown';
  const hasDt = input.strokes.some((s) => Array.isArray(s.dt) && s.dt.length > 0);
  const hasP = input.strokes.some((s) => Array.isArray(s.p) && s.p.length > 0);
  const hasT = input.strokes.some((s) => Array.isArray(s.tx) && Array.isArray(s.ty) && s.tx.length > 0);
  const metaPayload: PhraseMetaPayload = {
    dir: input.dir, pointerType: ptr,
    canvasW: Math.max(1, Math.min(65_535, Math.round(input.canvasW || 1000))),
    canvasH: Math.max(1, Math.min(65_535, Math.round(input.canvasH || 500))),
    rawBbox, strokeGapsMs: input.strokes.map((s, i) => (i === 0 ? 0 : Math.max(0, Math.round(s.gapMs || 0)))),
    ...(hasDt ? { dt: input.strokes.map((s) => s.dt ?? []) } : {}),
    ...(hasP ? { pressure: input.strokes.map((s) => s.p ?? []) } : {}),
    ...(hasT ? { tiltX: input.strokes.map((s) => s.tx ?? []), tiltY: input.strokes.map((s) => s.ty ?? []) } : {}),
    undoCount: input.undoCount ?? 0, clearCount: input.clearCount ?? 0, durationMs: input.durationMs ?? 0,
    osFamily: input.osFamily || 'unknown', uiLang: input.uiLang || 'unknown', cfCountry: input.cfCountry || '',
  };

  const id = crypto.randomUUID(), nowIso = new Date().toISOString();
  const strokesBlob = encodePhraseStrokesBlob(normStrokes), metaBlob = encodePhraseMetaBlob(metaPayload);
  const cleanName = String(input.displayName || '').trim().slice(0, 48) || null;
  const cleanOwner = String(input.ownerId || '').trim().slice(0, 96) || null;
  const cleanSession = String(input.sessionId || '').trim().slice(0, 96) || null;

  const stmts = [
    db.prepare(
      `INSERT INTO phrase_drawings
       (id, phrase, region, dir, stroke_count, char_count, owner_id, display_name, session_id, strokes_blob, meta_blob, kerning_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id, analysis.phrase, input.region, input.dir, normStrokes.length, analysis.chars.length,
      cleanOwner, cleanName, cleanSession, strokesBlob, metaBlob, JSON.stringify(storedAnalysis), nowIso
    ),
  ];

  const emDenom = Math.max(1, analysis.emSize);
  for (const kp of analysis.kerningPairs) {
    const dbPairKey = `${input.dir}:${kp.leftChar}|${kp.rightChar}`;
    const edgeGapEm = Math.max(-1, Math.min(2, kp.edgeGapPx / emDenom));
    stmts.push(
      db.prepare(
        `INSERT INTO phrase_kerning_pairs (pair_key, left_char, right_char, dir, sample_count, sum_kern_em, sum_edge_gap_em, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT(pair_key) DO UPDATE SET
           sample_count = phrase_kerning_pairs.sample_count + 1,
           sum_kern_em = phrase_kerning_pairs.sum_kern_em + excluded.sum_kern_em,
           sum_edge_gap_em = phrase_kerning_pairs.sum_edge_gap_em + excluded.sum_edge_gap_em,
           updated_at = excluded.updated_at`
      ).bind(dbPairKey, kp.leftChar, kp.rightChar, input.dir, kp.kernEm, edgeGapEm, nowIso)
    );
  }
  await db.batch(stmts);

  const [{ list: kerningPairs }, { totalPhraseDrawings }] = await Promise.all([
    fetchEmpiricalKerning(db, input.dir), fetchPhraseCounts(db),
  ]);
  return { id, analysis, kerningPairs, totalPhraseDrawings };
}

export async function fetchRecentPhrases(
  db: D1Database | null,
  opts: { phrase?: string; region?: string; dir?: string; limit?: number } = {}
): Promise<PhraseRecentItem[]> {
  if (!db) return [];
  try {
    const where: string[] = [], binds: unknown[] = [];
    if (opts.phrase) { where.push('phrase = ?'); binds.push(opts.phrase); }
    if (opts.region && opts.region !== 'all') { where.push('region = ?'); binds.push(opts.region); }
    if (opts.dir === 'h' || opts.dir === 'v') { where.push('dir = ?'); binds.push(opts.dir); }
    const limit = Math.max(1, Math.min(60, Math.round(opts.limit || 24)));
    // Privacy [R290]: intentionally never select owner_id or session_id.
    const sql =
      `SELECT id, phrase, region, dir, stroke_count, char_count, display_name, strokes_blob, meta_blob, kerning_json, created_at
       FROM phrase_drawings ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ?`;
    const res = await readDb(db).prepare(sql).bind(...binds, limit).all<D1PhraseDrawingRow>();
    const items: PhraseRecentItem[] = [];
    for (const row of res.results || []) {
      const strokes = decodePhraseStrokesBlob(row.strokes_blob);
      if (!strokes || strokes.length === 0) continue;
      const meta = decodePhraseMetaBlob(row.meta_blob);
      const dir: 'h' | 'v' = row.dir === 'v' ? 'v' : 'h';
      const gapsMs = meta?.strokeGapsMs ?? strokes.map(() => 0);
      let analysis: PhraseAnalysis | null = null;
      if (row.kerning_json) {
        try { analysis = JSON.parse(row.kerning_json) as PhraseAnalysis; } catch { analysis = null; }
      }
      if (!analysis) {
        analysis = analyzePhraseCapture(row.phrase, strokes.map((pts, idx) => ({ pts, gapMs: gapsMs[idx] ?? 0, dt: meta?.dt?.[idx] })), dir);
      } else if (!Array.isArray(analysis.ocrSubsequences)) {
        analysis = {
          ...analysis,
          ocrSubsequences: buildOcrSubsequences(analysis.clusters || [], dir, analysis.emSize || 60),
        };
      }
      items.push({
        id: row.id, phrase: row.phrase, region: row.region || 'other', dir,
        strokeCount: Number(row.stroke_count) || strokes.length, charCount: Number(row.char_count) || analysis.chars.length,
        displayName: String(row.display_name || '').trim(), createdAt: row.created_at,
        strokes, gapsMs, pointerType: meta?.pointerType || 'unknown', meta, analysis,
      });
    }
    return items;
  } catch { return []; }
}

const compactPhraseStrokesForFeed = (strokes: Stroke[]): Stroke[] =>
  strokes
    .slice(0, 160)
    .map((s) => simplify(s, 3.5).map(([x, y]): Point => [Math.round(x), Math.round(y)]))
    .filter((s) => s.length > 0);

export async function fetchPhrasesBySessionIds(
  db: D1Database | null | undefined,
  sessionIds: ReadonlyArray<string>
): Promise<Map<string, RunPhraseItem[]>> {
  const out = new Map<string, RunPhraseItem[]>();
  if (!db || !Array.isArray(sessionIds) || sessionIds.length === 0) return out;
  const uniqueIds = Array.from(new Set(sessionIds.map((s) => String(s || '').trim()).filter(Boolean)));
  if (uniqueIds.length === 0) return out;

  try {
    const rdb = readDb(db);
    for (let i = 0; i < uniqueIds.length; i += 40) {
      const chunk = uniqueIds.slice(i, i + 40);
      const placeholders = chunk.map(() => '?').join(', ');
      // Privacy [R290]: intentionally never select owner_id.
      const res = await rdb
        .prepare(
          `SELECT id, session_id, phrase, region, dir, strokes_blob, created_at
           FROM phrase_drawings
           WHERE session_id IN (${placeholders})
           ORDER BY created_at ASC`
        )
        .bind(...chunk)
        .all<{
          id: string;
          session_id: string | null;
          phrase: string;
          region: string | null;
          dir: string | null;
          strokes_blob: BinaryOrTextPayload;
          created_at: string | null;
        }>();

      for (const row of res.results || []) {
        const sid = String(row.session_id || '').trim();
        if (!sid) continue;
        const decoded = decodePhraseStrokesBlob(row.strokes_blob);
        if (!decoded || decoded.length === 0) continue;
        const strokes = compactPhraseStrokesForFeed(decoded);
        if (strokes.length === 0) continue;
        const region = String(row.region || 'other').trim() || 'other';
        const dir: 'h' | 'v' = row.dir === 'v' ? 'v' : 'h';
        const flags =
          (region !== 'other' ? REGION_FLAG_MAP[region] : undefined) ||
          lookupServerPhrase(row.phrase)?.flags ||
          REGION_FLAG_MAP[region] ||
          '🌐';
        const list = out.get(sid) ?? [];
        list.push({
          id: row.id,
          phrase: row.phrase,
          flags,
          region,
          dir,
          strokes,
          createdAt: row.created_at || null,
        });
        out.set(sid, list);
      }
    }
  } catch {
    return new Map<string, RunPhraseItem[]>();
  }
  return out;
}
