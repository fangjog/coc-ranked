import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { listLatestPlayers, listLegendSamples, queryLegendSamplePlayers, queryLegendSamples, saveLegendSample } from '../legend-sample-archive.mjs';

function fixture(overrides = {}) {
  return {
    startedAt: '2026-12-01T06:00:00Z', finishedAt: '2026-12-01T09:00:00Z', stats: {target:10000},
    locations: [{id: 7, name: 'Japan', countryCode: 'JP'}],
    players: [{tag:'#AAA',name:'Alpha',trophies:5200,logStatus:'ok',source:'region',regionRanks:[{locationId:7,rank:13}]},
      {tag:'#BBB',name:'Beta',trophies:4900,globalRank:23,logStatus:'ok',source:'global'}],
    battles: [{attackerTag:'#AAA',defenderTag:'#BBB',timestamp:'2026-12-01T07:10:00Z',stars:3,strategy:'龙流',
      destruction:100,attackTrophies:40,attackObserved:true,armyShareCode:'example'}, {
      attackerTag:'#BBB',defenderTag:'#CCC',timestamp:'2026-12-01T04:50:00Z',stars:2,strategy:null,attackObserved:true}],
    ...overrides,
  };
}

async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'coc-ranked-history-test-'));
  t.after(() => rm(dir, {recursive:true,force:true}));
  return dir;
}

test('压缩按联赛日存档，重复抓取合并攻防证据且保留失败记录，过往无杯数时不错误分桶', async t => {
  const dir = await directory(t);
  const original = fixture();
  const saved = await saveLegendSample(dir, original);
  assert.equal(saved.date, '2026-12-01');
  assert.equal(saved.earliestBattleDate, '2026-11-30');
  assert.ok(saved.bytes > 0);
  const replay = fixture({startedAt:'2026-12-02T01:00:00Z',
    players:[{tag:'#CCC',trophies:4000,logStatus:'unavailable'}],
    battles:[{...original.battles[0],stars:null,attackObserved:false,defenseObserved:true,defenseTrophies:-40}]});
  await saveLegendSample(dir,replay);
  const [summary] = await listLegendSamples(dir);
  assert.deepEqual([summary.players,summary.reports,summary.battles],[3,2,2]);
  await saveLegendSample(dir, fixture({startedAt:'2026-12-02T06:00:00Z', finishedAt:'2026-12-02T09:00:00Z'}));
  const filters = {from:'2026-11-30',to:'2026-12-02'};
  const attacks = await queryLegendSamples(dir,filters);
  assert.equal(attacks.battles,2);
  assert.equal(attacks.unknown,1);
  assert.equal(attacks.missingSnapshotBattles,1);
  assert.equal(attacks.identifiedScored,1);
  assert.equal(attacks.strategies[0].threeStarRate,1);
  assert.equal((await queryLegendSamples(dir,{...filters,minTrophies:5000})).battles,1);
  assert.equal((await queryLegendSamples(dir,{...filters,direction:'defense',maxTrophies:4999})).battles,1);
  assert.equal((await queryLegendSamples(dir,{...filters,direction:'defense',playerTag:'AAA'})).battles,0);
  assert.equal((await queryLegendSamples(dir,{...filters,minRank:20,maxRank:25})).battles,0);
});

test('万人名册先在全样本内排名，再筛样本名次、官方名次和地区名次，日期重试后淘汰旧索引',async t => {
  const dir = await directory(t);
  const players = Array.from({length:10000},(_,i) => ({tag:'#P'+(10000+i),name:'P'+i,trophies:10000-Math.floor(i/2),
    globalRank:i<200 ? i+1:null,source:i<200 ? 'global':'region',regionRanks:i>=9980 ? [{locationId:7,rank:i-9979}]:[]}));
  await saveLegendSample(dir,fixture({players,battles:[]}));
  const first = await queryLegendSamplePlayers(dir,{});
  assert.equal(first.total,10000);
  assert.equal(first.rows.length,50);
  assert.deepEqual(first.rows.slice(0,3).map(row=>row.sampleRank),[1,1,3]);
  const page = await queryLegendSamplePlayers(dir,{page:100,pageSize:100});
  assert.equal(page.rows.length,100);
  assert.equal(page.rows.at(-1).sampleRank,9999);
  const range = await queryLegendSamplePlayers(dir,{minRank:5000,maxRank:5100,minTrophies:7400,maxTrophies:7500});
  assert.equal(range.total,100);
  assert.equal(range.rows[0].sampleRank,5001);
  assert.equal((await queryLegendSamplePlayers(dir,{rankType:'global',minRank:5000,maxRank:5100})).total,0);
  const region = await queryLegendSamplePlayers(dir,{rankType:'region',locationId:'7',minRank:6,maxRank:7});
  assert.equal(region.total,2);
  assert.deepEqual(region.rows.map(row=>row.regionRank),[6,7]);
  assert.equal(region.regions[0].name,'Japan');
  await saveLegendSample(dir,fixture({players:[{tag:'#NEW',trophies:12000}],battles:[]}));
  const next = await queryLegendSamplePlayers(dir,{});
  assert.equal(next.total,10001);
  assert.equal(next.rows[0].tag,'#NEW');
});

