#!/usr/bin/env node
/**
 * Recompute clean, outlier-trimmed glyph consensus states from exported D1 raw drawings.
 *
 * Usage:
 *   node scripts/recompute-clean-glyphs.mjs --d1-json drawings.json --dry-run
 *   node scripts/recompute-clean-glyphs.mjs --d1-json drawings.json --chars 혼,龍 --sql-out clean.sql
 *   ADMIN_IMPORT_TOKEN=... node scripts/recompute-clean-glyphs.mjs --d1-json drawings.json --to https://your-worker.example.com --limit 50
 */

import fs from 'node:fs';
import { recomputeGlyphFromDrawings, shapeSimilarity, validateStrokes } from '../shared/averaging.js';

const charToGlyphId = (ch) => (ch ? `U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}` : '');
const glyphIdToChar = (gid) => {
  const m = /^U\+([0-9A-Fa-f]{4,6})$/.exec(String(gid || ''));
  return m ? String.fromCodePoint(parseInt(m[1], 16)) : '';
};

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const getArg = (f, fallback = '') => {
  const i = args.indexOf(f);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};

if (hasFlag('--help') || hasFlag('-h')) {
  console.log(`Usage: node scripts/recompute-clean-glyphs.mjs --d1-json <path> [options]
  --d1-json <path>      Exported D1 drawings JSON (Wrangler --json, array, or { drawings, glyphs })
  --glyphs-json <path>  Optional exported D1 glyphs JSON for exact before-state comparison
  --chars <list>        Comma-separated chars or glyph IDs to filter (e.g. 혼,함,U+9F8D)
  --limit <n>           Maximum number of glyphs to process
  --dry-run             Report before/after metrics without writing SQL or POSTing
  --sql-out <path>      Write batched D1 UPSERT SQL statements to file
  --to <url>            POST clean snapshot batches to <url>/api/admin/import (needs ADMIN_IMPORT_TOKEN)`);
  process.exit(0);
}

const d1JsonPath = getArg('--d1-json');
const glyphsJsonPath = getArg('--glyphs-json');
const charsFilter = getArg('--chars');
const limit = Number(getArg('--limit', '0')) || 0;
const dryRun = hasFlag('--dry-run');
const sqlOutPath = getArg('--sql-out');
const targetUrl = getArg('--to').replace(/\/$/, '');
const token = process.env.ADMIN_IMPORT_TOKEN || '';

if (!d1JsonPath) {
  console.error('Error: --d1-json <path> is required. Pass --help for usage.');
  process.exit(1);
}
if (targetUrl && !dryRun && !token) {
  console.error('Error: ADMIN_IMPORT_TOKEN env var is required when using --to.');
  process.exit(1);
}

const parseJsonSafe = (v, fb = null) => {
  if (typeof v !== 'string') return v ?? fb;
  try { return JSON.parse(v); } catch { return fb; }
};

function unwrapRows(raw, key) {
  if (Array.isArray(raw)) {
    if (raw.length > 0 && Array.isArray(raw[0]?.results)) return raw.flatMap((r) => r.results || []);
    return raw;
  }
  if (raw && Array.isArray(raw[key])) return raw[key];
  if (raw && Array.isArray(raw.results)) return raw.results;
  return [];
}

const sqlLit = (s) => `'${String(s ?? '').replace(/'/g, "''")}'`;

function toAtlasEntry(state) {
  return {
    n: state.drawingCount,
    s: (state.meanStrokes || []).map((st) => st.map(([x, y]) => [Math.round(x), Math.round(y)])),
    o: state.consensusOrder,
    sh: state.dominantShare,
    vc: Object.keys(state.orderVariants || {}).length,
    u: state.updatedAt,
  };
}

function buildUpsertSql(state) {
  return `INSERT INTO glyphs (glyph_id, char, drawing_count, stroke_count, dominant_group_key, mean_strokes_json, groups_json, consensus_order_json, dominant_share, order_variants_json, order_timeline_json, atlas_json, version, updated_at) VALUES (${sqlLit(state.glyphId)}, ${sqlLit(state.char)}, ${Number(state.drawingCount) || 0}, ${Number(state.strokeCount) || 0}, ${sqlLit(state.dominantGroupKey)}, ${sqlLit(JSON.stringify(state.meanStrokes))}, ${sqlLit(JSON.stringify(state.groups))}, ${sqlLit(JSON.stringify(state.consensusOrder))}, ${Number(state.dominantShare) || 100}, ${sqlLit(JSON.stringify(state.orderVariants))}, ${sqlLit(JSON.stringify(state.orderTimeline))}, ${sqlLit(JSON.stringify(toAtlasEntry(state)))}, 1, ${sqlLit(state.updatedAt)}) ON CONFLICT(glyph_id) DO UPDATE SET drawing_count=excluded.drawing_count, stroke_count=excluded.stroke_count, dominant_group_key=excluded.dominant_group_key, mean_strokes_json=excluded.mean_strokes_json, groups_json=excluded.groups_json, consensus_order_json=excluded.consensus_order_json, dominant_share=excluded.dominant_share, order_variants_json=excluded.order_variants_json, order_timeline_json=excluded.order_timeline_json, atlas_json=excluded.atlas_json, version=glyphs.version+1, updated_at=excluded.updated_at;`;
}

