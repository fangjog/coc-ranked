import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { collectLegendBaseline, listLegendBaselines } from '../legend-sample-baseline.mjs';
import { saveLegendSample } from '../legend-sample-archive.mjs';

test('13:30从足额样本建立基准，13:00采集迟到时重试仍使用最初名册', async t => {
  const outputDir = await mkdtemp(join(tmpdir(), 'legend-baseline-roster-'));
  t.after(() => rm(outputDir, {recursive:true,force:true}));
  const runDate = '2026-12-02';
  const options = { token:'fixture', outputDir, runDate, target:2, concurrency:1, requestIntervalMs:0,
    clock:() => Date.parse(runDate+'T05:35:00Z') };
  const snapshot = (date,tags) => saveLegendSample(outputDir,{startedAt:date+'T05:01:00Z',
    stats:{target:2},battles:[],players:tags.map(tag=>({tag,trophies:5080,reportOk:true}))});
  await snapshot(runDate,['#CC']);
  const offline = {...options,fetchImpl:async ()=>new Response(null,{status:403})};
  await assert.rejects(collectLegendBaseline(offline),/完整战报名册/);
  await snapshot('2026-12-01',['#AA','#BB']);
  // A failure before the first observation cannot yet publish a baseline archive.
  await assert.rejects(collectLegendBaseline(offline),err=>err.status===403);
  await snapshot(runDate,['#DD']);
  const seen = [];
  const result = await collectLegendBaseline({...options,fetchImpl:async url=>{
    const tag=decodeURIComponent(new URL(url).pathname.split('/').pop());
    seen.push(tag);
    return Response.json({tag,trophies:5050});
  }});
  assert.equal(result.sourceDate,'2026-12-01');
  assert.deepEqual(seen,['#AA','#BB']);
  await rm(join(outputDir,'.work'),{recursive:true});
  const replay=await collectLegendBaseline({...offline,players:['#CC','#DD'],sourceDate:runDate});
  assert.equal(replay.sourceDate,'2026-12-01');
  assert.deepEqual(replay.players.map(p=>p.tag),seen);
});

test('13:30 baseline tracks changes in league and missing profiles, restores partial archives and never backfills late observations', async t => {
  const outputDir = await mkdtemp(join(tmpdir(), 'legend-baseline-test-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const runDate = '2026-12-01', sourceDate = '2026-11-30';
  let instant = Date.parse(runDate + 'T05:29:59Z');
  const start = Date.parse(runDate + 'T05:30:00Z');
  const close = Date.parse(runDate + 'T06:00:00Z');
  const calls = [];
  const options = { token: 'fixture', runDate, sourceDate, outputDir,
    players: ['#AA', { tag: '#AA' }, '#BB', '#CC', '#DD'], concurrency: 1, requestIntervalMs: 0, clock: () => instant,
    fetchImpl: async url => {
      const tag = decodeURIComponent(new URL(url).pathname.split('/').pop());
      calls.push(tag);
      if (tag === '#AA') return Response.json({ tag, trophies: 5234, leagueTier: { id: 105000036 }, legendStatistics: { currentSeason: { rank: 5005 } } });
      if (tag === '#BB') return Response.json({ tag, trophies: 550, leagueTier: { id: 105000035 }, legendStatistics: { currentSeason: { rank: 100 } } });
      if (tag === '#CC') return new Response(null, { status: 404 });
      return Response.json({ tag, trophies: 4980, leagueTier: { id: 105000036 } });
    },
  };
  await assert.rejects(collectLegendBaseline(options), /13:30/);
  assert.equal(calls.length, 0);
  instant = start;
  await assert.rejects(collectLegendBaseline({ ...options, onProgress: ({ players }) => {
    if (players === 1) throw new Error('interrupted');
  } }), /interrupted/);
  const [partial] = await listLegendBaselines(outputDir);
  assert.equal(partial.reports, 1);
  assert.equal(partial.missing, 3);
  // Continue a published partial baseline even if its working database was cleaned up.
  await rm(join(outputDir, '.work'), { recursive: true });
  instant += 120000;
  const result = await collectLegendBaseline(options);
  assert.equal(result.stats.target, 4);
  assert.equal(result.stats.observed, 3);
  assert.equal(result.stats.unavailable, 1);
  assert.equal(result.stats.missing, 0);
  assert.deepEqual(calls, ['#AA', '#BB', '#CC', '#DD']);
  assert.equal(result.players[0].globalRank, 5005);
  assert.equal(result.players[0].observedAt, new Date(start).toISOString());
  assert.equal(result.players[1].leagueTierId, 105000035);
  assert.equal(result.players[1].globalRank, null);
  assert.equal(result.players[2].status, 'unavailable');
  const file = join(outputDir, result.fileName);
  const before = await readFile(file);
  const [header] = gunzipSync(before).toString().split('\n').map(line => line && JSON.parse(line));
  assert.equal(header.date, runDate);
  assert.equal(header.sourceDate, sourceDate);
  assert.equal(header.players, 4);
  assert.equal(header.reports, 3);
  instant = close + 86400000;
  assert.equal((await collectLegendBaseline(options)).stats.observed, 3);
  assert.equal(calls.length, 4);
  assert.deepEqual(await readFile(file), before);
  const [summary] = await listLegendBaselines(outputDir);
  assert.equal(summary.bytes, before.byteLength);
  assert.equal(summary.finishedAt, result.finishedAt);
});
