import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { publishPendingSamples } from '../scripts/publish-legend-history.mjs';

test('overlapping publishers wait and enumerate new files after the previous publisher exits', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'coc-publish-overlap-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const spool = join(directory, '.work', 'publish');
  await mkdir(spool, { recursive: true });
  const previous = new DatabaseSync(join(spool, 'publisher.sqlite'));
  previous.exec('BEGIN IMMEDIATE');
  const next = publishPendingSamples(directory);
  const badPackage = join(directory, '2026-12-01.baseline.ndjson.gz');
  try {
    // An empty scan would return immediately if it ran outside the lock.
    assert.equal(await Promise.race([next.then(() => 'finished'), delay(100, 'waiting')]), 'waiting');
    // Simulate the baseline appearing during another task's upload. A broken
    // package makes the rescan observable without invoking GitHub.
    await writeFile(badPackage, 'incomplete');
  } finally {
    previous.close();
  }
  await assert.rejects(next, { code: 'Z_DATA_ERROR' });
  await unlink(badPackage);
  await publishPendingSamples(directory);
});
