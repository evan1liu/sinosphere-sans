import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import workerDefault, { handleApiRequest, resetWorkerCachesForTest } from '../worker/index.js';
import { ALGO_VERSION } from '../shared/averaging.js';
import { classifyArrivalKind, classifyReferrerBucket } from '../shared/arrivalMetrics.js';
import { persistHealedGlyph, reconstructGroupsFromPublicGlyph } from '../worker/store.js';

/** Minimal Cloudflare D1 adapter backed by Node's built-in SQLite for real SQL integration tests. */
function createMockD1() {
  const sqlite = new DatabaseSync(':memory:');
  const schema = fs.readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8');
  const m2 = fs.readFileSync(new URL('../migrations/0002_sessions.sql', import.meta.url), 'utf8');
  const m3 = fs.readFileSync(new URL('../migrations/0003_owner_idx.sql', import.meta.url), 'utf8');
  const m4 = fs.readFileSync(new URL('../migrations/0004_letters_and_metrics.sql', import.meta.url), 'utf8');
  const m5 = fs.readFileSync(new URL('../migrations/0005_perf_indexes.sql', import.meta.url), 'utf8');
  sqlite.exec(schema);
  sqlite.exec(m2);
  sqlite.exec(m3);
  sqlite.exec(m4);
  sqlite.exec(m5);

  function makeStmt(sql, params = []) {
    return {
      bind(...args) {
        return makeStmt(sql, args);
      },
      async first() {
        const row = sqlite.prepare(sql).get(...params);
        return row === undefined ? null : row;
      },
      async all() {
        const results = sqlite.prepare(sql).all(...params);
        return { results, success: true };
      },
      async run() {
        const info = sqlite.prepare(sql).run(...params);
        return { success: true, meta: { changes: Number(info.changes) || 0 } };
      },
      _sql: sql,
      _params: params,
    };
  }

  return {
    sqlite,
    prepare(sql) {
      return makeStmt(sql);
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) {
        if (/^\s*SELECT\b/i.test(s._sql)) {
          out.push(await s.all());
        } else {
          out.push(await s.run());
        }
      }
      return out;
    },
  };
}

const SAMPLE_SHAN = [
  [[500, 180], [500, 780]],
  [[220, 420], [220, 780], [780, 780]],
  [[780, 400], [780, 820]],
];

test('Cloudflare Worker full API lifecycle with real SQLite D1 schema', async () => {
  resetWorkerCachesForTest();
  const db = createMockD1();
  const env = { DB: db, ADMIN_IMPORT_TOKEN: 'secret-test-token' };

  // 1. Health & empty bootstrap
  const health = await handleApiRequest(new Request('https://test.local/api/health'), env);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).runtime, 'cloudflare-workers-d1');

  const b0 = await (await handleApiRequest(new Request('https://test.local/api/bootstrap'), env)).json();
  assert.equal(b0.ok, true);
  assert.equal(b0.stats.totalDrawings, 0);

  // 2. Reject invalid glyph & tiny scribble
  const badGlyph = await handleApiRequest(
    new Request('https://test.local/api/drawings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ glyphId: 'INVALID', strokes: SAMPLE_SHAN }),
    }),
    env
  );
  assert.equal(badGlyph.status, 400);

  const tiny = await handleApiRequest(
    new Request('https://test.local/api/drawings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ glyphId: 'U+5C71', strokes: [[[10, 10], [11, 11]]] }),
    }),
    env
  );
  assert.equal(tiny.status, 422);

  // 3. Submit two drawings with different stroke orders & verify tracking
  const d1Res = await handleApiRequest(
    new Request('https://test.local/api/drawings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '1.2.3.4' },
      body: JSON.stringify({ glyphId: 'U+5C71', strokes: SAMPLE_SHAN, region: 'tw', anonId: 'user_alpha1', sessionId: 'sess_tw_1' }),
    }),
    env
  );
  assert.equal(d1Res.status, 201);
  const d1 = await d1Res.json();
  assert.equal(d1.stats.totalDrawings, 1);
  assert.equal(d1.stats.totalContributors, 1);
  assert.equal(d1.glyph.groups, undefined, 'Public glyph must omit internal groups');
  assert.equal(d1.glyph.orderVariants['0-1-2'].regions.tw, 1, 'Taiwan region must be tracked as tw, not collapsed into other');

  const d2Res = await handleApiRequest(
    new Request('https://test.local/api/drawings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '1.2.3.5' },
      body: JSON.stringify({
        glyphId: 'U+5C71',
        strokes: [SAMPLE_SHAN[1], SAMPLE_SHAN[0], SAMPLE_SHAN[2]],
        region: 'cn',
        anonId: 'user_beta22',
        displayName: 'Evan',
      }),
    }),
    env
  );
  assert.equal(d2Res.status, 201);
  const d2 = await d2Res.json();
  assert.equal(d2.stats.totalDrawings, 2);
  assert.equal(d2.stats.totalContributors, 2);
  assert.equal(d2.summary.matchedOrder, '1-0-2');

  // 4. Nickname update reflects in history & contributors
  const nickRes = await handleApiRequest(
    new Request('https://test.local/api/contributor-name', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ anonId: 'user_alpha1', displayName: 'Yuki' }),
    }),
    env
  );
  assert.equal(nickRes.status, 200);

  resetWorkerCachesForTest();
  const b1 = await (await handleApiRequest(new Request('https://test.local/api/bootstrap'), env)).json();
  assert.equal(b1.stats.totalDrawings, 2);
  assert.equal(b1.stats.regionContributors.tw, 1);
  assert.equal(b1.stats.regionContributors.cn, 1);
  assert.ok(b1.atlas['U+5C71']);
  assert.deepEqual(b1.wallCredits, []);

  const hist = await (await handleApiRequest(new Request('https://test.local/api/history'), env)).json();
  assert.equal(hist.ok, true);
  assert.equal(hist.runs.length, 2);
  assert.equal(hist.runs.find((r) => r.id === 'sess_tw_1')?.charCount, 1);
  assert.equal(hist.recentActivity.length, 2);
  assert.ok(hist.recentActivity.some((a) => a.contributorName === 'Yuki'));

  // 5. Top Contributors list & per-contributor runs drill-down
  const contribList = await (await handleApiRequest(new Request('https://test.local/api/contributors'), env)).json();
  assert.equal(contribList.ok, true);
  assert.equal(contribList.contributors.length, 2);
  const yuki = contribList.contributors.find((c) => c.displayName === 'Yuki');
  assert.ok(yuki, 'Expected Yuki in top contributors');

  const yukiRuns = await (
    await handleApiRequest(new Request(`https://test.local/api/contributors/${encodeURIComponent(yuki.id)}`), env)
  ).json();
  assert.equal(yukiRuns.ok, true);
  assert.equal(yukiRuns.contributor.rank, 1);
  assert.equal(yukiRuns.contributor.totalRanked, 2);
  assert.equal(yukiRuns.runs.length, 1);
  assert.equal(yukiRuns.runs[0].id, 'sess_tw_1');
  assert.equal(yukiRuns.runs[0].items[0].glyphId, 'U+5C71');

  // 6. Current ranking endpoint (/api/rank)
  const evan = contribList.contributors.find((c) => c.displayName === 'Evan');
  assert.ok(evan, 'Expected Evan in top contributors');

  const unknownRankRes = await handleApiRequest(
    new Request('https://test.local/api/rank?ownerId=anon_unknown999'),
    env
  );
  assert.equal(unknownRankRes.status, 200);
  assert.equal(unknownRankRes.headers.get('Cache-Control'), 'no-store');
  const unknownRank = await unknownRankRes.json();
  assert.deepEqual(unknownRank, {
    ok: true,
    ranked: false,
    rank: null,
    totalRanked: 2,
    drawingCount: 0,
    drawingsToNextRank: null,
    contributor: null,
  });

  const yukiRank = await (
    await handleApiRequest(new Request(`https://test.local/api/rank?ownerId=${encodeURIComponent(yuki.id)}`), env)
  ).json();
  assert.equal(yukiRank.ok, true);
  assert.equal(yukiRank.ranked, true);
  assert.equal(yukiRank.rank, 1);
  assert.equal(yukiRank.totalRanked, 2);
  assert.equal(yukiRank.drawingCount, 1);
  assert.equal(yukiRank.drawingsToNextRank, null);
  assert.equal(yukiRank.contributor.rank, 1);
  assert.equal(yukiRank.contributor.displayName, 'Yuki');

  const evanRankBefore = await (
    await handleApiRequest(new Request(`https://test.local/api/rank?ownerId=${encodeURIComponent(evan.id)}`), env)
  ).json();
  assert.equal(evanRankBefore.ok, true);
  assert.equal(evanRankBefore.ranked, true);
  assert.equal(evanRankBefore.rank, 2);
  assert.equal(evanRankBefore.totalRanked, 2);
  assert.equal(evanRankBefore.drawingCount, 1);
  assert.ok(evanRankBefore.drawingsToNextRank >= 1);

  // Evan submits another drawing to overtake Yuki and take #1 immediately (no stale cache)
  const d3Res = await handleApiRequest(
    new Request('https://test.local/api/drawings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '1.2.3.5' },
      body: JSON.stringify({
        glyphId: 'U+5C71',
        strokes: SAMPLE_SHAN,
        region: 'cn',
        anonId: 'user_beta22',
        displayName: 'Evan',
      }),
    }),
    env
  );
  assert.equal(d3Res.status, 201);

  const evanRankAfter = await (
    await handleApiRequest(new Request(`https://test.local/api/rank?ownerId=${encodeURIComponent(evan.id)}`), env)
  ).json();
  assert.equal(evanRankAfter.rank, 1);
  assert.equal(evanRankAfter.drawingCount, 2);
  assert.equal(evanRankAfter.drawingsToNextRank, null);

  const yukiRankAfter = await (
    await handleApiRequest(new Request(`https://test.local/api/rank?ownerId=${encodeURIComponent(yuki.id)}`), env)
  ).json();
  assert.equal(yukiRankAfter.rank, 2);
  assert.equal(yukiRankAfter.drawingCount, 1);
  assert.equal(yukiRankAfter.drawingsToNextRank, 1);
});

