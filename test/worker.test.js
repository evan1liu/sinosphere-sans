import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import workerDefault, { handleApiRequest, resetWorkerCachesForTest } from '../worker/index.js';
import { reconstructGroupsFromPublicGlyph } from '../worker/store.js';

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
