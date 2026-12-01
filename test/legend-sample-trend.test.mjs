import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gzipSync } from 'node:zlib';
import { queryLegendSampleTrend } from '../legend-sample-trend.mjs';

async function fixture(dir, date, trophies, baseline = null) {
  const time = date + 'T17:00:00Z';
  const header = { kind:'legend-sample', version:3, date, players:1, startedAt:time, finishedAt:time,
    earliestObservationDate:date, latestObservationDate:date, locations:[] };
  // An unreadable line after the first battle detects any accidental scan of battle detail.
  const player = ['p', trophies == null ? '#OTHER' : '#AA', time, 'Fixture', trophies ?? 4900, 5002, 'region', 1, []];
  const text = [JSON.stringify(header), JSON.stringify(player), '["b"]', 'not a battle record'].join('\n');
  await writeFile(join(dir, date + '.ndjson.gz'), gzipSync(text));
  if (baseline == null) return;
  const baseTime = date + 'T05:32:01Z';
  const meta = { kind:'legend-baseline', version:1, date, players:1, reports:1, startedAt:baseTime, finishedAt:baseTime };
  const row = { tag:'#AA', observedAt:baseTime, status:'ok', trophies:baseline, globalRank:5001 };
  await writeFile(join(dir, date + '.baseline.ndjson.gz'), gzipSync(JSON.stringify(meta) + '\n' + JSON.stringify(row)));
}

test('cup trends keep actual zeroes, separate night and settlement samples, and label changes across gaps', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'legend-trend-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  await fixture(dir, '2026-12-01', 5000, 4970);
  await fixture(dir, '2026-12-02', 5050, 4960);
  await fixture(dir, '2026-12-03', null, 4960);
  await fixture(dir, '2026-12-05', 5030, 4975);
  const {tag,days} = await queryLegendSampleTrend(dir, {tag:'aa'});
  assert.equal(tag, '#AA');
  assert.deepEqual(days.map(row => [row.trophies,row.delta,row.baselineDelta]), [
    [5000,null,null], [5050,50,-10], [null,null,0], [5030,null,null],
  ]);
  assert.equal(days[2].globalRank, null);
  assert.equal(days[2].baselineGlobalRank, 5001);
  assert.equal(days[3].globalRank, 5002);
  assert.deepEqual([days[3].previousDate,days[3].intervalDays,days[3].changeSincePrevious], ['2026-12-02',3,-20]);
  assert.equal(days[3].baselineIntervalDays, 2);
  assert.equal(days[3].baselineChangeSincePrevious, 15);
  const first = await queryLegendSampleTrend(dir, {tag, to:'2026-12-01'});
  assert.deepEqual(first.days, days.slice(0,1));
  assert.deepEqual((await queryLegendSampleTrend(dir, {tag, to:'2026-11-30'})).days, []);
  await assert.rejects(queryLegendSampleTrend(dir, {tag:'../bad'}));
  await assert.rejects(queryLegendSampleTrend(dir, {tag,to:'2026-02-31'}));
});

test('a trend is capped at the most recent thirty archived league days', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'legend-trend-range-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  for (let i = 0; i < 33; i++) {
    const date = new Date(Date.UTC(2026, 9, i + 1)).toISOString().slice(0,10);
    await fixture(dir, date, i);
  }
  const trend = await queryLegendSampleTrend(dir,{tag:'#AA',limit:200});
  assert.equal(trend.days.length, 30);
  assert.equal(trend.days[0].trophies, 3);
  assert.equal(trend.days.at(-1).delta, 1);
  const first = await queryLegendSampleTrend(dir,{tag:'#AA', to:'2026-10-01'});
  assert.equal(first.days[0].trophies, 0);
});
