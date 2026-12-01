import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { collectRankBand, listRankBands, readLatestRankBand, scanRankBand } from '../legend-sample-rank-band.mjs';

const now = Date.parse('2026-12-01T06:00:00Z');
const tier = 105000036;
const knownPlayer = (tag, globalRank) => ({ tag, globalRank, trophies: 5050 });
const fresh = (tag, rank, tierId = tier) => ({
  tag, trophies: 5050, leagueTier: { id: tierId }, rank: 5050, localRank: 5050,
  legendStatistics: { currentSeason: { rank }, previousSeason: { rank: 5050 } },
});

test('only current official Legend I ranks qualify, counting distinct positions, opponents and defenses separately', async () => {
  const known = [
    knownPlayer('#AAA', 5049), knownPlayer('#BBB', 5010), knownPlayer('#CCC', 5000),
    knownPlayer('#DDD', null), knownPlayer('#EEE', 5052),
  ];
  const profiles = { '#AAA': fresh('#AAA', 5000), '#BBB': fresh('#BBB', 4999), '#CCC': fresh('#CCC', null),
    '#DDD': fresh('#DDD', 5100), '#EEE': fresh('#EEE', 5001, tier - 1), '#OUT': fresh('#OUT', 5000) };
  const checked = [];
  const options = {
    clock: () => now, concurrency: 1,
    lookupPlayer: async tag => { checked.push(tag); return profiles[tag]; },
    lookupLog: async tag => {
      if (tag === '#OUT') throw Object.assign(new Error(), { status: 404 });
      return { attacks: [{ army: null, stars: 3, opponentTag: '#OUT' }, { army: null, stars: null }],
        defenses: [{ army: null, stars: 1 }] };
    },
  };
  const result = await scanRankBand({ known, outsiders: ['#OUT', '#AAA'] }, options);
  assert.equal(result.checked, 6);
  assert.equal(new Set(checked).size, checked.length);
  assert.deepEqual(result.players.map(p => p.globalRank), [5000, 5000, 5100]);
  assert.equal(result.distinctRanks, 2);
  assert.equal(result.checkedOutsiders, 1);
  assert.equal(result.priorMissingNowRanked, 1);
  assert.equal(result.missingRank, 1);
  assert.equal(result.players[0].observedAt, new Date(now).toISOString());
  assert.deepEqual(result.players[0].attacks, [{ strategy: '未识别', count: 2, scored: 1, threeStars: 1 }]);
  assert.deepEqual(result.players[0].defenses, [{ strategy: '未识别', count: 1, scored: 1, threeStars: 0 }]);
  assert.equal(result.players[1].source, 'opponent');
  assert.equal(result.players[1].reportOk, false);
  const bounded = await scanRankBand({ known, outsiders: ['#OUT'] }, { ...options, budget: 2 });
  assert.equal(bounded.checked, 2);
});

test('after baseline, rank snapshots persist separately, reject invalid files and replay without fetching', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'legend-rank-band-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const fixture = (name, rows) => writeFile(join(directory, name), gzipSync(rows.map(row => JSON.stringify(row)).join('\n') + '\n'));
  const calls = [];
  const options = { directory, token: 'fixture', clock: () => now, requestIntervalMs: 0, fetchImpl: async url => {
    const path = decodeURIComponent(new URL(url).pathname);
    calls.push(path);
    return Response.json(path.endsWith('/battlelog') ? { items: [] } : fresh('#ABC', 5051));
  } };
  assert.equal(await readLatestRankBand(directory), null);
  await assert.rejects(collectRankBand(options), /基准/);
  await fixture('2026-11-30.ndjson.gz', [
    { playerFields: ['tag', 'observedAt', 'trophies', 'globalRank'] }, ['p', '#ABC', '2026-12-01T04:40:00Z', 5075, null],
  ]);
  await fixture('2026-12-01.baseline.ndjson.gz', [
    { kind: 'legend-baseline', date: '2026-12-01', sourceDate: '2026-11-30' },
    { status: 'ok', tag: '#ABC', observedAt: '2026-12-01T05:30:00Z', globalRank: 5080, trophies: 5072 },
  ]);
  await assert.rejects(collectRankBand({ ...options, fetchImpl: async () => new Response(null, { status: 403 }) }));
  assert.equal((await readdir(directory)).length, 2);
  const result = await collectRankBand(options);
  assert.equal(result.players[0].globalRank, 5051);
  const callCount = calls.length;
  assert.equal(callCount, 2);
  assert.deepEqual(await collectRankBand(options), result);
  assert.equal(calls.length, callCount);
  assert.deepEqual(await readLatestRankBand(directory), result);
  const [summary] = await listRankBands(directory);
  assert.equal(summary.distinctRanks, 1);
  assert.equal(summary.players, 1);
  assert.ok(summary.bytes > 0);
  await fixture(summary.fileName, [{ ...result, players: 2 }]);
  await assert.rejects(readLatestRankBand(directory), /不完整/);
});
