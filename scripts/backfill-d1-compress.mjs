#!/usr/bin/env node
/**
 * Safe, throttled, resumable D1 lossless compression backfill (dry-run by default).
 *
 * Usage:
 *   node scripts/backfill-d1-compress.mjs --phase=glyphs [--apply] [--batch=150] [--pause-ms=250] [--cursor=U+0000] [--limit=0]
 *   node scripts/backfill-d1-compress.mjs --phase=drawings [--apply] [--batch=250] [--pause-ms=250] [--cursor=0] [--limit=0]
 *   node scripts/backfill-d1-compress.mjs --phase=all --sqlite ./local.db --apply
 *
 * Backends: --sqlite <path> | Cloudflare D1 REST API (CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN) | --wrangler (default)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  bytesToHex, decodeGroupsPayload, decodeStrokesPayload, encodeGroupsBlob,
  encodeStrokesBlob, isBinaryCodecPayload, slimOrderTimelineForStorage, toByteArray,
} from '../src/lib/domain/strokeCodec.ts';

const DEFAULT_DB_NAME = 'sinosphere-sans';
const DEFAULT_DB_ID = 'a16e3bdf-df66-4993-91d4-93aca64daaa7';
const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
const sqlStr = (s) => `'${String(s).replace(/'/g, "''")}'`;
const byteLen = (v) => (typeof v === 'string' ? Buffer.byteLength(v, 'utf8') : (toByteArray(v)?.byteLength ?? 0));
const fmtMB = (b) => `${(b / (1024 * 1024)).toFixed(2)} MB`;

function maxStrokeErr(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return Infinity;
  let worst = 0;
  for (let s = 0; s < a.length; s++) {
    if (a[s].length !== b[s].length) return Infinity;
    for (let i = 0; i < a[s].length; i++) {
      const dx = Math.abs(Math.round(a[s][i][0] * 10) / 10 - b[s][i][0]);
      const dy = Math.abs(Math.round(a[s][i][1] * 10) / 10 - b[s][i][1]);
      if (dx > worst) worst = dx;
      if (dy > worst) worst = dy;
    }
  }
  return worst;
}

function slimAtlasString(rawAtlas) {
  if (typeof rawAtlas !== 'string' || !rawAtlas) return '{}';
  try {
    const parsed = JSON.parse(rawAtlas);
    const v = Number(parsed?.v) || 0;
    return v > 0 ? JSON.stringify({ v }) : '{}';
  } catch { return '{}'; }
}

function parseWranglerJson(out) {
  const trimmed = String(out || '').trim();
  if (!trimmed) return [];
  try { return JSON.parse(trimmed); } catch { /* fall through to extract JSON after wrangler progress lines */ }
  const m = trimmed.match(/(?:^|\r?\n)(\[\s*\r?\n\s*\{[\s\S]*\])\s*$/);
  if (m) return JSON.parse(m[1]);
  const idx = trimmed.indexOf('\n[');
  if (idx >= 0) return JSON.parse(trimmed.slice(idx + 1));
  throw new Error(`Could not parse wrangler JSON output: ${trimmed.slice(0, 200)}`);
}