test('/api/rank validates ownerId, handles zero-drawing rows, and computes exact overtake distance', async () => {
  resetWorkerCachesForTest();
  const db = createMockD1();
  const env = { DB: db, ADMIN_IMPORT_TOKEN: 'secret-test-token' };

  // Invalid ownerId parameters -> 400
  const missing = await handleApiRequest(new Request('https://test.local/api/rank'), env);
  assert.equal(missing.status, 400);
  const empty = await handleApiRequest(new Request('https://test.local/api/rank?ownerId='), env);
  assert.equal(empty.status, 400);
  const tooLong = await handleApiRequest(
    new Request(`https://test.local/api/rank?ownerId=${'a'.repeat(65)}`),
    env
  );
  assert.equal(tooLong.status, 400);

  // Nickname set without any drawings -> wall_credits row has drawing_count = 0 (still unranked)
  await handleApiRequest(
    new Request('https://test.local/api/contributor-name', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ anonId: 'lurker_01', displayName: 'Lurker' }),
    }),
    env
  );

  // Seed two ranked users with a multi-drawing gap (Leader: 4, Challenger: 2)
  await handleApiRequest(
    new Request('https://test.local/api/admin/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret-test-token' },
      body: JSON.stringify({
        mode: 'snapshot',
        wallCredits: [
          { id: 'anon_leader_01', displayName: 'Leader', isAnonymous: false, region: 'tw_hk', drawingCount: 4, updatedAt: '2026-01-01T00:00:00.000Z' },
          { id: 'anon_chall_02', displayName: 'Challenger', isAnonymous: false, region: 'jp', drawingCount: 2, updatedAt: '2026-01-01T00:00:00.000Z' },
        ],
      }),
    }),
    env
  );

  const lurkerRank = await (
    await handleApiRequest(new Request('https://test.local/api/rank?ownerId=anon_lurker_01'), env)
  ).json();
  assert.equal(lurkerRank.ranked, false);
  assert.equal(lurkerRank.rank, null);
  assert.equal(lurkerRank.totalRanked, 2);
  assert.equal(lurkerRank.drawingCount, 0);
  assert.equal(lurkerRank.drawingsToNextRank, null);
  assert.equal(lurkerRank.contributor, null);

  const challBefore = await (
    await handleApiRequest(new Request('https://test.local/api/rank?ownerId=anon_chall_02'), env)
  ).json();
  assert.equal(challBefore.rank, 2);
  assert.equal(challBefore.drawingsToNextRank, 2);

  // Submitting exactly drawingsToNextRank (2) drawings reaches 4 with newer updated_at -> overtakes Leader to #1
  for (let i = 0; i < challBefore.drawingsToNextRank; i++) {
    const res = await handleApiRequest(
      new Request('https://test.local/api/drawings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '2.3.4.5' },
        body: JSON.stringify({
          glyphId: 'U+5C71',
          strokes: SAMPLE_SHAN,
          region: 'jp',
          anonId: 'chall_02',
          displayName: 'Challenger',
        }),
      }),
      env
    );
    assert.equal(res.status, 201);
  }

  const challAfter = await (
    await handleApiRequest(new Request('https://test.local/api/rank?ownerId=anon_chall_02'), env)
  ).json();
  assert.equal(challAfter.rank, 1);
  assert.equal(challAfter.drawingCount, 4);
  assert.equal(challAfter.drawingsToNextRank, null);

  const leaderAfter = await (
    await handleApiRequest(new Request('https://test.local/api/rank?ownerId=anon_leader_01'), env)
  ).json();
  assert.equal(leaderAfter.rank, 2);
  assert.equal(leaderAfter.drawingCount, 4);
  assert.equal(leaderAfter.drawingsToNextRank, 1);
  assert.equal(leaderAfter.contributor.region, 'tw');
});

