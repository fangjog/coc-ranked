import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { collectLegendSample, readPartialLegendSample, seedLegendSample } from '../legend-sample-collector.mjs';
import { legendDayNumber } from '../insights.mjs';

test('13点结算仅归档刚结束的一天，实时断点独立，结算断点可续采', async t => {
  const now = Date.parse('2026-12-02T05:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const outputDir = await mkdtemp(path.join(os.tmpdir(), 'legend-settled-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const runDate = '2026-12-02', settledBattleDate = '2026-12-01';
  const tier = { id: 105000036 };
  const times = ['2026-12-01T04:59:59Z','2026-12-01T05:00:00Z',
    '2026-12-02T04:59:59Z','2026-12-02T05:00:00Z'];
  const calls = [];
  const routes = {
    '/locations': {items:[]},
    '/locations/global/rankings/players': {items:['#PP0','#PP1'].map((tag,i) =>
      ({tag, name:tag, rank:i+1, trophies:5050, leagueTier:tier}))},
    '/players/#PP0/battlelog': {items:times.map((battleTimestamp,i) => ({
      attack:i%2===0, opponentPlayerTag:'#QQ'+i, battleType:'legend', battleTimestamp,
      stars:2, destructionPercentage:90, trophies:20,
    }))},
    '/players/#PP1/battlelog': {items:[]},
  };
  const options = { token:'fixture', runDate, outputDir, target:2, concurrency:1, requestIntervalMs:0,
    fetchImpl: async url => {
      const route = decodeURIComponent(new URL(url).pathname).slice(3);
      calls.push(route);
      assert.ok(routes[route],route);
      return Response.json(routes[route]);
    }};
  const normal = await collectLegendSample(options);
  assert.equal(normal.battles.length,3);
  const settled = {...options,settledBattleDate};
  assert.equal(readPartialLegendSample(settled),null);
  await assert.rejects(collectLegendSample({...settled,onProgress:p => {
    if (p.players===1) throw new Error('模拟中断');
  }}), error => error.partialSample.settledComplete===false);
  assert.equal(readPartialLegendSample(settled).players.length,1);
  const result=await collectLegendSample(settled);
  assert.deepEqual(result.battles.map(b=>b.timestamp).sort(), times.slice(1,3).map(s=>new Date(s).toISOString()));
  assert.deepEqual([result.settledBattleDate,result.settledComplete,readPartialLegendSample(settled).settledComplete],
    [settledBattleDate,true,true]);
  assert.equal(calls.filter(route=>route==='/players/#PP0/battlelog').length,2);
  assert.equal(readPartialLegendSample(options).battles.length,3);
  assert.throws(()=>readPartialLegendSample({...settled,settledBattleDate:'2026-11-30'}),/前一个联赛日/);
});

test('sample checkpoints combine official board ranks, expand through Legend logs, and resume without refetching', async t => {
  const outputDir = await mkdtemp(path.join(os.tmpdir(), 'legend-sample-test-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const tier = { id: 105000036 };
  const ranked = (tag, rank, withTier = true) => ({
    tag, rank, name: tag, trophies: 5100, ...(withTier && { leagueTier: tier }),
  });
  const last = new Date(Date.now() - 300_000).toISOString();
  const fight = (attack, opponentPlayerTag, extras = {}) => ({
    attack, opponentPlayerTag, battleType: 'legend', battleTimestamp: last,
    stars: 3, destructionPercentage: 100, trophies: attack ? 40 : -40,
    ...extras,
  });
  const calls = [];
  const routes = {
    '/locations': { items: [
      { id: 101, name: 'First', isCountry: true }, { id: 102, name: 'Second', isCountry: true },
    ] },
    '/locations/global/rankings/players': { items: [ranked('#BOTH', 72)] },
    '/locations/101/rankings/players': { items: [ranked('#BOTH', 5), ranked('#REGION', 19)] },
    '/locations/102/rankings/players': { items: [ranked('#BOTH', 8, false), ranked('#LOWER', 77, false)] },
    '/players/#BOTH/battlelog': { items: [fight(true, '#EXPAND', { armyShareCode: 'u6x147' }),
      fight(true, '#NOTLEGEND', { battleType: 'ranked' })] },
    '/players/#REGION': { tag: '#REGION', trophies: 5150, leagueTier: tier },
    '/players/#REGION/battlelog': { items: [] },
    '/players/#LOWER': { tag: '#LOWER', trophies: 6000, leagueTier: { id: tier.id - 1 } },
    '/players/#EXPAND': { tag: '#EXPAND', trophies: 5090, leagueTier: tier, legendStatistics: { currentSeason: { rank: 5014 } } },
    '/players/#EXPAND/battlelog': { items: [fight(false, '#BOTH', { armyShareCode: 'u6x147' })] },
  };
  const options = {
    token: 'fixture', runDate: new Date(legendDayNumber(Date.now()) * 86_400_000).toISOString().slice(0,10),
    outputDir, requestIntervalMs: 0, concurrency: 1, target: 3,
    fetchImpl: async url => {
      const pathname = decodeURIComponent(new URL(url).pathname).slice(3);
      calls.push(pathname);
      assert.ok(Object.hasOwn(routes, pathname), pathname);
      return Response.json(routes[pathname]);
    },
  };
  assert.equal(readPartialLegendSample(options), null);
  await seedLegendSample(options);
  await assert.rejects(collectLegendSample({ ...options, onProgress: progress => {
    if (progress.players === 1) throw new Error('simulate shutdown');
  } }), error => error.message === 'simulate shutdown' && error.partialSample.stats.players === 1);
  const partial = readPartialLegendSample(options);
  assert.equal(partial.stats.reachedTarget, false);
  assert.equal(partial.players[0].tag, '#BOTH');
  assert.equal(partial.battles.length, 1);
  const before = calls.length;
  await assert.rejects(collectLegendSample({ ...options, clock: () => Date.now() + 86_400_000 }),
    error => error.code === 'SAMPLE_WINDOW_CLOSED' && error.partialSample.finishedAt === partial.finishedAt);
  assert.equal(calls.length, before);
  await assert.rejects(collectLegendSample({ ...options, fetchImpl: async () => new Response(null, {status:403}) }),
    error => error.status === 403 && error.partialSample.stats.players === 1);
  const result = await collectLegendSample(options);
  assert.equal(result.stats.players, 3);
  assert.equal(result.stats.checked, 4);
  assert.equal(result.stats.reachedTarget, true);
  assert.equal(result.stats.seedPlayers, 3);
  assert.equal(result.stats.reportsOk, 3);
  assert.equal(result.locations.length, 2);
  assert.equal(calls.filter(x => x === '/players/#BOTH/battlelog').length, 1);
  assert.equal(calls.filter(x => x.startsWith('/locations')).length, 4);
  const players = Object.fromEntries(result.players.map(p => [p.tag, p]));
  assert.deepEqual(players['#BOTH'].regionRanks, [{ locationId: 101, rank: 5 }, { locationId: 102, rank: 8 }]);
  assert.equal(players['#BOTH'].globalRank, 72);
  assert.equal(players['#REGION'].trophies, 5150);
  assert.equal(players['#REGION'].globalRank, null);
  assert.equal(players['#EXPAND'].source, 'opponent');
  assert.equal(players['#EXPAND'].globalRank, 5014);
  assert.ok(!players['#LOWER']);
  assert.equal(result.battles.length, 1);
  const [battle] = result.battles;
  assert.equal(battle.attackerTag, '#BOTH');
  assert.equal(battle.defenderTag, '#EXPAND');
  assert.equal(battle.strategy, '超级大雪怪');
  assert.equal(battle.attackTrophies, 40);
  assert.equal(battle.defenseTrophies, -40);
  assert.equal(battle.attackObserved && battle.defenseObserved, true);
  const n = calls.length;
  await collectLegendSample(options);
  assert.equal(calls.length, n);
  assert.equal(readPartialLegendSample(options).stats.reachedTarget, true);
});
