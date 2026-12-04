import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { listLatestPlayers, listLegendSamples, queryLegendBandOverview, queryLegendSamplePlayers, queryLegendSamples, saveLegendSample, searchArchivedPlayers } from '../legend-sample-archive.mjs';
import { bandCsv, strategyCsv } from '../desktop/legend-history-csv.mjs';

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

function scoredHits(day, tag, direction, cups, strategy) {
  return cups.map((delta, i) => {
    const opponent = '#BASE' + i;
    const attack = direction === 'attack';
    return { timestamp:day + 'T07:' + String(i).padStart(2,'0') + ':00Z',
      ...(attack ? {attackerTag:tag, defenderTag:opponent, attackTrophies:delta, attackObserved:true}
        : {attackerTag:opponent, defenderTag:tag, defenseTrophies:delta, defenseObserved:true}),
      stars:delta == null ? null : Math.abs(delta) === 40 ? 3 : 2,
      strategy:Array.isArray(strategy) ? strategy[i] : strategy, armyShareCode:'u8x8' };
  });
}

test('万人总览与历史按当日完整进攻筛选同一批玩家，汇总、名单、逐场和导出随之改变', async t => {
  const dir = await directory(t);
  const day = '2026-11-30', capture = '2026-12-01';
  const tags = ['#EDGE','#HIGH','#LOW','#SEVEN','#MISSING','#NINE'];
  const players = tags.map(tag => ({tag,trophies:tag === '#HIGH' ? 5100 : 5050}));
  const dragonAndBowlers = ['龙流','龙流','龙流','龙流','蓝胖','蓝胖','蓝胖','蓝胖'];
  const battles = [
    ...scoredHits(day,'#EDGE','attack',[40,40,40,40,40,40,20,20],dragonAndBowlers),
    ...scoredHits(day,'#HIGH','attack',Array(8).fill(40),'狗球'),
    ...scoredHits(day,'#LOW','attack',[40,40,40,40,40,40,20,19],'雪怪'),
    ...scoredHits(day,'#SEVEN','attack',Array(7).fill(40),'雪怪'),
    ...scoredHits(day,'#MISSING','attack',[40,40,40,40,40,40,40,null],Array(7).fill('雪怪').concat('火球')),
    ...scoredHits(day,'#NINE','attack',Array(9).fill(40),'雪怪'),
    ...scoredHits(day,'#EDGE','defense',Array(8).fill(-30),'飞龙'),
    ...scoredHits(day,'#HIGH','defense',Array(7).fill(-30),'矿猪'),
    ...scoredHits(day,'#LOW','defense',Array(8).fill(-20),'雪怪'),
  ];
  await saveLegendSample(dir,fixture({ players, battles:[...battles,battles[0]],
    stats:{target:players.length}, settledBattleDate:day, settledComplete:true }));
  const history = {historyPeriod:true,from:day,to:day};
  const filter = {attack:280};
  for (const period of [{date:capture},history]) {
    const query = {...period,playerFilters:filter};
    const found = await queryLegendBandOverview(dir,query);
    assert.deepEqual([found.cohortPlayers,found.total,found.samplePlayers,found.battles,found.identifiedScored,
      found.threeStars,found.averageDailyAttack,found.attackDays],[2,2,6,16,16,14,300,2]);
    assert.deepEqual(found.rows.map(p=>p.tag).sort(), ['#EDGE','#HIGH']);
    assert.ok(found.availableStyles.includes('雪怪'));
    assert.deepEqual(found.strategies.map(s=>[s.strategy,s.scoredCount,s.threeStarCount]).sort(),
      [['狗球',8,8],['蓝胖',4,2],['龙流',4,4]].sort());
    const dragon = found.strategies.find(s=>s.strategy === '龙流');
    assert.deepEqual(dragon.highestRatePlayers.map(p=>p.playerTag),['#EDGE']);
    assert.deepEqual(dragon.lineups.map(p=>p.playerTag),['#EDGE']);
    const defense = await queryLegendBandOverview(dir,{...query,direction:'defense'});
    assert.deepEqual(defense.rows.map(p=>p.tag).sort(),['#EDGE','#HIGH']);
    assert.deepEqual([defense.battles,defense.averageDailyDefense,defense.defenseDays],[15,-240,1]);
    assert.deepEqual(defense.strategies.map(s=>s.strategy).sort(),['矿猪','飞龙'].sort());
    assert.equal((await queryLegendBandOverview(dir,{...query,playerTag:'#LOW'})).battlesRows.length,0);

    const pick = async playerFilters => (await queryLegendBandOverview(dir,{...period,playerFilters})).rows.map(p=>p.tag).sort();
    assert.deepEqual(await pick({...filter,net:'at40'}),['#EDGE']);
    const mixed = {...filter,styles:['龙流','蓝胖'],rate:'at75',sample:4};
    assert.deepEqual(await pick(mixed),['#EDGE']);
    assert.deepEqual(await pick({...mixed,perStyle:true}),[]);
    assert.deepEqual(await pick({...mixed,styles:['龙流'],rate:'perfect',perStyle:true}),['#EDGE']);
    assert.deepEqual(await pick({styles:['火球']}),['#MISSING']);
    assert.deepEqual(await pick({styles:['火球'],sample:8}),[]);
    assert.deepEqual(await pick({}),[...tags].sort());
    const csv = await bandCsv(dir,query);
    assert.match(csv.text,/#EDGE/);
    assert.match(csv.text,/#HIGH/);
    assert.doesNotMatch(csv.text,/#LOW|#SEVEN|#MISSING|#NINE/);
    const csvLines = csv.text.trim().split('\r\n');
    assert.match(csvLines[0],/"日均进攻杯","完整进攻日","日均防守杯","完整防守日","日均净杯","完整攻防日"$/);
    assert.match(csvLines.find(line=>line.includes('"#EDGE"')),/,280,1,-240,1,40,1$/);
  }
  const band = await queryLegendBandOverview(dir,{date:capture,minTrophies:5050,maxTrophies:5050,playerFilters:filter});
  assert.deepEqual(band.rows.map(p=>p.tag),['#EDGE']);
  const styles = await strategyCsv(dir,{...history,playerFilters:filter});
  assert.match(styles.text,/狗球/);
  assert.doesNotMatch(styles.text,/雪怪|火球/);
});

test('跨日门槛按每人的完整日取平均，净杯只使用同日完整进攻和防守', async t => {
  const dir = await directory(t);
  const first = '2026-11-30', second = '2026-12-01';
  const players = [{tag:'#BOTH'},{tag:'#SPLIT'},{tag:'#LOW'}];
  async function settle(day, capture, battles, roster = players) {
    await saveLegendSample(dir,fixture({startedAt:capture+'T05:00:00Z',finishedAt:capture+'T06:00:00Z',
      players:roster,battles,stats:{target:roster.length},settledBattleDate:day,settledComplete:true}));
  }
  await settle(first,second,[
    ...scoredHits(first,'#BOTH','attack',Array(8).fill(40),'龙流'),
    ...scoredHits(first,'#BOTH','defense',Array(8).fill(-35),'龙流'),
    ...scoredHits(first,'#SPLIT','attack',Array(8).fill(35),'狗球'),
    ...scoredHits(first,'#LOW','attack',Array(8).fill(40),'雪怪'),
  ],[...players,{tag:'#ABSENT'}]);
  await settle(second,'2026-12-02',[
    ...scoredHits(second,'#BOTH','attack',Array(8).fill(30),'蓝胖'),
    ...scoredHits(second,'#BOTH','defense',Array(7).fill(-40),'龙流'),
    ...scoredHits(second,'#SPLIT','defense',Array(8).fill(-10),'狗球'),
    ...scoredHits(second,'#LOW','attack',[30,30,30,30,30,30,30,29],'雪怪'),
    ...scoredHits(second,'#ABSENT','attack',Array(8).fill(40),'矿猪'),
  ]);
  const range = {historyPeriod:true,from:first,to:second,playerFilters:{attack:280}};
  const period = await queryLegendBandOverview(dir,range);
  assert.deepEqual(period.rows.map(p=>p.tag).sort(),['#BOTH','#SPLIT']);
  assert.deepEqual([period.cohortPlayers,period.battles,period.averageDailyAttack,period.attackDays],[2,24,280,3]);
  const matched = await queryLegendBandOverview(dir,{...range,playerFilters:{attack:280,net:'at40',sample:16}});
  assert.deepEqual(matched.rows.map(p=>[p.tag,p.attackDays,p.averageDailyAttack,p.completedDays,p.averageDailyNet]),
    [['#BOTH',2,280,1,40]]);
  assert.deepEqual(matched.strategies.map(s=>s.strategy).sort(),['龙流','蓝胖'].sort());
  const dayTwo = await queryLegendBandOverview(dir,{...range,from:second});
  assert.deepEqual([dayTwo.cohortPlayers,dayTwo.battles,dayTwo.strategies],[0,0,[]]);
});

test('旧滚动归档可以按战报日筛人，翻页仍以全部命中者计算人数和出场率', async t => {
  const dir = await directory(t);
  const day = '2026-11-30';
  const players = Array.from({length:27}, (_, i) => ({tag:'#PV'+i,trophies:5200-i}));
  const battles = players.flatMap(({tag},i) =>
    scoredHits(day,tag,'attack',Array(i < 26 ? 8 : 7).fill(40),i < 13 ? '龙流' : '狗球'));
  await saveLegendSample(dir,fixture({players,battles}));
  const query = {historyPeriod:true,from:day,to:day,playerFilters:{attack:280},pageSize:25};
  const first = await queryLegendBandOverview(dir,query);
  const second = await queryLegendBandOverview(dir,{...query,page:2});
  assert.deepEqual([first.total,first.rows.length,second.cohortPlayers,second.rows.length,second.page],[26,25,26,1,2]);
  assert.deepEqual(second.strategies.map(s=>s.scoredCount),[104,104]);
  assert.deepEqual(second.strategies,first.strategies);
  const full = await queryLegendBandOverview(dir,query,true);
  assert.deepEqual([...first.rows,...second.rows].map(p=>p.tag),full.rows.map(p=>p.tag));
  assert.equal(full.rows.some(p=>p.tag === '#PV26'),false);
});

test('archive name search matches partial names and tags, keeps namesakes and refreshes after daily collection', async t => {
  const dir = await directory(t);
  const search = query => searchArchivedPlayers(dir, query);
  const write = (date, pairs) => saveLegendSample(dir, fixture({
    startedAt: date + 'T06:00:00Z', finishedAt: date + 'T07:00:00Z', battles: [],
    players: pairs.map(([tag, name]) => ({ tag, name })),
  }));
  assert.deepEqual(await search('Alice'), []);
  await write('2026-12-01', [
    ['#CCC', 'ⓐlice'], ['#AAA', 'Alice'], ['#BBB', 'B Alice'], ['#DDD', 'Alice蓝胖'], ['#EEE', '星辰'],
  ]);
  const [matches, chinese] = await Promise.all([search('aLIce'), search('辰')]);
  assert.deepEqual(matches.slice(0, 2).map(r => r.playerTag).sort(), ['#AAA', '#CCC']);
  assert.deepEqual(matches.slice(2).map(r => r.playerTag), ['#DDD', '#BBB']);
  assert.deepEqual(chinese, [{ playerTag:'#EEE', playerName:'星辰' }]);
  assert.deepEqual(await search('#eE'), chinese);
  assert.deepEqual(await search('   '), []);

  await write('2026-12-02', [['#AAA', '改名'], ['#EEE', '#EEE']]);
  assert.deepEqual(await search('改名'), [{ playerTag:'#AAA', playerName:'改名' }]);
  assert.deepEqual(await search('星'), chinese);
  assert.equal((await search('alice')).some(r => r.playerTag === '#AAA'), false);
  await write('2026-12-02', [['#NEW', '新加入']]);
  assert.deepEqual(await search('加入'), [{ playerTag:'#NEW', playerName:'新加入' }]);
  await rm(join(dir, '2026-12-02.ndjson.gz'));
  assert.deepEqual(await search('改名'), []);
  assert.deepEqual(await search('#aaa'), [{ playerTag:'#AAA', playerName:'Alice' }]);
});

test('历史日历只包含实际有战报的联赛日，兼容有空档的旧包', async t => {
  const dir = await directory(t);
  const source = fixture();
  source.battles[1].timestamp = '2026-11-29T04:59:59Z';
  const saved = await saveLegendSample(dir, source);
  const expected = ['2026-11-28', '2026-12-01'];
  assert.deepEqual(saved.battleDates, expected);
  const path = join(dir, saved.fileName);
  const [first, ...rows] = gunzipSync(await readFile(path)).toString('utf8').split('\n');
  const legacy = JSON.parse(first);
  delete legacy.battleDates;
  await writeFile(path, gzipSync([JSON.stringify(legacy), ...rows].join('\n')));
  const [lightweight] = await listLegendSamples(dir);
  assert.equal(lightweight.battleDates, undefined);
  const [reread] = await listLegendSamples(dir, {includeBattleDates:true});
  assert.deepEqual(reread.battleDates, expected);
});

test('结算进度独立于同日滚动快照人数，重试不丢已归档的战斗或篡改杯数观察日',async t => {
  const dir=await directory(t);
  const settledBattleDate='2026-11-30';
  const rolling=fixture({stats:{target:2}});
  const original=await saveLegendSample(dir,rolling);
  assert.equal(original.settledComplete,undefined);
  const settled={...rolling,settledBattleDate,settledComplete:false,players:[rolling.players[0]],battles:[
    {...rolling.battles[0],timestamp:'2026-12-01T04:59:59Z'}
  ]};
  const partial=await saveLegendSample(dir,settled);
  assert.deepEqual([partial.players,partial.settledPlayers,partial.settledComplete,partial.battles],[2,1,false,3]);
  const complete=await saveLegendSample(dir,{...settled,players:rolling.players,settledComplete:true});
  assert.deepEqual([complete.date,complete.settledBattleDate,complete.settledPlayers,complete.settledComplete,
    complete.earliestObservationDate,complete.latestObservationDate],['2026-12-01',settledBattleDate,2,true,'2026-12-01','2026-12-01']);
  await assert.rejects(saveLegendSample(dir,{...settled,battles:[rolling.battles[0]]}),/目标联赛日以外/);
  await saveLegendSample(dir,rolling);
  const [replayed]=await listLegendSamples(dir);
  assert.deepEqual([replayed.settledComplete,replayed.settledPlayers,replayed.battles],[true,2,3]);
  assert.equal((await queryLegendSamplePlayers(dir,{date:settledBattleDate})).total,0);
  assert.equal((await queryLegendSamplePlayers(dir,{date:'2026-12-01'})).total,2);
});

test('万人杯段按同批实测杯数包含两个端点，双方视角和战报钻取始终使用同一名单', async t => {
  const dir = await directory(t);
  const scores = [4999,5000,5049,5050,5060,5061,5100,5101];
  const players = scores.map((score,i) => ({tag:'#T'+i,name:'n'+i,trophies:score+123,globalRank:5000+i,
    source:'region',regionRanks:[{locationId:7,rank:10+i}],reportOk:true}));
  function hit(day,hour,attackerTag,defenderTag,strategy,stars) {
    return { timestamp:day+'T'+hour+':00:00Z',attackerTag,defenderTag,strategy,stars,attackObserved:true,
      attackTrophies:stars===3 ? 40 : null, armyShareCode:'u8x8' };
  }
  const week1 = '2026-11-28', week2 = '2026-12-01';
  await saveLegendSample(dir,fixture({players,battles:[
    hit(week1,'09','#T1','#T3','龙流',null),
    hit(week1,'10','#T2','#T4','蓝胖',1),
    hit(week2,'09','#T1','#T3','龙流',3),
    hit(week2,'10','#T6','#T3',null,3),
    hit(week2,'11','#T3','#T4','蓝胖',2),
    hit(week2,'12','#T4','#T5','龙流',1),
  ]}));
  const date = '2026-12-02';
  const stamp = date+'T05:35:00Z';
  const reference = [{kind:'legend-baseline',date,version:1,sourceDate:week2,startedAt:stamp,finishedAt:stamp,players:8,reports:8},
    ...scores.map((trophies,i) => ({tag:'#T'+i,trophies,observedAt:stamp,status:'ok',globalRank:i===3?5011:null}))];
  await writeFile(join(dir,date+'.baseline.ndjson.gz'),gzipSync(reference.map(row => JSON.stringify(row)).join('\n')));
  const range = {minTrophies:5050,maxTrophies:5060,direction:'defense'};
  const result = await queryLegendBandOverview(dir,range);
  assert.deepEqual([result.date,result.basis,result.from,result.to,result.cohortPlayers,result.samplePlayers],[date,'baseline',week1,week2,2,8]);
  assert.deepEqual(result.rows.map(row => [row.tag,row.name,row.source,row.globalRank,row.trophies,row.regionRankDate]),
    [['#T4','n4','region',null,5060,week2],['#T3','n3','region',5011,5050,week2]]);
  assert.deepEqual([result.battles,result.identified,result.identifiedScored,result.scored,result.threeStars],[5,4,3,4,2]);
  assert.deepEqual(result.strategies.map(s => [s.strategy,s.scoredCount,s.threeStarCount,s.playerCount]),[['蓝胖',2,0,1],['龙流',1,1,1]]);
  assert.equal(result.strategies[0].topPlayers[0].playerName,'n4');
  assert.equal(result.strategies[0].highestRatePlayers,undefined);
  assert.equal(result.strategies[0].lineups[0].playerName,'n3');
  assert.equal(result.strategies[0].lineups[0].defenderTag,'#T4');
  assert.ok(result.strategies[0].lineups[0].army.troops.length);
  const match = await queryLegendBandOverview(dir,{...range,strategy:'龙流',playerTag:'T3'});
  assert.equal(match.total,1);
  assert.equal(match.rows[0].strategyCount,1);
  assert.deepEqual([match.rows[0].attacks,match.rows[0].defenses,match.rows[0].defenseRate,match.rows[0].commonStrategy],[1,3,1,'蓝胖']);
  assert.deepEqual(match.battlesRows.map(row => [row.attackerName,row.defenderName,row.stars]),[['n1','n3',3]]);
  const empty = await queryLegendBandOverview(dir,{...range,playerTag:'T1'});
  assert.equal(empty.total,0);
  assert.equal(empty.battlesRows.length,0);
  const attack = await queryLegendBandOverview(dir,{...range,direction:'attack',strategy:'龙流'});
  assert.deepEqual([attack.rows[0].tag,attack.rows[0].strategyCount,attack.battles],['#T4',1,2]);
  assert.equal((await queryLegendBandOverview(dir,{minTrophies:5000,maxTrophies:5100})).total,6);
  assert.equal((await queryLegendBandOverview(dir,{minTrophies:5060,maxTrophies:5060})).total,1);
  assert.equal((await queryLegendBandOverview(dir,{...range,from:week2,to:week2})).battles,3);
  await assert.rejects(queryLegendBandOverview(dir,{minTrophies:5060,maxTrophies:5050}),/下限/);
  const file = await bandCsv(dir,{...range,direction:'attack',strategy:'龙流'});
  assert.match(file.text,/#T4/);
  assert.doesNotMatch(file.text,/#T3/);
});

test('结算采集后万人总览只计上一联赛日，13:30 杯数基准和手选日期分别生效', async t => {
  const dir = await directory(t);
  const date = '2026-12-01', settledBattleDate = '2026-11-30';
  const battles = ['2026-11-30T04:59:59Z', '2026-11-30T05:00:00Z', '2026-12-01T04:59:59Z', '2026-12-01T05:00:00Z']
    .map((timestamp, index) => ({ attackerTag:'#AAA', defenderTag:'#D'+index, timestamp, strategy:'龙流',
      stars:3, attackObserved:true }));
  await saveLegendSample(dir, fixture({ battles, stats:{target:2} }));
  const old = await queryLegendBandOverview(dir, {date});
  assert.equal(old.settledBattleDate, null);
  await saveLegendSample(dir, fixture({ battles:battles.slice(1,3), stats:{target:2}, settledBattleDate, settledComplete:true }));
  const beforeBaseline = await queryLegendBandOverview(dir);
  assert.deepEqual([beforeBaseline.date,beforeBaseline.basis,beforeBaseline.settledBattleDate,beforeBaseline.from,beforeBaseline.to,beforeBaseline.battles],
    [date,'observation',settledBattleDate,settledBattleDate,settledBattleDate,2]);
  const observedAt = date+'T05:30:00Z';
  const reference = [{kind:'legend-baseline',date,version:1,sourceDate:date,startedAt:observedAt,finishedAt:observedAt,players:1,reports:1},
    {tag:'#AAA',trophies:5050,observedAt,status:'ok'}];
  await writeFile(join(dir,date+'.baseline.ndjson.gz'),gzipSync(reference.map(row => JSON.stringify(row)).join('\n')));
  const band = await queryLegendBandOverview(dir, {minTrophies:5050,maxTrophies:5050});
  assert.deepEqual([band.basis,band.settledBattleDate,band.rows[0].tag,band.rows[0].attacks,band.battles], ['baseline',settledBattleDate,'#AAA',2,2]);
  const next = await queryLegendBandOverview(dir, {date,from:date,to:date});
  assert.deepEqual([next.from,next.to,next.settledBattleDate,next.battles], [date,date,null,1]);
});

test('历史区间按每天自己的基准或观察名册计算，跨天去重，详情与总览同口径',async t => {
  const dir=await directory(t);
  const first='2026-11-30',second='2026-12-01',third='2026-12-02';
  const hit=(day,i,attackerTag,defenderTag,strategy='龙流')=>({timestamp:day+'T06:0'+i+':00Z',
    attackerTag,defenderTag,strategy,stars:3,attackObserved:true,defenseObserved:true,armyShareCode:'u8x8'});
  const day1=[hit(first,1,'#AA','#BB'),hit(first,2,'#BB','#AA','额外'),hit(first,3,'#CC','#AA','额外')];
  const day2=[hit(second,1,'#AA','#CC','额外'),hit(second,2,'#BB','#AA'),hit(second,3,'#CC','#BB')];
  const save=(date,settledBattleDate,tags,battles)=>saveLegendSample(dir,fixture({startedAt:date+'T05:01:00Z',
    finishedAt:date+'T05:10:00Z',stats:{target:tags.length},settledComplete:!!settledBattleDate,settledBattleDate,
    players:tags.map((tag,i)=>({tag,name:tag+'-'+date,trophies:5050+i,reportOk:true})),battles}));
  await save(second,first,['#AA','#BB'],day1);
  const baseTime=second+'T05:30:00Z';
  const base=[{kind:'legend-baseline',version:1,date:second,sourceDate:second,startedAt:baseTime,finishedAt:baseTime,players:2,reports:1},
    {tag:'#AA',status:'ok',trophies:5099,observedAt:baseTime},{tag:'#DD',status:'missing',trophies:null}];
  await writeFile(join(dir,second+'.baseline.ndjson.gz'),gzipSync(base.map(row=>JSON.stringify(row)).join('\n')));
  await save(third,second,['#BB','#CC'],day2);
  // A previously downloaded rolling package contains some of the same battles.
  await save(first,null,['#OLD'],[day1[0],day1[1]]);
  // Only a baseline has arrived for the following observation day.
  const next='2026-12-03', nextTime=next+'T05:30:00Z';
  await writeFile(join(dir,next+'.baseline.ndjson.gz'),gzipSync([
    {kind:'legend-baseline',date:next,version:1,players:1,reports:1,startedAt:nextTime,finishedAt:nextTime},
    {tag:'#FUTURE',status:'ok',observedAt:nextTime,trophies:5150}].map(r=>JSON.stringify(r)).join('\n')));
  const days={historyPeriod:true,from:first,to:second};
  for(const [date,day] of [[second,first],[third,second]]) for(const direction of ['attack','defense']){
    const active=await queryLegendBandOverview(dir,{date,direction});
    const historical=await queryLegendBandOverview(dir,{...days,from:day,to:day,direction});
    assert.deepEqual([historical.cohortPlayers,historical.battles,historical.strategies],
      [active.cohortPlayers,active.battles,active.strategies]);
    assert.deepEqual(historical.rows.map(r=>r.tag).sort(),active.rows.map(r=>r.tag).sort());
  }
  assert.equal((await queryLegendBandOverview(dir)).date,third);
  const combined=await queryLegendBandOverview(dir,days);
  assert.deepEqual([combined.total,combined.cohortPlayers,combined.battles,combined.identifiedScored],[4,4,3,3]);
  assert.deepEqual(combined.strategies.map(s=>s.strategy),['龙流']);
  assert.equal(combined.rows.at(-1).tag,'#DD');
  const detail=await queryLegendBandOverview(dir,{...days,playerTag:'#AA',strategy:'龙流'});
  assert.deepEqual(detail.battlesRows.map(r=>r.timestamp),[new Date(day1[0].timestamp).toISOString()]);
  const defense=await queryLegendBandOverview(dir,{...days,direction:'defense',playerTag:'#AA'});
  assert.deepEqual(defense.battlesRows.map(r=>r.attackerTag),['#CC','#BB']);
  const csv=await bandCsv(dir,{...days,strategy:'龙流'});
  assert.match(csv.text,/#AA/);
  assert.doesNotMatch(csv.text,/#DD|#OLD|#FUTURE/);
  const none=await queryLegendBandOverview(dir,{...days,from:'2025-11-30',to:'2025-12-02',page:5});
  assert.deepEqual([none.total,none.battles,none.page,none.rows.length],[0,0,1,0]);
});

test('历史单日 320 杯按八场实际进攻得杯确认，跨流派统计，缺明细时保留未知',async t => {
  const dir=await directory(t),day='2026-12-01';
  const tags=['#ONE','#SIX','#MIX','#OTHER','#MISSING','#SEVEN','#ZERO','#EMPTY'];
  const players=tags.map((tag,i)=>({tag,trophies:5200-i}));
  const battles=[];
  function hits(tag,count,settings={}) {
    for(let i=0;i<count;i++) battles.push({attackerTag:tag,defenderTag:'#DEF',
      timestamp:new Date(Date.UTC(2026,11,1,7,i)).toISOString(),
      stars:3,attackTrophies:40,strategy:'龙流',attackObserved:true,
      ...(i===count-1 ? settings.last : {}),...settings.all});
  }
  hits('#ONE',1);
  hits('#SIX',6);
  hits('#MIX',8,{last:{strategy:'蓝胖'}});
  hits('#OTHER',8,{all:{strategy:'蓝胖'}});
  hits('#MISSING',8,{last:{attackTrophies:null,attackObserved:false,defenseObserved:true,defenseTrophies:-40}});
  hits('#SEVEN',8,{last:{stars:2,attackTrophies:25}});
  hits('#ZERO',1,{all:{stars:0,attackTrophies:0}});
  await saveLegendSample(dir,fixture({players,battles}));
  const query={historyPeriod:true,from:day,to:day,direction:'attack',sort:'attackRate',order:'desc'};
  const view=await queryLegendBandOverview(dir,query);
  assert.equal(view.perfectDayPlayers,2);
  assert.deepEqual(view.rows.map(r=>[r.tag,r.attackTrophies]),[
    ['#MIX',320],['#OTHER',320],['#MISSING',null],['#SIX',240],['#ONE',40],['#SEVEN',305],['#ZERO',0],['#EMPTY',null]]);
  assert.equal(view.rows.find(r=>r.tag==='#SEVEN').attackRate,7/8);
  const perfect=await queryLegendBandOverview(dir,{...query,onlyPerfectDay:true},true);
  assert.deepEqual([perfect.total,perfect.perfectDayPlayers,perfect.rows.map(r=>r.tag)],[2,2,['#MIX','#OTHER']]);
  assert.deepEqual([perfect.battles,perfect.strategies],[view.battles,view.strategies]);
  const strategy=await queryLegendBandOverview(dir,{...query,strategy:'龙流',onlyPerfectDay:true});
  assert.deepEqual([strategy.perfectDayPlayers,strategy.total,strategy.rows[0].strategyCount,strategy.rows[0].attackTrophies],[1,1,7,320]);
  const detail=await queryLegendBandOverview(dir,{...query,playerTag:'#MIX'});
  assert.equal(detail.perfectDayPlayers,2);
  assert.equal(detail.battlesRows.length,8);
  const ascending=await queryLegendBandOverview(dir,{...query,sort:'attackTrophies',order:'asc'});
  assert.equal(ascending.rows[0].tag,'#ZERO');
  assert.ok(ascending.rows.slice(-2).every(r=>r.attackTrophies==null));
  for(const outside of [{to:'2026-12-02'},{direction:'defense'}]){
    const other=await queryLegendBandOverview(dir,{...query,...outside,onlyPerfectDay:true});
    assert.deepEqual([other.perfectDayPlayers,other.total,other.rows.find(r=>r.tag==='#MIX').attackTrophies],[null,tags.length,320]);
  }
});

test('旧滚动档的前一日只呈现有该日实测记录的主体，保留历史班次和无记录日期',async t => {
  const dir=await directory(t),from='2026-11-30';
  const old=fixture();
  await saveLegendSample(dir,old);
  const view=await queryLegendBandOverview(dir,{historyPeriod:true,from,to:from});
  assert.equal(view.total,1);
  assert.deepEqual([view.rows[0].tag,view.rows[0].attacks,view.rows[0].observationDate],['#BBB',1,'2026-12-01']);
  const next=await queryLegendBandOverview(dir,{historyPeriod:true,from:'2026-12-01',to:'2026-12-01'});
  assert.equal(next.total,2);
  assert.equal(next.battles,1);
});

test('杯段与历史的日均攻防杯分开按完整人日加权，沿用当天的样本名单', async t => {
  const dir = await directory(t);
  const first = '2026-11-30', second = '2026-12-01', third = '2026-12-02';
  const sample = ['#PA', '#PB', '#PC', '#PD', '#PE'].map((tag, index) => ({
    tag, trophies: tag === '#PC' ? 5200 : 5050 + index, reportOk:true,
  }));
  function side(day, tag, direction, count, cups, missingLast = false) {
    return Array.from({length:count}, (_, i) => {
      const opponent = '#OP' + i;
      const delta = missingLast && i === count - 1 ? null : cups;
      const roles = direction === 'attack'
        ? {attackerTag:tag, defenderTag:opponent, attackTrophies:delta, attackObserved:true}
        : {attackerTag:opponent, defenderTag:tag, defenseTrophies:delta, defenseObserved:true};
      return {...roles, timestamp:`${day}T08:0${i}:00Z`};
    });
  }
  async function settle(date, day, players, battles) {
    await saveLegendSample(dir, fixture({startedAt:date+'T05:01:00Z', finishedAt:date+'T05:15:00Z',
      stats:{target:players.length}, settledBattleDate:day, settledComplete:true, players, battles}));
  }
  const attacks = side(first, '#PA', 'attack', 8, 40);
  await settle(second, first, sample, [
    ...attacks, attacks[0], ...side(first,'#PA','defense',7,-30),
    ...side(first,'#PB','attack',8,40,true), ...side(first,'#PB','defense',8,0),
    ...side(first,'#PC','attack',8,30), ...side(first,'#PC','defense',9,-40),
    ...side(first,'#PD','attack',9,40), ...side(first,'#PD','defense',8,-40,true),
    ...side(first,'#PE','attack',4,40), ...side(first,'#PE','defense',4,-5),
  ]);
  await settle(third, second, sample.filter(p => p.tag !== '#PB'), [
    ...side(second,'#PA','attack',8,0), ...side(second,'#PA','defense',8,-15),
    ...side(second,'#PB','attack',8,40), ...side(second,'#PB','defense',8,-40),
    ...side(second,'#PC','attack',7,30), ...side(second,'#PC','defense',8,-20),
    ...side(second,'#PE','attack',4,40), ...side(second,'#PE','defense',4,-5),
  ]);
  async function averages(input) {
    const {averageDailyAttack,attackDays,averageDailyDefense,defenseDays} = await queryLegendBandOverview(dir,input);
    return [averageDailyAttack,attackDays,averageDailyDefense,defenseDays];
  }
  for (const direction of ['attack','defense']) {
    assert.deepEqual(await averages({date:second, minTrophies:5050, maxTrophies:5060, direction}), [320,1,0,1]);
    assert.deepEqual(await averages({historyPeriod:true, from:first, to:second, direction}), [560/3,3,-280/3,3]);
  }
  assert.deepEqual(await averages({date:third, minTrophies:5050, maxTrophies:5050}), [0,1,-120,1]);
  assert.deepEqual(await averages({date:second, minTrophies:5053, maxTrophies:5054}), [null,0,null,0]);
  assert.deepEqual(await averages({date:third, minTrophies:6000}), [null,0,null,0]);
});

test('万人默认以进攻方在杯段内的有效进攻比较三星率，列出所有等率玩家', async t => {
  const dir = await directory(t);
  const players = ['A','B','C','D','E','F','G','Z'].map((id,index) => ({
    tag:'#P'+id,name:'玩家'+id,trophies:5050+index,source:'region',reportOk:true,
  }));
  let battleMinute = 0;
  const battles = [];
  function add(attackerTag, strategy, stars, defenderTag = '#BASE') {
    battles.push({attackerTag,defenderTag,timestamp:new Date(Date.UTC(2026,11,1,7,battleMinute++)).toISOString(),
      strategy,stars,attackObserved:true});
  }
  // A has 2/4, B,C,D and E have 1/2. Unknown stars and other strategies cannot break their tie.
  for (const stars of [3,3,1,2]) add('#PA','气球冰狗',stars);
  for (const tag of ['#PB','#PC','#PD','#PE']) for (const stars of [2,3]) add(tag,'气球冰狗',stars);
  add('#PB','气球冰狗',null);
  add('#PC','龙流',3);
  add('#PF','气球冰狗',1);
  add('#PG','气球冰狗',null);
  add('#PZ','气球冰狗',3);
  for (const stars of [3,2,3]) add('#OUT','气球冰狗',stars,'#PF');
  add('#OUT','龙流',3,'#PF');
  add('#OUT','气球冰狗',2,'#PG');
  await saveLegendSample(dir,fixture({players,battles}));
  const range = {minTrophies:5050,maxTrophies:5056};
  const view = await queryLegendBandOverview(dir,range);
  assert.equal(view.direction,'attack');
  const dogs = view.strategies.find(s => s.strategy==='气球冰狗');
  assert.deepEqual([dogs.playerCount,dogs.threeStarCount,dogs.scoredCount,view.identifiedScored],[6,6,13,14]);
  assert.deepEqual(dogs.highestRatePlayers.map(p => [p.playerTag,p.threeStarCount,p.scoredCount,p.threeStarRate]),
    [['#PA',2,4,.5],['#PE',1,2,.5],['#PD',1,2,.5],['#PC',1,2,.5],['#PB',1,2,.5]]);
  const criterion = {...range,sort:'attackRate',order:'desc'};
  const attack = await queryLegendBandOverview(dir,{...criterion,strategy:'气球冰狗'});
  assert.deepEqual(attack.rows.map(p => p.tag),['#PA','#PE','#PD','#PC','#PB','#PF']);
  const playerC = attack.rows.find(p => p.tag === '#PC');
  assert.deepEqual([playerC.strategyCount,playerC.strategyThreeStars,playerC.strategyRate,playerC.attackRate],[2,1,.5,2/3]);
  const all = await queryLegendBandOverview(dir,criterion);
  assert.equal(all.rows[0].tag,'#PC');
  assert.equal(all.rows[0].strategyRate,null);
  const defenseCriteria = {...range,direction:'defense',strategy:'气球冰狗'};
  const defense = await queryLegendBandOverview(dir,{...defenseCriteria,sort:'defenseRate',order:'asc'});
  assert.deepEqual(defense.rows.map(p => [p.tag,p.strategyCount,p.strategyThreeStars,p.strategyRate,p.defenseRate]),
    [['#PG',1,0,0,0],['#PF',3,2,2/3,.75]]);
  const mostDefended = await queryLegendBandOverview(dir,{...defenseCriteria,sort:'defenses',order:'desc'});
  assert.equal(mostDefended.rows[0].tag,'#PF');
  const csv = await bandCsv(dir,defenseCriteria);
  assert.match(csv.text,/"该流派对手三星率"/);
  assert.match(csv.text,/"#PF"[^\r\n]+"75.00%","气球冰狗",3,"66.67%"/);
  const wider = await queryLegendBandOverview(dir,{...range,maxTrophies:5057});
  assert.deepEqual(wider.strategies.find(s => s.strategy==='气球冰狗').highestRatePlayers.map(p => p.playerTag),['#PZ']);
});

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
  const yesterday = {from:'2026-11-30', to:'2026-11-30', historyPeriod:true};
  assert.equal((await queryLegendBandOverview(dir, yesterday)).hasRecordedBattles, false);
  assert.equal((await queryLegendBandOverview(dir, {...today, historyPeriod:true})).hasRecordedBattles, true);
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