test('Admin import enforces auth, seeds snapshot with exact group weights, and deduplicates raw drawings', async () => {
  resetWorkerCachesForTest();
  const db = createMockD1();
  const env = { DB: db, ADMIN_IMPORT_TOKEN: 'top-secret-123' };

  const unauth = await handleApiRequest(
    new Request('https://test.local/api/admin/import', { method: 'POST', body: '{}' }),
    env
  );
  assert.equal(unauth.status, 401);

  // Snapshot import with reconstructed groups
  const groups = reconstructGroupsFromPublicGlyph({
    glyphId: 'U+5C71',
    drawingCount: 50,
    meanStrokes: SAMPLE_SHAN,
  });
  assert.ok(groups['3'].n > 4.99 && groups['3'].n <= 5.0);

  const snapRes = await handleApiRequest(
    new Request('https://test.local/api/admin/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer top-secret-123' },
      body: JSON.stringify({
        mode: 'snapshot',
        totalContributors: 200,
        glyphs: [{ glyphId: 'U+5C71', char: '山', drawingCount: 50, strokeCount: 3, meanStrokes: SAMPLE_SHAN, consensusOrder: [0, 1, 2], dominantShare: 80 }],
        wallCredits: [{ id: 'anon_top1', displayName: 'Mina', isAnonymous: false, region: 'jp', drawingCount: 50 }],
      }),
    }),
    env
  );
  assert.equal(snapRes.status, 200);
  const snapBody = await snapRes.json();
  assert.deepEqual(snapBody.updatedGlyphIds, ['U+5C71']);

  // Re-importing a lower drawingCount snapshot must preserve MAX(existing, incoming) so live counts never dip
  const lowerSnap = await handleApiRequest(
    new Request('https://test.local/api/admin/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer top-secret-123' },
      body: JSON.stringify({
        mode: 'snapshot',
        glyphs: [{ glyphId: 'U+5C71', char: '山', drawingCount: 12, strokeCount: 3, meanStrokes: SAMPLE_SHAN, consensusOrder: [0, 1, 2], dominantShare: 85 }],
      }),
    }),
    env
  );
  assert.equal(lowerSnap.status, 200);
  const b = await (await handleApiRequest(new Request('https://test.local/api/bootstrap'), env)).json();
  assert.equal(b.stats.totalDrawings, 50);
  const sumRegions = Object.values(b.stats.regionContributors).reduce((s, v) => s + v, 0);
  assert.equal(b.stats.totalContributors, sumRegions, 'totalContributors must strictly equal sum of regionContributors');
  assert.equal(b.stats.totalContributors, 1);

  // Idempotent raw drawings import
  const drawPayload = {
    mode: 'drawings',
    drawings: [{ id: 'fs_doc_1', glyphId: 'U+5C71', strokes: SAMPLE_SHAN, region: 'hk', contributorName: 'Kai' }],
  };
  const r1 = await (
    await handleApiRequest(
      new Request('https://test.local/api/admin/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer top-secret-123' },
        body: JSON.stringify(drawPayload),
      }),
      env
    )
  ).json();
  assert.equal(r1.imported, 1);

  const r2 = await (
    await handleApiRequest(
      new Request('https://test.local/api/admin/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer top-secret-123' },
        body: JSON.stringify(drawPayload),
      }),
      env
    )
  ).json();
  assert.equal(r2.imported, 0);
  assert.equal(r2.skipped, 1);
});

test('worker default.fetch redirects to CANONICAL_ORIGIN and ss_uid cookie restores identity across wipes', async () => {
  resetWorkerCachesForTest();
  const db = createMockD1();
  const env = { DB: db, CANONICAL_ORIGIN: 'https://sinosphere-sans.com' };
  const pageRes = await workerDefault.fetch(new Request('https://old.workers.dev/?lang=ja'), env);
  assert.equal(pageRes.status, 302);
  assert.equal(pageRes.headers.get('location'), 'https://sinosphere-sans.com/?lang=ja');
  assert.equal((await (await workerDefault.fetch(new Request('https://old.workers.dev/api/health'), env)).json()).ok, true);

  const d1 = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ glyphId: 'U+5C71', strokes: SAMPLE_SHAN, region: 'tw', anonId: 'orig_user_01' }),
  }), env);
  assert.equal(d1.status, 201);
  assert.match(d1.headers.get('set-cookie') || '', /ss_uid=orig_user_01;.*Max-Age=34560000;.*SameSite=Lax;.*Secure/);

  const idRes = await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/identity?anonId=fresh_wiped_99', { headers: { Cookie: 'ss_uid=orig_user_01' } }), env)).json();
  assert.equal(idRes.anonId, 'orig_user_01');

  const rankRes = await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/rank?ownerId=anon_fresh_wiped_99', { headers: { Cookie: 'ss_uid=orig_user_01' } }), env)).json();
  assert.equal(rankRes.ranked, true);
  assert.equal(rankRes.resolvedAnonId, 'orig_user_01');
});

test('/api/bootstrap returns lightweight counts + top atlas and /api/atlas serves on-demand glyph batches', async () => {
  resetWorkerCachesForTest();
  const db = createMockD1();
  const env = { DB: db, ADMIN_IMPORT_TOKEN: 'tok' };

  await handleApiRequest(
    new Request('https://test.local/api/drawings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ glyphId: 'U+5C71', strokes: SAMPLE_SHAN, region: 'tw', anonId: 'batch_u1' }),
    }),
    env
  );

  resetWorkerCachesForTest();
  const boot = await (await handleApiRequest(new Request('https://test.local/api/bootstrap'), env)).json();
  assert.equal(boot.ok, true);
  assert.equal(boot.counts['U+5C71'], 1);
  assert.equal(boot.stats.uniqueDrawn, 1);
  assert.ok(boot.atlas['U+5C71']?.s?.length > 0);

  const batch = await (
    await handleApiRequest(new Request('https://test.local/api/atlas?ids=U%2B5C71,INVALID,U%2B9999'), env)
  ).json();
  assert.equal(batch.ok, true);
  assert.equal(batch.atlas['U+5C71']?.n, 1);
  assert.ok(batch.atlas['U+5C71']?.s?.length > 0);
  assert.equal(batch.atlas['INVALID'], undefined);
});

test('POST/GET /api/letters persists short-URL letters and tracks letter/font metrics', async () => {
  resetWorkerCachesForTest();
  const db = createMockD1();
  const env = { DB: db, CANONICAL_ORIGIN: 'https://sinosphere-sans.com' };

  const created = await (
    await handleApiRequest(new Request('https://sinosphere-sans.com/api/letters', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '聖誕節快樂🎄 12.25', to: 'Amy', from: 'Evan', paper: 'sakura', ink: 'indigo', dir: 'h', seal: 'ai', anonId: 'letter_u1' }),
    }), env)
  ).json();
  assert.equal(created.ok, true);
  assert.match(created.id, /^[a-z0-9]{8}$/);
  assert.equal(created.url, `https://sinosphere-sans.com/l/${created.id}`);

  const loaded = await (await handleApiRequest(new Request(`https://sinosphere-sans.com/api/letters/${created.id}`), env)).json();
  assert.equal(loaded.ok, true);
  assert.equal(loaded.letter.text, '聖誕節快樂🎄 12.25');
  assert.equal(loaded.letter.to, 'Amy');
  assert.equal(loaded.letter.views, 1);

  await handleApiRequest(new Request('https://sinosphere-sans.com/api/font-pack?download=1'), env);
  const m = await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/metrics'), env)).json();
  assert.equal(m.ok, true);
  assert.equal(m.metrics.lettersCreated, 1);
  assert.equal(m.metrics.letterViews, 1);
  assert.equal(m.metrics.fontDownloads, 1);
});

