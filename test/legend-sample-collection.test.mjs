import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getLegendCollectionStatus, runLegendCollection } from '../legend-sample-collection.mjs';

const clock = () => Date.parse('2026-12-02T05:00:00Z');

async function testArchive(t) {
  const directory = await mkdtemp(join(tmpdir(), 'legend-manual-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  return { directory, clock, target:2, getToken:() => 'fixture-token' };
}

function sample(count = 2) {
  return { startedAt:'2026-12-02T05:00:00Z', finishedAt:'2026-12-02T05:05:00Z',
    settledBattleDate:'2026-12-01', settledComplete:count === 2, stats:{target:2, boards:3, totalBoards:3},
    players:[{tag:'#AAA'}, {tag:'#BBB'}].slice(0,count), battles:[] };
}

test('手动和定时共用采集锁，实时读取同一进度，旧版完整归档可直接复用', async t => {
  const options = await testArchive(t);
  const read = () => getLegendCollectionStatus(options.directory, options);
  assert.equal((await read()).state,'idle');
  let resume, gathering;
  const ready = new Promise(resolve => { gathering = resolve; });
  const held = new Promise(resolve => { resume = resolve; });
  const collecting = runLegendCollection({...options, collect:async ({ onProgress }) => {
    onProgress({phase:'boards', boards:1, totalBoards:3});
    onProgress({phase:'seeds', boards:3, totalBoards:3, players:1, battles:8});
    gathering();
    await held;
    return sample();
  }});
  await ready;
  const status = await read();
  assert.deepEqual([status.state,status.phase,status.runDate,status.settledBattleDate,status.players,status.battles],
    ['running','seeds','2026-12-02','2026-12-01',1,8]);
  const blocked = () => assert.fail('重复任务无需读取凭据或发请求');
  const joining = {...options, getToken:blocked, collect:blocked};
  const second = await runLegendCollection(joining);
  assert.equal(second.attached,true);
  assert.equal(second.status.runId,status.runId);
  resume();
  assert.equal((await collecting).status.state,'complete');
  await unlink(join(options.directory, '.work', 'settled-status.json'));
  assert.equal((await read()).players,2);
  assert.equal((await runLegendCollection(joining)).status.state,'complete');
  const next = await getLegendCollectionStatus(options.directory, {...options, clock:() => clock()+86_400_000});
  assert.deepEqual([next.state,next.settledBattleDate],['idle','2026-12-02']);
});

test('中断和部分采集显示可重试状态，修复后使用同一归档，错误不含令牌', async t => {
  const options = await testArchive(t);
  const file = join(options.directory, '.work', 'settled-status.json');
  const read = () => getLegendCollectionStatus(options.directory, options);
  await assert.rejects(runLegendCollection({...options, getToken:() => ''}), /请先保存/);
  assert.match((await read()).message, /请先保存/);
  await assert.rejects(runLegendCollection({...options, collect:async () => {
    throw Object.assign(new Error('请求出错 fixture-token'), {partialSample:sample(1)});
  }}), /\[redacted\]/);
  const status = await read();
  assert.deepEqual([status.state,status.players],['error',1]);
  assert.ok(!(await readFile(file, 'utf8')).includes('fixture-token'));
  await writeFile(file, JSON.stringify({...status,state:'running'}));
  assert.match((await read()).message,/已中断/);
  const retry = await runLegendCollection({...options, collect:async () => sample()});
  assert.equal(retry.summary.settledPlayers,2);
  assert.equal((await read()).state,'complete');
});
