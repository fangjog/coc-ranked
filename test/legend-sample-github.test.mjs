import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { assetIdentity, downloadLegendHistory } from '../legend-sample-github.mjs';

test('sync verifies versioned archives and keeps a verified local file when a later download fails', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'coc-history-sync-test-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  let finishedAt = '2026-12-01T08:15:00.000Z', corrupted = false, downloads = 0;
  const date = '2026-12-01', fileName = date + '.ndjson.gz';
  const bytes = () => gzipSync(JSON.stringify({kind:'legend-sample',version:1,date,finishedAt,players:1}) + '\n');
  t.mock.method(globalThis, 'fetch', async url => {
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