test('POST /api/drawings and GET endpoints accept full Unicode 16.0 URO (囏 U+56CF) and Ext G (𰻞 U+30EDE)', async () => {
  resetWorkerCachesForTest();
  const db = createMockD1();
  const env = { DB: db };

  // 1. Newly materialized BMP URO character 囏 (U+56CF)
  const uroRes = await handleApiRequest(
    new Request('https://test.local/api/drawings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '10.0.0.1' },
      body: JSON.stringify({ glyphId: 'U+56CF', strokes: SAMPLE_SHAN, region: 'tw', anonId: 'ext_tester1' }),
    }),
    env
  );
  assert.equal(uroRes.status, 201);
  const uroData = await uroRes.json();
  assert.equal(uroData.ok, true);
  assert.equal(uroData.glyph.glyphId, 'U+56CF');
  assert.equal(uroData.glyph.char, '囏');

  // 2. Lazily synthesized Extension G character 𰻞 (U+30EDE)
  const extGRes = await handleApiRequest(
    new Request('https://test.local/api/drawings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '10.0.0.2' },
      body: JSON.stringify({ glyphId: 'U+30EDE', strokes: SAMPLE_SHAN, region: 'cn', anonId: 'ext_tester2' }),
    }),
    env
  );
  assert.equal(extGRes.status, 201);
  const extGData = await extGRes.json();
  assert.equal(extGData.ok, true);
  assert.equal(extGData.glyph.glyphId, 'U+30EDE');
  assert.equal(extGData.glyph.char, '𰻞');

  // 3. GET /api/glyphs/:id, /api/atlas?ids=..., /api/font-pack all serve both cleanly
  resetWorkerCachesForTest();
  const getExtG = await (await handleApiRequest(new Request('https://test.local/api/glyphs/U%2B30EDE'), env)).json();
  assert.equal(getExtG.ok, true);
  assert.equal(getExtG.glyph.char, '𰻞');
  assert.equal(getExtG.glyph.drawingCount, 1);

  const atlasBatch = await (
    await handleApiRequest(new Request('https://test.local/api/atlas?ids=U%2B56CF,U%2B30EDE'), env)
  ).json();
  assert.equal(atlasBatch.atlas['U+56CF']?.n, 1);
  assert.equal(atlasBatch.atlas['U+30EDE']?.n, 1);

  const fontPack = await (await handleApiRequest(new Request('https://test.local/api/font-pack'), env)).json();
  assert.ok(fontPack.glyphs.some((g) => g.id === 'U+56CF' && g.c === '囏'));
  assert.ok(fontPack.glyphs.some((g) => g.id === 'U+30EDE' && g.c === '𰻞'));

  // 4. Legacy CJK Compatibility Ideograph query does not 404, while unassigned U+2FFFF is rejected
  const legacyCompat = await handleApiRequest(new Request('https://test.local/api/glyphs/U%2BF905'), env);
  assert.equal(legacyCompat.status, 200);
  const unassigned = await handleApiRequest(
    new Request('https://test.local/api/drawings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '10.0.0.3' },
      body: JSON.stringify({ glyphId: 'U+2FFFF', strokes: SAMPLE_SHAN, region: 'cn', anonId: 'ext_tester3' }),
    }),
    env
  );
  assert.equal(unassigned.status, 400);
});

test('POST /api/drawings milestone self-heal (n=4) consolidates drifted early outlier to clean medoid consensus', async () => {
  resetWorkerCachesForTest();
  const db = createMockD1();
  const env = { DB: db, ADMIN_IMPORT_TOKEN: 'secret-test-token' };

  // Hand #1: minority Form B of 보 (left-L + right-J)
  const formB = [
    [[260, 140], [260, 560], [680, 560]],
    [[740, 140], [740, 560], [280, 380]],
    [[500, 620], [500, 860]],
    [[140, 860], [860, 860]],
  ];
  // Hands #2-#4: clean majority Form A of 보 (U-cup + horizontal crossbar)
  const formA = [
    [[260, 140], [260, 560], [500, 570], [740, 560], [740, 140]],
    [[270, 360], [730, 360]],
    [[500, 620], [500, 860]],
    [[140, 860], [860, 860]],
  ];

  const batch = [formB, formA, formA, formA];
  let lastData = null;
  for (let i = 0; i < batch.length; i++) {
    const res = await handleApiRequest(
      new Request('https://test.local/api/drawings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': `10.1.0.${i + 1}` },
        body: JSON.stringify({ glyphId: 'U+BCF4', strokes: batch[i], region: 'kr', anonId: `heal_user_${i}` }),
      }),
      env
    );
    assert.equal(res.status, 201);
    lastData = await res.json();
  }

  assert.equal(lastData.glyph.drawingCount, 4);
  assert.equal(lastData.glyph.strokeCount, 4);
  // Stroke 0 (U-cup) must start on top-left (x < 400), NOT reversed to top-right
  const s0Start = lastData.glyph.meanStrokes[0][0];
  assert.ok(s0Start[0] < 400, `Expected Form-A U-cup start on left, got x=${s0Start[0]}`);
  // Stroke 1 (horizontal crossbar) must span >= 280px horizontally across the cup
  const s1 = lastData.glyph.meanStrokes[1];
  const s1SpanX = Math.abs(s1[s1.length - 1][0] - s1[0][0]);
  assert.ok(s1SpanX >= 280, `Expected clean crossbar span >= 280, got ${s1SpanX}`);
});

