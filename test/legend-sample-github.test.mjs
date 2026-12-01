import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { assetIdentity, downloadLegendHistory, manifestFor } from '../legend-sample-github.mjs';
import { readLatestRankBand } from '../legend-sample-rank-band.mjs';

test('sync verifies versioned archives and keeps a verified local file when a later download fails', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'coc-history-sync-test-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  let finishedAt = '2026-12-01T08:15:00.000Z', corrupted = false, downloads = 0;
  const date = '2026-12-01', fileName = date + '.ndjson.gz';
  const bytes = () => gzipSync(JSON.stringify({kind:'legend-sample',version:1,date,finishedAt,players:1}) + '\n');
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/rank-index.json')) return new Response(null, {status:404});
    const buffer = bytes(), digest = createHash('sha256').update(buffer).digest('hex');
    const { tag, name } = assetIdentity({date,fileName,finishedAt},digest);
    if (url.endsWith('/index.json')) return Response.json({ version:1, files:[{tag, name, size:buffer.length}] });
    downloads++;
    return new Response(corrupted ? Buffer.alloc(buffer.length) : buffer);
  });
  assert.deepEqual(await downloadLegendHistory(directory), {downloaded:1,skipped:0});
  const previous = await readFile(join(directory,fileName));
  assert.deepEqual(await downloadLegendHistory(directory), {downloaded:0,skipped:1});
  assert.equal(downloads,1);
  finishedAt = '2026-12-01T09:10:00.000Z';
  corrupted = true;
  await assert.rejects(downloadLegendHistory(directory), /校验/);
  assert.deepEqual(await readFile(join(directory,fileName)), previous);
  assert.deepEqual((await readdir(directory)).filter(p => p.endsWith('.part')), []);
});

test('latest sync keeps the last battle archive alongside a later rank observation and baseline', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'coc-history-rank-index-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const files = [
    {date:'2026-11-30', suffix:'', kind:'legend-sample'},
    {date:'2026-12-01', suffix:'.baseline', kind:'legend-baseline'},
    {date:'2026-12-01', suffix:'.rank-band-5000-5100', kind:'legend-rank-band'},
  ];
  const manifests = { 'index.json':[], 'rank-index.json':[] };
  const downloads = new Map();
  for (const {date, suffix, kind} of files) {
    const finishedAt = date + 'T06:00:00.000Z', fileName = date + suffix + '.ndjson.gz';
    const header = {date,kind,version:1,startedAt:finishedAt,finishedAt,players:0,minRank:5000,maxRank:5100,distinctRanks:0};
    const buffer = gzipSync(JSON.stringify(header) + '\n');
    const {tag,name} = assetIdentity({date,fileName,finishedAt},createHash('sha256').update(buffer).digest('hex'));
    manifests[manifestFor(fileName)].push({tag,name,size:buffer.length});
    downloads.set(name,buffer);
  }
  assert.equal(manifests['index.json'].length,2);
  assert.equal(manifests['rank-index.json'].length,1);
  t.mock.method(globalThis,'fetch', async url => {
    const name = new URL(url).pathname.split('/').pop();
    return manifests[name] ? Response.json({version:1,files:manifests[name]}) : new Response(downloads.get(name));
  });
  assert.deepEqual(await downloadLegendHistory(directory,{latestOnly:true}), {downloaded:3,skipped:0});
  assert.equal((await readLatestRankBand(directory)).distinctRanks,0);
  assert.deepEqual(await downloadLegendHistory(directory,{latestOnly:true}), {downloaded:0,skipped:3});
});