async function main() {
  const rawInput = JSON.parse(fs.readFileSync(d1JsonPath, 'utf8'));
  const drawingRows = unwrapRows(rawInput, 'drawings');
  const existingGlyphRows = glyphsJsonPath
    ? unwrapRows(JSON.parse(fs.readFileSync(glyphsJsonPath, 'utf8')), 'glyphs')
    : unwrapRows(rawInput, 'glyphs');

  const existingById = new Map();
  for (const g of existingGlyphRows) {
    const id = g.glyph_id || g.glyphId;
    if (id) existingById.set(id, g);
  }

  const filterSet = charsFilter
    ? new Set(charsFilter.split(',').map((s) => s.trim()).filter(Boolean).flatMap((tok) =>
        /^U\+[0-9A-Fa-f]{4,6}$/.test(tok) ? [tok.toUpperCase(), glyphIdToChar(tok)] : [tok, charToGlyphId(tok)]
      ))
    : null;

  const byGlyph = new Map();
  for (const row of drawingRows) {
    const gid = row.glyph_id || row.glyphId || charToGlyphId(row.char);
    if (!gid) continue;
    const ch = row.char || glyphIdToChar(gid);
    if (filterSet && !filterSet.has(gid) && !filterSet.has(ch)) continue;
    if (!byGlyph.has(gid)) byGlyph.set(gid, { char: ch, drawings: [] });
    const entry = byGlyph.get(gid);
    if (ch && !entry.char) entry.char = ch;
    entry.drawings.push({
      strokes: parseJsonSafe(row.strokes_json ?? row.strokesJson ?? row.strokes, null),
      region: row.region || 'other',
      createdAt: row.created_at || row.createdAt || null,
    });
  }

  let entries = [...byGlyph.entries()].sort((a, b) => b[1].drawings.length - a[1].drawings.length);
  if (limit > 0) entries = entries.slice(0, limit);

  const cleanStates = [];
  let totalOutliersRemoved = 0;
  let strokeCountFixed = 0;

  for (const [glyphId, { char: rowChar, drawings: rawDrawings }] of entries) {
    const prev = existingById.get(glyphId);
    const meta = { id: glyphId, char: rowChar || prev?.char || glyphIdToChar(glyphId) };
    const prevStrokes = parseJsonSafe(prev?.mean_strokes_json ?? prev?.meanStrokes, null);
    const validStrokes = rawDrawings.map((d) => d.strokes).filter((s) => validateStrokes(s).ok);
    const baselineStrokes = Array.isArray(prevStrokes) && prevStrokes.length > 0 ? prevStrokes : validStrokes[validStrokes.length - 1] || [];
    const beforeStrokeCount = Number(prev?.stroke_count ?? prev?.strokeCount) || baselineStrokes.length;
    const beforeCoherence = validStrokes.length && baselineStrokes.length
      ? validStrokes.reduce((s, st) => s + shapeSimilarity(st, baselineStrokes), 0) / validStrokes.length
      : 0;

    const preservedCount = Math.max(Number(prev?.drawing_count ?? prev?.drawingCount) || 0, rawDrawings.length);
    const result = recomputeGlyphFromDrawings(meta, rawDrawings, { drawingCount: preservedCount });
    if (result.strokeCount === 0) continue;

    const { recomputeStats: st, ...cleanGlyph } = result;
    const afterCoherenceAll = validStrokes.reduce((s, str) => s + shapeSimilarity(str, cleanGlyph.meanStrokes), 0) / Math.max(1, validStrokes.length);
    totalOutliersRemoved += st.outliersRemoved;
    if (beforeStrokeCount && beforeStrokeCount !== cleanGlyph.strokeCount) strokeCountFixed++;
    cleanStates.push(cleanGlyph);

    console.log(
      `${cleanGlyph.char || '?'} (${glyphId}): n=${preservedCount} valid=${st.validCount} strokes ${beforeStrokeCount}->${cleanGlyph.strokeCount} ` +
      `inliers=${st.inlierCount}/${st.bucketSize} removed=${st.outliersRemoved} ` +
      `coherence ${beforeCoherence.toFixed(3)}->${st.meanCoherence.toFixed(3)} (all=${afterCoherenceAll.toFixed(3)})`
    );
  }

  console.log(`\nSummary: ${cleanStates.length} glyphs recomputed, ${strokeCountFixed} stroke counts corrected, ${totalOutliersRemoved} outliers removed.`);
  if (dryRun) return;

  if (sqlOutPath) {
    const sql = cleanStates.map(buildUpsertSql).join('\n') + '\n';
    fs.writeFileSync(sqlOutPath, sql, 'utf8');
    console.log(`Wrote ${cleanStates.length} SQL statements to ${sqlOutPath}`);
  }

  if (targetUrl) {
    for (let i = 0; i < cleanStates.length; i += 40) {
      const batch = cleanStates.slice(i, i + 40);
      const res = await fetch(`${targetUrl}/api/admin/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ mode: 'snapshot', glyphs: batch }),
      });
      const out = await res.json();
      if (!res.ok || !out.ok) throw new Error(`Import batch failed (${res.status}): ${JSON.stringify(out)}`);
      console.log(`Uploaded batch ${Math.floor(i / 40) + 1}: ${out.importedGlyphs} glyphs`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