test('/api/bootstrap coalesces concurrent misses via single-flight and serves stale 200 OK when D1 throws', async () => {
  resetWorkerCachesForTest();
  const baseDb = createMockD1();
  const baseEnv = { DB: baseDb };

  // Seed one drawing so bootstrap payload has real state
  const seedRes = await handleApiRequest(
    new Request('https://test.local/api/drawings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ glyphId: 'U+5C71', strokes: SAMPLE_SHAN, region: 'tw', anonId: 'sf_user_1' }),
    }),
    baseEnv
  );
  assert.equal(seedRes.status, 201);
  resetWorkerCachesForTest();

  let batchCalls = 0;
  let lastBatchLen = 0;
  let shouldFail = false;
  const wrappedDb = {
    prepare: (sql) => baseDb.prepare(sql),
    async batch(stmts) {
      batchCalls += 1;
      lastBatchLen = stmts.length;
      await new Promise((r) => setTimeout(r, 15));
      if (shouldFail) throw new Error('Simulated D1 transient overload');
      return baseDb.batch(stmts);
    },
  };
  const env = { DB: wrappedDb };

  const realNow = Date.now;
  let fakeNow = realNow();
  Date.now = () => fakeNow;

  try {
    // 1. Cold concurrent burst: 8 simultaneous requests coalesce into exactly 1 leaner (6-query) D1 batch
    const coldResponses = await Promise.all(
      Array.from({ length: 8 }, () => handleApiRequest(new Request('https://test.local/api/bootstrap'), env))
    );
    assert.equal(batchCalls, 1, 'Concurrent cold /api/bootstrap calls must execute only 1 DB batch');
    assert.equal(lastBatchLen, 6, 'Lean /api/bootstrap batch must omit unused wall_credits top-40 query');
    for (const res of coldResponses) {
      assert.equal(res.status, 200);
      assert.equal((await res.json()).stats.totalDrawings, 1);
    }

    // 2. Fresh hit within 30s isoTtlMs: 0 additional DB batches
    fakeNow += 15_000;
    const freshRes = await handleApiRequest(new Request('https://test.local/api/bootstrap'), env);
    assert.equal(freshRes.status, 200);
    assert.equal(freshRes.headers.get('X-Cache'), 'ISO-HIT');
    assert.equal(batchCalls, 1);

    // 3. Stale hit (past 30s TTL, within 10m staleUntil) while D1 throws:
    //    Concurrent visitors all receive immediate 200 OK stale payload + only 1 background refresh runs
    fakeNow += 20_000;
    shouldFail = true;
    const bgTasks = [];
    const ctx = { waitUntil: (p) => bgTasks.push(p) };
    const staleResponses = await Promise.all(
      Array.from({ length: 5 }, () => handleApiRequest(new Request('https://test.local/api/bootstrap'), env, ctx))
    );
    for (const res of staleResponses) {
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('X-Cache'), 'ISO-STALE');
      assert.equal((await res.json()).stats.totalDrawings, 1);
    }
    assert.equal(bgTasks.length, 1, 'Stale burst must spawn only 1 background refresh');
    await Promise.all(bgTasks);
    assert.equal(batchCalls, 2);

    // 4. Expired beyond 10m staleUntil while D1 still throws: gracefully serves last-known-good 200 OK instead of 500
    fakeNow += 11 * 60 * 1000;
    const fallbackRes = await handleApiRequest(new Request('https://test.local/api/bootstrap'), env);
    assert.equal(fallbackRes.status, 200);
    assert.equal(fallbackRes.headers.get('X-Cache'), 'ISO-STALE-FALLBACK');
    assert.equal((await fallbackRes.json()).stats.totalDrawings, 1);
    assert.equal(batchCalls, 3);

    // 5. Once D1 recovers, next refresh succeeds and updates cache cleanly
    shouldFail = false;
    const recoveredRes = await handleApiRequest(new Request('https://test.local/api/bootstrap'), env);
    assert.equal(recoveredRes.status, 200);
    assert.equal(recoveredRes.headers.get('X-Cache'), 'MISS');
    assert.equal((await recoveredRes.json()).stats.totalDrawings, 1);
    assert.equal(batchCalls, 4);
  } finally {
    Date.now = realNow;
  }
});

test('Keyset pagination traverses /api/history across pages with zero duplicate or dropped runs', async () => {
  resetWorkerCachesForTest();
  const db = createMockD1();
  const env = { DB: db };
  const strokesJson = JSON.stringify(SAMPLE_SHAN);
  const ins = db.sqlite.prepare(
    `INSERT INTO drawings (id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, matched_order, created_at)
     VALUES (?, ?, ?, ?, 'U+5C71', '山', 'tw', ?, '0-1-2', ?)`
  );

  // Insert 36 sessions (312 drawings total, including same-millisecond ties and interleaved sessions)
  let seq = 0;
  for (let s = 1; s <= 36; s++) {
    const count = s % 3 === 0 ? 10 : s % 3 === 1 ? 8 : 6;
    const baseMs = Date.UTC(2026, 11, 20, 0, 0, 0) + s * 60_000;
    for (let k = 0; k < count; k++) {
      seq++;
      // Introduce deliberate timestamp tie inside every 5th session
      const ts = new Date(baseMs + (s % 5 === 0 && k < 2 ? 0 : k * 1000)).toISOString();
      ins.run(`hist_d_${seq}`, `anon_u_${(s % 7) + 1}`, `hist_sess_${String(s).padStart(2, '0')}`, `User${s}`, strokesJson, ts);
    }
  }
  // Add a migrated drawing that must be ignored
  ins.run('migrated_1', 'migrated', null, 'Migrated', strokesJson, '2026-12-25T00:00:00.000Z');

  // Invalid cursor rejected with 400
  const bad = await handleApiRequest(new Request('https://test.local/api/history?cursor=not-a-valid-cursor'), env);
  assert.equal(bad.status, 400);

  // Page 1 default (no cursor) uses isolate cache & includes recentActivity
  const p1Res = await handleApiRequest(new Request('https://test.local/api/history'), env);
  assert.equal(p1Res.status, 200);
  assert.equal(p1Res.headers.get('X-Cache'), 'MISS');
  const p1Cached = await handleApiRequest(new Request('https://test.local/api/history'), env);
  assert.equal(p1Cached.headers.get('X-Cache'), 'ISO-HIT');

  // Walk full history with limit=10 across multiple pages
  const seenRunIds = new Set();
  const seenDrawingIds = new Set();
  let cursor = null;
  let pages = 0;
  let prevEndedAt = null;
  while (pages < 20) {
    pages++;
    const url = cursor
      ? `https://test.local/api/history?limit=10&cursor=${encodeURIComponent(cursor)}`
      : 'https://test.local/api/history?limit=10';
    const res = await handleApiRequest(new Request(url), env);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    if (cursor) assert.equal(body.recentActivity, undefined, 'Cursor pages omit redundant recentActivity');
    for (const run of body.runs) {
      assert.ok(!seenRunIds.has(run.id), `Duplicate run across history pages: ${run.id}`);
      seenRunIds.add(run.id);
      if (prevEndedAt !== null) {
        assert.ok(run.endedAt <= prevEndedAt, `Runs must stay newest-first (${run.endedAt} <= ${prevEndedAt})`);
      }
      prevEndedAt = run.endedAt;
      const expectedItems = Number(run.id.slice(-2)) % 3 === 0 ? 10 : Number(run.id.slice(-2)) % 3 === 1 ? 8 : 6;
      assert.equal(run.items.length, expectedItems, `Run ${run.id} must not be split across page boundary`);
      for (const it of run.items) {
        assert.ok(!seenDrawingIds.has(it.id), `Duplicate drawing ${it.id}`);
        seenDrawingIds.add(it.id);
      }
    }
    if (!body.hasMore) {
      assert.equal(body.nextCursor, null);
      break;
    }
    assert.ok(body.nextCursor, 'hasMore=true must include nextCursor');
    cursor = body.nextCursor;
  }

  assert.ok(pages >= 4, `Expected multi-page traversal, got ${pages} pages`);
  assert.equal(seenRunIds.size, 36, 'Every history run must be visited exactly once');
  assert.equal(seenDrawingIds.size, seq, 'Every history drawing must be visited exactly once');
});