test('13:30 基准按同日实测杯数重新排序和分桶，为空的基准不会沿用采集时杯数',async t => {
  const dir = await directory(t);
  const s=fixture();
  await saveLegendSample(dir,s);
  async function baseline(date) {
    const header = {kind:'legend-baseline',date,version:1,startedAt:date+'T05:30:00Z',finishedAt:date+'T05:40:00Z',players:2,reports:1};
    const rows = [header,{tag:'#BBB',name:'Beta',trophies:5105,globalRank:5001,observedAt:date+'T05:38:12Z',status:'ok'},
      {tag:'#AAA',status:'missing'}];
    await writeFile(join(dir,date+'.baseline.ndjson.gz'),gzipSync(rows.map(r=>JSON.stringify(r)).join('\n')+'\n'));
  }
  await baseline('2026-12-01');
  const roster = await queryLegendSamplePlayers(dir,{basis:'baseline'});
  assert.deepEqual(roster.rows.map(r=>[r.tag,r.trophies,r.sampleRank]),[['#BBB',5105,1],['#AAA',null,null]]);
  assert.equal(roster.rows[1].snapshotTrophies,5200);
  const options={basis:'baseline',direction:'defense',from:'2026-12-01',to:'2026-12-01',minTrophies:5100,maxTrophies:5199};
  assert.equal((await queryLegendSamples(dir,options)).battles,1);
  assert.equal((await queryLegendSamples(dir,{...options,basis:'observation'})).battles,0);
  assert.equal((await queryLegendSamples(dir,{...options,direction:'attack'})).battles,0);
  await baseline('2026-12-02');
  const latest=await listLatestPlayers(dir);
  assert.equal(latest.date,'2026-12-01');
  const metadata=await listLegendSamples(dir);
  assert.equal(metadata[0].baselineOnly,true);
  const midday=await queryLegendSamplePlayers(dir,{date:'2026-12-02'});
  assert.equal(midday.basis,'baseline');
  assert.equal(midday.rows[0].trophies,5105);
});

test('指定某日样本名册分析跨日攻防，包含第 2 页玩家，跨日不按杯段再次筛掉', async t => {
  const dir=await directory(t);
  const date='2026-12-01';
  const players=Array.from({length:120},(_,i)=>({tag:'#C'+(100+i),trophies:5200-i,logStatus:'ok'}));
  await saveLegendSample(dir,fixture({players,battles:[]}));
  const next='2026-12-02';
  await saveLegendSample(dir,fixture({startedAt:next+'T07:00:00Z',finishedAt:next+'T08:00:00Z',
    players:[{tag:'#C180',trophies:4900,logStatus:'ok'},{tag:'#C215',trophies:5150,logStatus:'ok'}],
    battles:[{attackerTag:'#C180',defenderTag:'#C215',timestamp:next+'T06:15:00Z',stars:3,strategy:'天女蓝胖',attackObserved:true},
      {attackerTag:'#C215',defenderTag:'#C180',timestamp:next+'T06:45:00Z',stars:2,strategy:'龙流',defenseObserved:true}]}));
  const rosterFilter={date,minTrophies:5101,maxRank:100};
  const opts={from:next,to:next,rosterFilter};
  const attacks=await queryLegendSamples(dir,opts);
  assert.equal(attacks.rosterPlayers,100);
  assert.equal(attacks.battles,1);
  assert.equal(attacks.strategies[0].strategy,'天女蓝胖');
  const defenses=await queryLegendSamples(dir,{...opts,direction:'defense'});
  assert.equal(defenses.strategies[0].strategy,'龙流');
});

test('攻守双方的官方时间相差 2 分钟且跨 13:00，分散于两个快照也只在进攻所属日计一次', async t => {
  const dir=await directory(t);
  const latent={attackerTag:'#AAA',defenderTag:'#BBB',strategy:'龙流',stars:3,destruction:100,armyShareCode:'exact'};
  await saveLegendSample(dir,fixture({startedAt:'2026-11-30T06:00:00Z',finishedAt:'2026-12-01T04:59:45Z',
    battles:[{...latent,timestamp:'2026-12-01T04:59:00Z',defenseObserved:true,defenseTrophies:-40}]}));
  await saveLegendSample(dir,fixture({battles:[{...latent,timestamp:'2026-12-01T05:01:00Z',attackObserved:true,attackTrophies:40}]}));
  const today={from:'2026-12-01',to:'2026-12-01',direction:'defense'};
  assert.equal((await queryLegendSamples(dir,today)).battles,1);
  assert.equal((await queryLegendSamples(dir,{from:'2026-11-30',to:'2026-11-30',direction:'defense'})).battles,0);
  const both=await queryLegendSamples(dir,{from:'2026-11-30',to:'2026-12-01',direction:'attack'});
  assert.equal(both.battles,1);
  // A subsequent delivery within the same file must retain both timestamp aliases.
  const retry=fixture({battles:[{...latent,timestamp:'2026-12-01T04:59:00Z',defenseObserved:true,defenseTrophies:-40}]});
  const header=await saveLegendSample(dir,retry);
  assert.equal(header.battles,1);
  assert.equal((await queryLegendSamples(dir,{...today,from:'2026-11-30'})).battles,1);
});

test('并发切换筛选复用同份历史且依据文件替换失效', async t => {
  const dir=await directory(t);
  const original=fixture();
  await saveLegendSample(dir,original);
  const opts={from:'2026-12-01',to:'2026-12-01'};
  const [a,b,c]=await Promise.all([
    queryLegendSamples(dir,{...opts,rosterFilter:{date:opts.from,rankType:'region',locationId:7}}),
    queryLegendSamples(dir,{...opts,rosterFilter:{date:opts.from,rankType:'global',minRank:23}}),
    queryLegendSamples(dir,{...opts,direction:'defense',playerTag:'#BBB'}),
  ]);
  assert.deepEqual([a.battles,b.battles,c.battles],[1,0,1]);
  const extra={...original.battles[0],timestamp:'2026-12-01T07:50:00Z'};
  await saveLegendSample(dir,fixture({battles:[extra]}));
  assert.equal((await queryLegendSamples(dir,opts)).battles,2);
});
