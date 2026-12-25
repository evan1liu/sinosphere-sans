#!/usr/bin/env node
/**
 * Detect & recompute low-count glyphs hijacked by cursive scribbles or fewer-stroke ties.
 * Usage: node scripts/recompute-scribbles.mjs [--dry-run | --apply] [--remote | --local] [--chars 鱗,鶫] [--limit N]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeStrokeGeometry, parseOrderKey, recomputeGlyphFromDrawings, shapeSimilarity } from '../shared/averaging.js';

const DEFAULT_WRANGLER = '/Users/evanliu/agenticaiuw/hub/node_modules/.bin/wrangler';
const WRANGLER = process.env.WRANGLER_BIN || (fs.existsSync(DEFAULT_WRANGLER) ? DEFAULT_WRANGLER : 'wrangler');

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const getArg = (f, fb = '') => {
  const i = args.indexOf(f);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fb;
};

if (hasFlag('--help') || hasFlag('-h')) {
  console.log(`Usage: node scripts/recompute-scribbles.mjs [--dry-run | --apply] [options]
  --dry-run           Inspect and report fixes without modifying D1 (default)
  --apply             Apply batched UPDATE statements to D1
  --remote / --local  Target remote D1 (default) or local D1
  --chars <list>      Comma-separated chars or glyph IDs (e.g. 鱗,鶫,U+9C57)
  --limit <n>         Cap number of candidate glyphs processed
  --min-count <n>     Min glyph drawing_count to scan (default: 2)
  --max-count <n>     Max glyph drawing_count to scan (default: 8; 0 = unlimited)
  --all-drifted       Inspect all glyphs in range (not just gap/high-score) to fix bimodal/online drift
  --min-gap <n>       Min (max_raw_strokes - glyph.stroke_count) gap (default: 3)
  --min-score <n>     Min mean-stroke scribbleScore trigger (default: 550)
  --batch-size <n>    UPDATE statements per wrangler --file batch (default: 30)
  --delay-ms <n>      Delay between remote D1 calls in ms (default: 450)`);
  process.exit(0);
}

const applyMode = hasFlag('--apply') && !hasFlag('--dry-run');
const targetFlag = hasFlag('--local') ? '--local' : '--remote';
const charsFilter = getArg('--chars');
const allDrifted = hasFlag('--all-drifted');
const minCount = Math.max(1, Number(getArg('--min-count', allDrifted ? '9' : '2')) || 2);
const maxCount = Number(getArg('--max-count', allDrifted ? '0' : '8')) || 0;
const limit = Number(getArg('--limit', '0')) || 0;
const minGap = Math.max(1, Number(getArg('--min-gap', '3')) || 3);
const minScore = Number(getArg('--min-score', '550')) || 550;
const applyBatchSize = Math.max(1, Number(getArg('--batch-size', '30')) || 30);
const delayMs = Number(getArg('--delay-ms', targetFlag === '--remote' ? '450' : '0')) || 0;

const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
const sqlLit = (s) => `'${String(s ?? '').replace(/'/g, "''")}'`;
const charToGlyphId = (ch) => (ch ? `U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}` : '');
const parseJson = (s, fb = null) => {
  if (typeof s !== 'string') return s ?? fb;
  try { return JSON.parse(s); } catch { return fb; }
};

async function runWranglerWithRetry(wArgs, maxBuffer = 128 * 1024 * 1024) {
  const backoffs = [4000, 8000, 14000, 20000, 30000];
  for (let attempt = 0; ; attempt++) {
    try {
      const out = execFileSync(WRANGLER, wArgs, { encoding: 'utf8', maxBuffer, stdio: ['ignore', 'pipe', 'pipe'] });
      if (delayMs > 0) await sleep(delayMs);
      return out;
    } catch (err) {
      const msg = `${err.stdout || ''}\n${err.stderr || ''}\n${err.message || ''}`;
      const retryable = /7429|overloaded|Too many resources|SQLITE_BUSY|503|502|429|ETIMEDOUT/i.test(msg);
      if (!retryable || attempt >= backoffs.length) throw err;
      const wait = backoffs[attempt];
      console.error(`  [D1 busy/7429] retrying in ${wait / 1000}s (attempt ${attempt + 1}/${backoffs.length})...`);
      await sleep(wait);
    }
  }
}

async function d1Query(sql) {
  const out = await runWranglerWithRetry(['d1', 'execute', 'DB', targetFlag, '--yes', '--json', '--command', sql]);
  const parsed = JSON.parse(out);
  return Array.isArray(parsed) ? parsed.flatMap((r) => r.results || []) : [];
}

async function d1ExecFile(sqlText) {
  const tmpFile = path.join(os.tmpdir(), `sinosphere-scribbles-${process.pid}-${Date.now()}.sql`);
  fs.writeFileSync(tmpFile, sqlText, 'utf8');
  try {
    await runWranglerWithRetry(['d1', 'execute', 'DB', targetFlag, '--yes', '--file', tmpFile], 32 * 1024 * 1024);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

function toAtlasEntry(state) {
  const compact = (state.meanStrokes || []).map((s) => s.map(([x, y]) => [Math.round(x), Math.round(y)]));
  const sc = state.strokeCount || compact.length;
  const vc = Object.keys(state.orderVariants || {}).filter((k) => !sc || parseOrderKey(k).length === sc).length;
  const v = Number(state.algoVersion) || 0;
  return { n: state.drawingCount, s: compact, o: state.consensusOrder, sh: state.dominantShare, vc, ...(v > 0 ? { v } : {}), u: state.updatedAt };
}

function buildUpdateSql(state) {
  return (
    `UPDATE glyphs SET drawing_count=MAX(drawing_count,${Number(state.drawingCount) || 0}),` +
    `stroke_count=${Number(state.strokeCount) || 0},dominant_group_key=${sqlLit(state.dominantGroupKey)},` +
    `mean_strokes_json=${sqlLit(JSON.stringify(state.meanStrokes))},groups_json=${sqlLit(JSON.stringify(state.groups))},` +
    `consensus_order_json=${sqlLit(JSON.stringify(state.consensusOrder))},dominant_share=${Number(state.dominantShare) || 100},` +
    `order_variants_json=${sqlLit(JSON.stringify(state.orderVariants))},order_timeline_json=${sqlLit(JSON.stringify(state.orderTimeline))},` +
    `atlas_json=${sqlLit(JSON.stringify(toAtlasEntry(state)))},version=version+1,updated_at=${sqlLit(state.updatedAt)} ` +
    `WHERE glyph_id=${sqlLit(state.glyphId)};`
  );
}

async function fetchLowCountGlyphs(filterIds) {
  const rows = [];
  if (filterIds) {
    for (let i = 0; i < filterIds.length; i += 80) {
      const list = filterIds.slice(i, i + 80).map(sqlLit).join(',');
      rows.push(...(await d1Query(
        `SELECT glyph_id, char, drawing_count, stroke_count, mean_strokes_json FROM glyphs WHERE glyph_id IN (${list}) AND stroke_count > 0;`
      )));
    }
    return rows;
  }
  let lastId = '';
  const countClause = maxCount > 0 ? `drawing_count BETWEEN ${minCount} AND ${maxCount}` : `drawing_count >= ${minCount}`;
  while (true) {
    const batch = await d1Query(
      `SELECT glyph_id, char, drawing_count, stroke_count, mean_strokes_json FROM glyphs ` +
      `WHERE ${countClause} AND stroke_count > 0 AND glyph_id > ${sqlLit(lastId)} ORDER BY glyph_id LIMIT 2500;`
    );
    if (!batch.length) break;
    rows.push(...batch);
    lastId = batch[batch.length - 1].glyph_id;
    if (batch.length < 2500) break;
  }
  return rows;
}

async function fetchStrokeGapIds(filterIds) {
  if (filterIds || allDrifted) return new Map();
  const countClause = maxCount > 0 ? `g.drawing_count BETWEEN ${minCount} AND ${maxCount}` : `g.drawing_count >= ${minCount}`;
  const gapRows = await d1Query(
    `SELECT g.glyph_id, MAX(json_array_length(d.strokes_json)) AS max_s ` +
    `FROM glyphs g JOIN drawings d ON d.glyph_id = g.glyph_id ` +
    `WHERE ${countClause} AND g.stroke_count > 0 GROUP BY g.glyph_id ` +
    `HAVING MAX(json_array_length(d.strokes_json)) >= g.stroke_count + ${minGap} ` +
    `OR (g.stroke_count <= 4 AND MAX(json_array_length(d.strokes_json)) >= g.stroke_count + 2);`
  );
  if (targetFlag === '--remote') await sleep(4000);
  return new Map(gapRows.map((r) => [r.glyph_id, Number(r.max_s) || 0]));
}

async function fetchDrawingsByGlyph(glyphIds) {
  const byGlyph = new Map();
  const chunkSize = allDrifted ? 25 : 60;
  const totalBatches = Math.ceil(glyphIds.length / chunkSize);
  for (let i = 0; i < glyphIds.length; i += chunkSize) {
    const list = glyphIds.slice(i, i + chunkSize).map(sqlLit).join(',');
    const rows = await d1Query(
      `SELECT glyph_id, owner_id, session_id, region, strokes_json, created_at FROM drawings WHERE glyph_id IN (${list}) AND owner_id != 'migrated' ORDER BY glyph_id, created_at DESC;`
    );
    for (const r of rows) {
      let arr = byGlyph.get(r.glyph_id);
      if (!arr) { arr = []; byGlyph.set(r.glyph_id, arr); }
      if (arr.length < 120) {
        arr.push({
          ownerId: r.owner_id || '',
          sessionId: r.session_id || '',
          strokes: parseJson(r.strokes_json, null),
          region: r.region || 'other',
          createdAt: r.created_at || null,
        });
      }
    }
    const batchNum = Math.floor(i / chunkSize) + 1;
    if (totalBatches >= 10 && (batchNum % 15 === 0 || batchNum === totalBatches)) {
      console.error(`  fetched drawings batch ${batchNum}/${totalBatches} (${byGlyph.size} glyphs)`);
    }
  }
  for (const arr of byGlyph.values()) arr.reverse();
  return byGlyph;
}

async function main() {
  console.log(`[recompute-scribbles] mode=${applyMode ? 'APPLY' : 'DRY-RUN'} target=${targetFlag} minGap=${minGap} minScore=${minScore}`);
  const filterIds = charsFilter
    ? [...new Set(charsFilter.split(',').map((t) => t.trim()).filter(Boolean).map((t) =>
        /^U\+[0-9A-Fa-f]{4,6}$/.test(t) ? t.toUpperCase() : charToGlyphId(t)
      ))]
    : null;

  const lowGlyphs = await fetchLowCountGlyphs(filterIds);
  const gapMap = await fetchStrokeGapIds(filterIds);
  const candidates = [];
  let byGap = 0, byScore = 0, byBoth = 0;

  for (const row of lowGlyphs) {
    const meanStrokes = parseJson(row.mean_strokes_json, []);
    const beforeGeom = analyzeStrokeGeometry(meanStrokes);
    const hasGap = gapMap.has(row.glyph_id);
    const hasHighScore = beforeGeom.scribbleScore > minScore;
    if (!filterIds && !allDrifted && !hasGap && !hasHighScore) continue;
    if (hasGap && hasHighScore) byBoth++;
    else if (hasGap) byGap++;
    else if (hasHighScore) byScore++;
    candidates.push({ row, meanStrokes, beforeGeom, maxRawStrokes: gapMap.get(row.glyph_id) || 0 });
  }

  candidates.sort((a, b) => b.beforeGeom.scribbleScore - a.beforeGeom.scribbleScore || (b.maxRawStrokes - b.row.stroke_count) - (a.maxRawStrokes - a.row.stroke_count));
  const selected = limit > 0 ? candidates.slice(0, limit) : candidates;
  console.log(`Scanned ${lowGlyphs.length} low-count glyphs -> ${candidates.length} candidates (gap-only=${byGap}, score-only=${byScore}, both=${byBoth}; processing=${selected.length})`);

  const drawingsMap = await fetchDrawingsByGlyph(selected.map((c) => c.row.glyph_id));
  const fixes = [];
  let allInvalidSkipped = 0, strokeUp = 0, strokeDown = 0, scribblesRejected = 0, highScoreCleaned = 0;

  for (const { row, meanStrokes, beforeGeom } of selected) {
    const rawDrawings = drawingsMap.get(row.glyph_id) || [];
    if (!rawDrawings.length) continue;
    if (allDrifted && rawDrawings.length < Math.min(20, Math.ceil((Number(row.drawing_count) || 0) * 0.4))) continue;
    const beforeCount = Number(row.stroke_count) || 0;
    const preservedCount = Math.max(Number(row.drawing_count) || 0, rawDrawings.length);
    const result = recomputeGlyphFromDrawings({ id: row.glyph_id, char: row.char }, rawDrawings, { drawingCount: preservedCount });
    const st = result.recomputeStats;
    if (result.strokeCount === 0) { allInvalidSkipped++; continue; }

    const afterGeom = analyzeStrokeGeometry(result.meanStrokes);
    const rejected = st.totalRaw - st.validCount;
    const strokeChanged = result.strokeCount !== beforeCount;
    const scoreImproved = beforeGeom.scribbleScore > minScore && afterGeom.scribbleScore < beforeGeom.scribbleScore - 40;
    const sim = shapeSimilarity(meanStrokes, result.meanStrokes);
    const shapeCleaned = allDrifted
      ? sim < 0.94 || (st.bucketOutliersRemoved > 0 && sim < 0.97)
      : (rejected > 0 || st.bucketOutliersRemoved > 0) && sim < 0.92;
    if (!strokeChanged && !scoreImproved && !shapeCleaned) continue;

    if (result.strokeCount > beforeCount) strokeUp++;
    else if (result.strokeCount < beforeCount) strokeDown++;
    if (rejected > 0) scribblesRejected += rejected;
    if (scoreImproved) highScoreCleaned++;

    fixes.push({
      glyphId: row.glyph_id, char: row.char, n: preservedCount, beforeCount, afterCount: result.strokeCount,
      beforeScore: Math.round(beforeGeom.scribbleScore), afterScore: Math.round(afterGeom.scribbleScore),
      valid: st.validCount, totalRaw: st.totalRaw, sim, state: result,
    });
  }

  fixes.sort((a, b) => ((b.beforeScore - b.afterScore) + (b.afterCount - b.beforeCount) * 40) - ((a.beforeScore - a.afterScore) + (a.afterCount - a.beforeCount) * 40));
  console.log(`\nFixable glyphs: ${fixes.length} (strokeUp=${strokeUp}, strokeDown=${strokeDown}, scribblesRejected=${scribblesRejected}, highScoreCleaned=${highScoreCleaned}, allInvalidSkipped=${allInvalidSkipped})`);
  for (const f of fixes.slice(0, 40)) {
    console.log(`  ${f.char} (${f.glyphId}): n=${f.n} strokes ${f.beforeCount}->${f.afterCount} scribble ${f.beforeScore}->${f.afterScore} valid=${f.valid}/${f.totalRaw} sim=${f.sim.toFixed(3)}`);
  }

  if (!applyMode) {
    console.log('\nDry-run complete. Re-run with --apply to write batched SQL updates to D1.');
    return;
  }
  let applied = 0;
  for (let i = 0; i < fixes.length; i += applyBatchSize) {
    const batch = fixes.slice(i, i + applyBatchSize);
    await d1ExecFile(batch.map((f) => buildUpdateSql(f.state)).join('\n') + '\n');
    applied += batch.length;
    console.log(`Applied batch ${Math.floor(i / applyBatchSize) + 1}: ${applied}/${fixes.length} glyphs`);
  }
  console.log(`\nDone! Updated ${applied} glyphs in D1.`);
}

main().catch((err) => {
  console.error(err?.stderr || err?.stdout || err);
  process.exit(1);
});