test('Keyset pagination traverses /api/contributors past 100 with continuous ranks, tie-breaking, and totalContributors', async () => {
  resetWorkerCachesForTest();
  const db = createMockD1();
  const env = { DB: db };
  const ins = db.sqlite.prepare(
    'INSERT INTO wall_credits (id, display_name, is_anonymous, region, drawing_count, updated_at) VALUES (?, ?, 0, ?, ?, ?)'
  );

  // Seed 125 active contributors (including heavy count + timestamp ties) + 2 zero-count rows
  for (let i = 1; i <= 125; i++) {
    const count = i <= 30 ? 500 - i : i <= 95 ? 10 : 1;
    const ts =
      i >= 40 && i <= 65
        ? '2026-12-24T12:00:00.000Z' // 26-way tie on (drawing_count=10, updated_at) broken strictly by id ASC
        : new Date(Date.UTC(2026, 11, 24, 12, 0, 0) - i * 1000).toISOString();
    ins.run(`anon_c_${String(i).padStart(3, '0')}`, `Hand${i}`, 'jp', count, ts);
  }
  ins.run('anon_zero_1', 'Zero1', 'cn', 0, '2026-12-24T12:00:00.000Z');
  ins.run('anon_zero_2', 'Zero2', 'cn', 0, '2026-12-24T12:00:00.000Z');

  // Invalid cursor -> 400
  const bad = await handleApiRequest(new Request('https://test.local/api/contributors?cursor=bad!'), env);
  assert.equal(bad.status, 400);

  // Default page 1 returns 50 contributors (ranks 1..50), totalContributors=125, hasMore=true
  const p1 = await (await handleApiRequest(new Request('https://test.local/api/contributors'), env)).json();
  assert.equal(p1.ok, true);
  assert.equal(p1.contributors.length, 50);
  assert.equal(p1.totalContributors, 125);
  assert.equal(p1.hasMore, true);
  assert.ok(p1.nextCursor);
  assert.equal(p1.contributors[0].rank, 1);
  assert.equal(p1.contributors[49].rank, 50);

  // Page 2 -> ranks 51..100
  const p2 = await (
    await handleApiRequest(new Request(`https://test.local/api/contributors?cursor=${encodeURIComponent(p1.nextCursor)}`), env)
  ).json();
  assert.equal(p2.contributors.length, 50);
  assert.equal(p2.totalContributors, 125);
  assert.equal(p2.hasMore, true);
  assert.equal(p2.contributors[0].rank, 51);
  assert.equal(p2.contributors[49].rank, 100);

  // Page 3 -> ranks 101..125, hasMore=false
  const p3 = await (
    await handleApiRequest(new Request(`https://test.local/api/contributors?cursor=${encodeURIComponent(p2.nextCursor)}`), env)
  ).json();
  assert.equal(p3.contributors.length, 25);
  assert.equal(p3.totalContributors, 125);
  assert.equal(p3.hasMore, false);
  assert.equal(p3.nextCursor, null);
  assert.equal(p3.contributors[0].rank, 101);
  assert.equal(p3.contributors[24].rank, 125);

  const all = [...p1.contributors, ...p2.contributors, ...p3.contributors];
  assert.equal(new Set(all.map((c) => c.id)).size, 125, 'All 125 active contributors must appear exactly once');
  for (let i = 1; i < all.length; i++) {
    const prev = all[i - 1];
    const cur = all[i];
    assert.equal(cur.rank, i + 1);
    assert.ok(
      prev.drawingCount > cur.drawingCount ||
        (prev.drawingCount === cur.drawingCount && prev.updatedAt > cur.updatedAt) ||
        (prev.drawingCount === cur.drawingCount && prev.updatedAt === cur.updatedAt && prev.id < cur.id),
      `Strict rank ordering violated at index ${i}`
    );
  }
});

test('Keyset pagination traverses all runs of a heavy contributor via /api/contributors/:id/runs beyond 180 drawings', async () => {
  resetWorkerCachesForTest();
  const db = createMockD1();
  const env = { DB: db };
  const ownerId = 'anon_heavy_writer';
  const strokesJson = JSON.stringify(SAMPLE_SHAN);

  db.sqlite
    .prepare('INSERT INTO wall_credits (id, display_name, is_anonymous, region, drawing_count, updated_at) VALUES (?, ?, 0, ?, ?, ?)')
    .run(ownerId, 'MasterCalligrapher', 'tw', 300, '2026-12-24T20:00:00.000Z');

  // Seed 30 sessions x 10 drawings = 300 drawings (well above previous 180-drawing / 25-run cap)
  const ins = db.sqlite.prepare(
    `INSERT INTO drawings (id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, matched_order, created_at)
     VALUES (?, ?, ?, 'MasterCalligrapher', 'U+5C71', '山', 'tw', ?, '0-1-2', ?)`
  );
  let seq = 0;
  for (let s = 1; s <= 30; s++) {
    const baseMs = Date.UTC(2026, 11, 20, 0, 0, 0) + s * 600_000;
    for (let k = 0; k < 10; k++) {
      seq++;
      ins.run(`heavy_${seq}`, ownerId, `heavy_sess_${String(s).padStart(2, '0')}`, strokesJson, new Date(baseMs + k * 1000).toISOString());
    }
  }
  // Noise from another contributor must never leak in
  ins.run('other_1', 'anon_someone_else', 'other_sess', strokesJson, '2026-12-24T23:00:00.000Z');

  const badCursor = await handleApiRequest(new Request(`https://test.local/api/contributors/${ownerId}/runs?cursor=invalid`), env);
  assert.equal(badCursor.status, 400);

  const seenRuns = new Set();
  const seenDrawings = new Set();
  let cursor = null;
  let pageNum = 0;
  while (pageNum < 10) {
    pageNum++;
    const base = pageNum === 1 ? `/api/contributors/${ownerId}/runs` : `/api/contributors/${ownerId}/runs?cursor=${encodeURIComponent(cursor)}`;
    const res = await handleApiRequest(new Request(`https://test.local${base}`), env);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    if (pageNum === 1) {
      assert.equal(body.contributor.displayName, 'MasterCalligrapher');
      assert.equal(body.contributor.drawingCount, 300);
      assert.equal(body.contributor.rank, 1);
      assert.equal(body.runs.length, 20, 'Default contributor runs page size should be 20');
    }
    for (const run of body.runs) {
      assert.equal(run.ownerId, ownerId);
      assert.ok(!seenRuns.has(run.id), `Duplicate contributor run: ${run.id}`);
      seenRuns.add(run.id);
      assert.equal(run.items.length, 10, `Contributor run ${run.id} must stay complete (10 items)`);
      for (const it of run.items) seenDrawings.add(it.id);
    }
    if (!body.hasMore) {
      assert.equal(body.nextCursor, null);
      break;
    }
    assert.ok(body.nextCursor);
    cursor = body.nextCursor;
  }

  assert.equal(pageNum, 2, '30 runs at default page size 20 should take exactly 2 pages');
  assert.equal(seenRuns.size, 30, 'All 30 sessions must be returned');
  assert.equal(seenDrawings.size, 300, 'All 300 drawings must be returned');

  // Legacy /api/contributors/:id route remains 100% compatible with cursor pagination
  const legacyPage1 = await (await handleApiRequest(new Request(`https://test.local/api/contributors/${ownerId}`), env)).json();
  assert.equal(legacyPage1.runs.length, 20);
  assert.equal(legacyPage1.hasMore, true);
});