function createExecutor({ sqlitePath, dbName, dbId, useWrangler }) {
  if (sqlitePath) {
    const db = new DatabaseSync(sqlitePath);
    return {
      query: async (sql) => db.prepare(sql).all(),
      execBatch: async (stmts) => {
        if (stmts.length === 0) return;
        db.exec(`BEGIN;\n${stmts.join('\n')}\nCOMMIT;`);
      },
      close: () => db.close(),
    };
  }
  const acct = process.env.CLOUDFLARE_ACCOUNT_ID || '';
  const token = process.env.CLOUDFLARE_API_TOKEN || '';
  if (!useWrangler && acct && token) {
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${acct}/d1/database/${dbId}/query`;
    const runHttp = async (sql) => {
      for (let attempt = 1; ; attempt++) {
        try {
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ sql }),
          });
          const json = await res.json();
          if (!res.ok || !json?.success) throw new Error(`D1 API error: ${JSON.stringify(json?.errors || json)}`);
          return json.result?.[0]?.results || [];
        } catch (err) {
          if (attempt >= 4) throw err;
          await sleep(1000 * Math.pow(2, attempt - 1));
        }
      }
    };
    return {
      query: runHttp,
      execBatch: async (stmts) => { if (stmts.length > 0) await runHttp(stmts.join('\n')); },
      close: () => {},
    };
  }
  const localWrangler = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../node_modules/.bin/wrangler');
  const bin = fs.existsSync(localWrangler) ? localWrangler : 'npx';
  const baseArgs = bin === 'npx' ? ['wrangler'] : [];
  const runWrangler = async (sql, isFile) => {
    for (let attempt = 1; ; attempt++) {
      const args = [...baseArgs, 'd1', 'execute', dbName, '--remote', '--json'];
      let tmp = null;
      try {
        if (isFile) {
          tmp = path.join(os.tmpdir(), `d1-compress-${process.pid}-${Date.now()}.sql`);
          fs.writeFileSync(tmp, sql, 'utf8');
          args.push('--file', tmp);
        } else {
          args.push('--command', sql);
        }
        const out = execFileSync(bin, args, {
          encoding: 'utf8',
          maxBuffer: 64 * 1024 * 1024,
          env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' },
        });
        const parsed = parseWranglerJson(out);
        return Array.isArray(parsed) ? (parsed[0]?.results || []) : (parsed?.results || []);
      } catch (err) {
        if (attempt >= 4) throw err;
        await sleep(1000 * Math.pow(2, attempt - 1));
      } finally { if (tmp) fs.rmSync(tmp, { force: true }); }
    }
  };
  return {
    query: (sql) => runWrangler(sql, false),
    execBatch: async (stmts) => { if (stmts.length > 0) await runWrangler(stmts.join('\n'), true); },
    close: () => {},
  };
}

export async function runBackfill(opts = {}) {
  const {
    phase = 'glyphs', apply = false, batchSize = phase === 'drawings' ? 250 : 150,
    pauseMs = 250, startCursor = '', limit = 0, sqlitePath = '',
    dbName = DEFAULT_DB_NAME, dbId = DEFAULT_DB_ID, useWrangler = false, silent = false,
  } = opts;
  const log = (...a) => { if (!silent) console.log(...a); };
  const exec = createExecutor({ sqlitePath, dbName, dbId, useWrangler });
  const summary = {
    glyphs: {
      scanned: 0, updated: 0, skipped: 0, bytesBefore: 0, bytesAfter: 0,
      groupsBefore: 0, groupsAfter: 0, tlBefore: 0, tlAfter: 0, atlasBefore: 0, atlasAfter: 0,
      lastCursor: '',
    },
    drawings: { scanned: 0, updated: 0, skipped: 0, bytesBefore: 0, bytesAfter: 0, lastCursor: 0 },
  };
  try {
    if (phase === 'glyphs' || phase === 'all') {
      let cursor = phase === 'glyphs' ? String(startCursor || '') : '';
      const s = summary.glyphs;
      while (true) {
        const take = limit > 0 ? Math.min(batchSize, limit - s.scanned) : batchSize;
        if (take <= 0) break;
        const rows = await exec.query(
          `SELECT glyph_id, version, groups_json, order_timeline_json, atlas_json FROM glyphs WHERE glyph_id > ${sqlStr(cursor)} ORDER BY glyph_id ASC LIMIT ${take}`
        );
        if (rows.length === 0) break;
        const stmts = [];
        let cBefore = 0, cAfter = 0, cUpd = 0;
        for (const row of rows) {
          s.scanned++; cursor = String(row.glyph_id); s.lastCursor = cursor;
          const gBefore = byteLen(row.groups_json), tlBefore = byteLen(row.order_timeline_json), atBefore = byteLen(row.atlas_json);
          const alreadyBin = isBinaryCodecPayload(row.groups_json);
          const nextAtlas = slimAtlasString(row.atlas_json);
          let rawTl = [];
          try { rawTl = typeof row.order_timeline_json === 'string' ? JSON.parse(row.order_timeline_json) : []; } catch { rawTl = []; }
          const nextTl = JSON.stringify(slimOrderTimelineForStorage(rawTl));
          const needsGroups = !alreadyBin;
          const needsTl = typeof row.order_timeline_json === 'string' && nextTl !== row.order_timeline_json;
          const needsAtlas = typeof row.atlas_json === 'string' && nextAtlas !== row.atlas_json;
          if (!needsGroups && !needsTl && !needsAtlas) { s.skipped++; continue; }

          const groupsObj = await decodeGroupsPayload(row.groups_json);
          const encodedGroups = needsGroups ? await encodeGroupsBlob(groupsObj) : toByteArray(row.groups_json);
          if (needsGroups) {
            const check = await decodeGroupsPayload(encodedGroups);
            for (const [k, g] of Object.entries(groupsObj)) {
              const expN = Number.isFinite(g.n) ? g.n : 0;
              const expC = typeof g.count === 'number' && Number.isFinite(g.count) ? g.count : undefined;
              if (!check[k] || check[k].n !== expN || check[k].count !== expC || maxStrokeErr(g.sum, check[k].sum) !== 0) {
                throw new Error(`Bit-exact verification failed for glyph ${cursor} group ${k}`);
              }
            }
          }
          const gAfter = encodedGroups.byteLength, tlAfter = Buffer.byteLength(nextTl, 'utf8'), atAfter = Buffer.byteLength(nextAtlas, 'utf8');
          s.groupsBefore += gBefore; s.groupsAfter += gAfter;
          s.tlBefore += tlBefore; s.tlAfter += tlAfter;
          s.atlasBefore += atBefore; s.atlasAfter += atAfter;
          cBefore += gBefore + tlBefore + atBefore; cAfter += gAfter + tlAfter + atAfter; cUpd++;
          if (apply) {
            stmts.push(
              `UPDATE glyphs SET groups_json = X'${bytesToHex(encodedGroups)}', order_timeline_json = ${sqlStr(nextTl)}, atlas_json = ${sqlStr(nextAtlas)} WHERE glyph_id = ${sqlStr(cursor)} AND version = ${Number(row.version) || 0};`
            );
          }
        }
        if (apply && stmts.length > 0) await exec.execBatch(stmts);
        s.updated += cUpd; s.bytesBefore += cBefore; s.bytesAfter += cAfter;
        const ratio = cAfter > 0 ? (cBefore / cAfter).toFixed(2) : '1.00';
        log(`[glyphs${apply ? '' : ' DRY-RUN'}] cursor=${cursor} scanned=${s.scanned} upd=${cUpd} chunk=${(cBefore / 1024).toFixed(1)}KB -> ${(cAfter / 1024).toFixed(1)}KB (${ratio}x) totalSaved=${fmtMB(s.bytesBefore - s.bytesAfter)}`);
        if (rows.length < take) break;
        await sleep(pauseMs);
      }
    }

    if (phase === 'drawings' || phase === 'all') {
      let cursor = phase === 'drawings' ? (Number(startCursor) || 0) : 0;
      const s = summary.drawings;
      while (true) {
        const take = limit > 0 ? Math.min(batchSize, limit - s.scanned) : batchSize;
        if (take <= 0) break;
        const rows = await exec.query(
          `SELECT rowid, id, strokes_json, stroke_count FROM drawings WHERE rowid > ${cursor} AND ((typeof(strokes_json) = 'text' AND strokes_json != '[]') OR stroke_count IS NULL) ORDER BY rowid ASC LIMIT ${take}`
        );
        if (rows.length === 0) break;
        const stmts = [];
        let cBefore = 0, cAfter = 0, cUpd = 0;
        for (const row of rows) {
          s.scanned++; cursor = Number(row.rowid) || cursor + 1; s.lastCursor = cursor;
          const bBefore = byteLen(row.strokes_json);
          if (isBinaryCodecPayload(row.strokes_json)) {
            if (row.stroke_count != null) { s.skipped++; continue; }
            const sc = decodeStrokesPayload(row.strokes_json).length;
            cBefore += bBefore; cAfter += bBefore; cUpd++;
            if (apply) stmts.push(`UPDATE drawings SET stroke_count = ${sc} WHERE id = ${sqlStr(row.id)} AND stroke_count IS NULL;`);
            continue;
          }
          if (row.strokes_json === '[]') {
            if (row.stroke_count != null) { s.skipped++; continue; }
            cBefore += bBefore; cAfter += bBefore; cUpd++;
            if (apply) stmts.push(`UPDATE drawings SET stroke_count = 0 WHERE id = ${sqlStr(row.id)} AND stroke_count IS NULL;`);
            continue;
          }
          let parsed = null;
          try { parsed = typeof row.strokes_json === 'string' ? JSON.parse(row.strokes_json) : null; } catch { parsed = null; }
          if (!Array.isArray(parsed) || parsed.length === 0) { s.skipped++; continue; }
          const blob = encodeStrokesBlob(parsed);
          if (maxStrokeErr(parsed, decodeStrokesPayload(blob)) !== 0) {
            throw new Error(`Bit-exact verification failed for drawing ${row.id}`);
          }
          cBefore += bBefore; cAfter += blob.byteLength; cUpd++;
          if (apply) {
            stmts.push(`UPDATE drawings SET strokes_json = X'${bytesToHex(blob)}', stroke_count = ${parsed.length} WHERE id = ${sqlStr(row.id)} AND typeof(strokes_json) = 'text';`);
          }
        }
        if (apply && stmts.length > 0) await exec.execBatch(stmts);
        s.updated += cUpd; s.bytesBefore += cBefore; s.bytesAfter += cAfter;
        const ratio = cAfter > 0 ? (cBefore / cAfter).toFixed(2) : '1.00';
        log(`[drawings${apply ? '' : ' DRY-RUN'}] rowid=${cursor} scanned=${s.scanned} upd=${cUpd} chunk=${(cBefore / 1024).toFixed(1)}KB -> ${(cAfter / 1024).toFixed(1)}KB (${ratio}x) totalSaved=${fmtMB(s.bytesBefore - s.bytesAfter)}`);
        if (rows.length < take) break;
        await sleep(pauseMs);
      }
    }
    return summary;
  } finally { exec.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const getVal = (k, fb = '') => {
    const eq = args.find((a) => a.startsWith(`${k}=`));
    if (eq) return eq.slice(k.length + 1);
    const i = args.indexOf(k);
    return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fb;
  };
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node scripts/backfill-d1-compress.mjs --phase=glyphs|drawings|all [--apply] [--batch=150] [--pause-ms=250] [--cursor=...] [--limit=0] [--sqlite=path] [--wrangler]');
    process.exit(0);
  }
  const phase = getVal('--phase', 'glyphs');
  const apply = args.includes('--apply');
  const summary = await runBackfill({
    phase, apply,
    batchSize: Number(getVal('--batch', phase === 'drawings' ? '250' : '150')) || 150,
    pauseMs: Number(getVal('--pause-ms', '250')) || 0,
    startCursor: getVal('--cursor', ''),
    limit: Number(getVal('--limit', '0')) || 0,
    sqlitePath: getVal('--sqlite', ''),
    dbName: getVal('--db-name', DEFAULT_DB_NAME),
    dbId: getVal('--database-id', DEFAULT_DB_ID),
    useWrangler: args.includes('--wrangler'),
  });
  console.log(JSON.stringify({ ok: true, mode: apply ? 'APPLY' : 'DRY-RUN', summary }, null, 2));
}