test('GET /api/glyphs/:id lazily self-heals pre-v4 glyphs via CAS and POST /api/drawings upgrades at n>=3', async () => {
  resetWorkerCachesForTest();
  const db = createMockD1();
  const env = { DB: db };

  // Seed legacy pre-v4 glyph (no atlas.v) with a backwards stroke-0 mean, while 3 of 4 raw drawings are forward
  const forwardShan = SAMPLE_SHAN;
  const backwardsShan = [[...SAMPLE_SHAN[0]].reverse(), [...SAMPLE_SHAN[1]].reverse(), [...SAMPLE_SHAN[2]].reverse()];
  const staleAtlas = { n: 4, s: backwardsShan, o: [0, 1, 2], sh: 100, vc: 1, u: '2026-12-20T00:00:00.000Z' };
  db.sqlite
    .prepare(
      `INSERT INTO glyphs (glyph_id, char, drawing_count, stroke_count, dominant_group_key,
        mean_strokes_json, groups_json, consensus_order_json, dominant_share,
        order_variants_json, order_timeline_json, atlas_json, version, updated_at)
       VALUES ('U+5C71', '山', 4, 3, '3', ?, '{}', '[0,1,2]', 100, '{}', '[]', ?, 5, '2026-12-20T00:00:00.000Z')`
    )
    .run(JSON.stringify(backwardsShan), JSON.stringify(staleAtlas));

  const insDraw = db.sqlite.prepare(
    `INSERT INTO drawings (id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, matched_order, created_at)
     VALUES (?, ?, null, 'Anonymous', 'U+5C71', '山', ?, ?, '0-1-2', ?)`
  );
  insDraw.run('leg_0', 'anon_u0', 'tw', JSON.stringify(backwardsShan), '2026-12-20T00:00:00.000Z');
  insDraw.run('leg_1', 'anon_u1', 'tw', JSON.stringify(forwardShan), '2026-12-20T01:00:00.000Z');
  insDraw.run('leg_2', 'anon_u2', 'cn', JSON.stringify(forwardShan), '2026-12-20T02:00:00.000Z');
  insDraw.run('leg_3', 'anon_u3', 'jp', JSON.stringify(forwardShan), '2026-12-20T03:00:00.000Z');

  // 1. GET /api/glyphs/U+5C71 heals immediately in response & persists asynchronously via ctx.waitUntil CAS
  const bg = [];
  const ctx = { waitUntil: (p) => bg.push(p) };
  const res = await handleApiRequest(new Request('https://test.local/api/glyphs/U%2B5C71'), env, ctx);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.glyph.strokeCount, 3);
  assert.ok(body.glyph.meanStrokes[0][0][1] < 300, 'Response must immediately serve healed top->bottom stroke 0');
  assert.ok(body.glyph.regionalShowdown?.regions?.length === 3, 'Regional showdown must still be included');
  assert.equal(bg.length, 1, 'Healed glyph persistence must be scheduled on ctx.waitUntil');
  await Promise.all(bg);

  const afterRow = db.sqlite.prepare('SELECT version, mean_strokes_json, atlas_json FROM glyphs WHERE glyph_id = ?').get('U+5C71');
  assert.equal(afterRow.version, 6, 'CAS persist must bump version from 5 to 6');
  assert.equal(JSON.parse(afterRow.atlas_json).v, ALGO_VERSION, 'Persisted atlas_json must stamp ALGO_VERSION');
  assert.ok(JSON.parse(afterRow.mean_strokes_json)[0][0][1] < 300, 'Persisted D1 row must have healed stroke direction');

  // 2. Subsequent GET does NOT re-heal or bump version again
  resetWorkerCachesForTest();
  const bg2 = [];
  const res2 = await handleApiRequest(new Request('https://test.local/api/glyphs/U%2B5C71'), env, { waitUntil: (p) => bg2.push(p) });
  assert.equal(res2.status, 200);
  assert.equal(bg2.length, 0, 'Already-v4 glyph must not schedule redundant writes');
  assert.equal(db.sqlite.prepare('SELECT version FROM glyphs WHERE glyph_id = ?').get('U+5C71').version, 6);

  // 3. Stale CAS expectedVersion must harmlessly no-op without overwriting newer version
  const staleOk = await persistHealedGlyph(db, { ...body.glyph, groups: {}, algoVersion: ALGO_VERSION }, 5);
  assert.equal(staleOk, false, 'CAS with stale version=5 must not overwrite version=6');

  // 4. POST /api/drawings upgrades a legacy pre-v4 glyph at n=3 (non-milestone)
  const staleAtlas2 = { n: 2, s: backwardsShan, o: [0, 1, 2], sh: 100, vc: 1, u: '2026-12-20T00:00:00.000Z' };
  db.sqlite
    .prepare(
      `INSERT INTO glyphs (glyph_id, char, drawing_count, stroke_count, dominant_group_key,
        mean_strokes_json, groups_json, consensus_order_json, dominant_share,
        order_variants_json, order_timeline_json, atlas_json, version, updated_at)
       VALUES ('U+6C34', '水', 2, 3, '3', ?, '{}', '[0,1,2]', 100, '{}', '[]', ?, 2, '2026-12-20T00:00:00.000Z')`
    )
    .run(JSON.stringify(backwardsShan), JSON.stringify(staleAtlas2));
  db.sqlite
    .prepare(
      `INSERT INTO drawings (id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, matched_order, created_at)
       VALUES ('shui_1', 'anon_s1', null, 'Anonymous', 'U+6C34', '水', 'tw', ?, '0-1-2', '2026-12-20T00:00:00.000Z'),
              ('shui_2', 'anon_s2', null, 'Anonymous', 'U+6C34', '水', 'tw', ?, '0-1-2', '2026-12-20T01:00:00.000Z')`
    )
    .run(JSON.stringify(backwardsShan), JSON.stringify(forwardShan));

  const post3 = await handleApiRequest(
    new Request('https://test.local/api/drawings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '9.9.9.9' },
      body: JSON.stringify({ glyphId: 'U+6C34', strokes: forwardShan, region: 'tw', anonId: 'shui_u3' }),
    }),
    env
  );
  assert.equal(post3.status, 201);
  const post3Body = await post3.json();
  assert.equal(post3Body.glyph.drawingCount, 3);
  assert.ok(post3Body.glyph.meanStrokes[0][0][1] < 300, 'n=3 submit on pre-v4 glyph must self-heal stroke direction');
  const shuiRow = db.sqlite.prepare('SELECT atlas_json FROM glyphs WHERE glyph_id = ?').get('U+6C34');
  assert.equal(JSON.parse(shuiRow.atlas_json).v, ALGO_VERSION);
});

test('Zero-PII arrival, referrer bucket, and new-vs-returning visitor tracking in site_metrics', async () => {
  resetWorkerCachesForTest();
  const db = createMockD1();
  const env = { DB: db };

  assert.equal(classifyReferrerBucket('', 'sinosphere-sans.com'), 'direct');
  assert.equal(classifyReferrerBucket('https://sinosphere-sans.com/?char=%E6%84%9B', 'sinosphere-sans.com'), 'direct');
  assert.equal(classifyReferrerBucket('https://t.co/xyz123', 'sinosphere-sans.com'), 'x');
  assert.equal(classifyReferrerBucket('https://www.threads.com/@user/post/1', 'sinosphere-sans.com'), 'threads');
  assert.equal(classifyReferrerBucket('https://zenn.dev/evan1liu/articles/abc', 'sinosphere-sans.com'), 'zenn');
  assert.equal(classifyReferrerBucket('https://news.hada.io/topic?id=1', 'sinosphere-sans.com'), 'geeknews');
  assert.equal(classifyReferrerBucket('https://news.ycombinator.com/item?id=1', 'sinosphere-sans.com'), 'hn');
  assert.equal(classifyReferrerBucket('https://www.dcard.tw/f/trending/p/1', 'sinosphere-sans.com'), 'forums_ea');
  assert.equal(classifyReferrerBucket('https://www.google.co.jp/search?q=sinosphere', 'sinosphere-sans.com'), 'search');
  assert.equal(classifyReferrerBucket('https://example.org/blog', 'sinosphere-sans.com'), 'other');

  assert.equal(classifyArrivalKind({ pathname: '/char/%E6%84%9B', search: '', hash: '' }), 'arrival_char');
  assert.equal(classifyArrivalKind({ pathname: '/char/U+611B', search: '?region=kr', hash: '' }), 'arrival_char');
  assert.equal(classifyArrivalKind({ pathname: '/', search: '?char=%E5%BF%85', hash: '' }), 'arrival_char');
  assert.equal(classifyArrivalKind({ pathname: '/', search: '?g=U%2B5FC5', hash: '' }), 'arrival_char');
  assert.equal(classifyArrivalKind({ pathname: '/', search: '', hash: '#replay=abc' }), 'arrival_replay');
  assert.equal(classifyArrivalKind({ pathname: '/letter', search: '', hash: '' }), 'arrival_letter');
  assert.equal(classifyArrivalKind({ pathname: '/l/abc12345', search: '', hash: '' }), 'arrival_letter');
  assert.equal(classifyArrivalKind({ pathname: '/contributors', search: '?contributor=anon_1', hash: '' }), 'arrival_contributor');
  assert.equal(classifyArrivalKind({ pathname: '/', search: '?contributor=anon_1', hash: '#contributors' }), 'arrival_contributor');
  assert.equal(classifyArrivalKind({ pathname: '/', search: '', hash: '' }), 'arrival_home');

  const r1 = await handleApiRequest(
    new Request('https://sinosphere-sans.com/api/metrics/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.1' },
      body: JSON.stringify({ event: 'arrival', arrival: 'arrival_char', referrer: 'threads', returning: false }),
    }),
    env
  );
  assert.equal(r1.status, 200);

  const r2 = await handleApiRequest(
    new Request('https://sinosphere-sans.com/api/metrics/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: 'ss_uid=user_ret_001', 'cf-connecting-ip': '203.0.113.2' },
      body: JSON.stringify({ event: 'arrival', arrival: 'arrival_replay', referrer: 'https://zenn.dev/evan1liu/articles/0069b5f97099f3', returning: true }),
    }),
    env
  );
  assert.equal(r2.status, 200);

  const r3 = await handleApiRequest(
    new Request('https://sinosphere-sans.com/api/metrics/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.3' },
      body: JSON.stringify({ event: 'arrival', arrival: 'evil_key', referrer: 'not-a-url', returning: true }),
    }),
    env
  );
  assert.equal(r3.status, 200);

  const bad = await handleApiRequest(
    new Request('https://sinosphere-sans.com/api/metrics/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.4' },
      body: JSON.stringify({ event: 'arbitrary_key' }),
    }),
    env
  );
  assert.equal(bad.status, 400);

  const metricsRes = await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/metrics'), env)).json();
  assert.equal(metricsRes.ok, true);
  assert.deepEqual(metricsRes.metrics.arrivals, { home: 1, char: 1, replay: 1, letter: 0, contributor: 0 });
  assert.equal(metricsRes.metrics.referrers.threads, 1);
  assert.equal(metricsRes.metrics.referrers.zenn, 1);
  assert.equal(metricsRes.metrics.referrers.direct, 1);
  assert.deepEqual(metricsRes.metrics.visitors, { new: 1, returning: 2 });
});

test('POST /api/drawings deduplicates same-session retries idempotently and GET /api/glyphs hides owner_id', async () => {
  resetWorkerCachesForTest();
  const db = createMockD1();
  const env = { DB: db };

  const payload = {
    glyphId: 'U+5C71',
    strokes: SAMPLE_SHAN,
    region: 'cn',
    anonId: 'retry_user01',
    sessionId: 'sess_retry_99',
  };
  const first = await handleApiRequest(
    new Request('https://test.local/api/drawings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '5.5.5.5' },
      body: JSON.stringify(payload),
    }),
    env
  );
  assert.equal(first.status, 201);
  const firstBody = await first.json();
  assert.equal(firstBody.glyph.drawingCount, 1);

  // Simulated network retry for the exact same (owner, session, glyph) -> 200 deduplicated, zero extra rows
  const retry = await handleApiRequest(
    new Request('https://test.local/api/drawings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '5.5.5.5' },
      body: JSON.stringify(payload),
    }),
    env
  );
  assert.equal(retry.status, 200);
  const retryBody = await retry.json();
  assert.equal(retryBody.ok, true);
  assert.equal(retryBody.deduplicated, true);
  assert.equal(retryBody.drawingId, firstBody.drawingId);
  assert.equal(retryBody.glyph.drawingCount, 1);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM drawings WHERE glyph_id = ?').get('U+5C71').n, 1);
  assert.equal(db.sqlite.prepare('SELECT drawing_count FROM wall_credits WHERE id = ?').get('anon_retry_user01').drawing_count, 1);

  // GET /api/glyphs/:id never exposes owner_id or session_id in public JSON
  resetWorkerCachesForTest();
  const gRes = await handleApiRequest(new Request('https://test.local/api/glyphs/U%2B5C71'), env);
  assert.equal(gRes.status, 200);
  const gText = await gRes.text();
  assert.ok(!gText.includes('retry_user01') && !gText.includes('sess_retry_99'), 'Public glyph payload must never leak owner_id or session_id');
});
