import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { assetIdentity, fileDigest, historyBranch, historyRepository, localPackages, manifestFor } from '../legend-sample-github.mjs';

const execute = promisify(execFile);
async function gh(args) {
  const { stdout } = await execute('gh', args, { windowsHide: true, timeout: 240000, maxBuffer: 4 * 1024 * 1024 });
  return stdout.trim();
}

async function change(path, method, body) {
  const operation = execute('gh', ['api', '--method', method, 'repos/' + historyRepository + '/' + path, '--input', '-'],
    { windowsHide: true, timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
  operation.child.stdin.end(JSON.stringify(body));
  const { stdout } = await operation;
  return JSON.parse(stdout);
}

async function recordAsset(summary, tag, name) {
  const manifest = manifestFor(summary.fileName);
  const file = { tag, name, size: summary.bytes, date: summary.date, fileName: summary.fileName,
    finishedAt: summary.finishedAt, players: summary.players, reports: summary.reports,
    battles: summary.battles, officiallyRanked: summary.officiallyRanked, distinctRanks: summary.distinctRanks };
  const message = 'Index ' + summary.fileName;
  for (let attempt = 0; attempt < 4; attempt++) {
    let existing;
    try {
      existing = JSON.parse(await gh(['api', 'repos/' + historyRepository + '/contents/' + manifest + '?ref=' + historyBranch]));
    } catch (error) {
      if (!/HTTP 404/i.test(error.stderr || error.message)) throw error;
    }
    let index = { version: 1, files: [] };
    if (existing) {
      // The Contents endpoint omits inline content for large multi-year indexes.
      const blob = existing.content ? existing : JSON.parse(await gh(['api', 'repos/' + historyRepository + '/git/blobs/' + existing.sha]));
      index = JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8'));
    }
    if (index.version !== 1 || !Array.isArray(index.files)) throw new Error('远程归档索引格式不受支持。');
    const old = index.files.find(item => item.fileName === file.fileName);
    if (old?.name === name || (old && old.name.split('_')[1] > name.split('_')[1])) return;
    index.files = index.files.filter(item => item.fileName !== file.fileName).concat(file).sort((a, b) => a.fileName.localeCompare(b.fileName));
    const content = JSON.stringify(index, null, 2) + '\n';
    try {
      if (existing || manifest === 'rank-index.json') {
        await change('contents/' + manifest, 'PUT', { message, branch: historyBranch, sha: existing?.sha,
          content: Buffer.from(content).toString('base64') });
      } else {
        // Create a separate data-only history. Software branches and tags stay independent.
        const tree = await change('git/trees', 'POST', { tree: [{ path: manifest, mode: '100644', type: 'blob', content }] });
        const commit = await change('git/commits', 'POST', { message, tree: tree.sha, parents: [] });
        await change('git/refs', 'POST', { ref: 'refs/heads/' + historyBranch, sha: commit.sha });
      }
      return;
    } catch (error) {
      if (attempt === 3 || !/HTTP (409|422)/i.test(error.stderr || error.message)) throw error;
    }
  }
}

export async function publishPendingSamples(directory, onPublished) {
  const spool = join(directory, '.work', 'publish');
  await mkdir(spool, { recursive: true });
  const lock = new DatabaseSync(join(spool, 'publisher.sqlite'));
  try {
    // Collect and Baseline may finish together. The second publisher rescans
    // after the first finishes; a process exit releases the SQLite lock.
    for (;;) {
      try { lock.exec('BEGIN IMMEDIATE'); break; }
      catch (error) {
        if (error.errcode !== 5) throw error;
        await delay(500);
      }
    }
    await publishPackages(directory, spool, onPublished);
  } finally {
    lock.close();
  }
}

async function publishPackages(directory, spool, onPublished) {
  for (const summary of await localPackages(directory)) {
    const receipt = join(spool, summary.fileName + '.json');
    let previous;
    try { previous = JSON.parse(await readFile(receipt, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    const source = join(directory, summary.fileName);
    const { mtimeMs } = await stat(source);
    if (previous?.mtimeMs === mtimeMs && previous.finishedAt === summary.finishedAt && previous.bytes === summary.bytes) continue;
    // The collector replaces files atomically. Hash the same bytes that gh
    // will upload even if a newer archive appears while publishing.
    const staged = join(spool, 'attachment.part');
    await copyFile(source, staged);
    const digest = await fileDigest(staged);
    const current = await stat(source);
    if (current.size !== summary.bytes || current.mtimeMs !== mtimeMs) {
      await unlink(staged);
      throw new Error('采集期间更新了归档，请重试发布。');
    }
    const { tag, name } = assetIdentity(summary, digest);
    const attachment = join(spool, name);
    await rename(staged, attachment);
    try {
      let release;
      try {
        release = JSON.parse(await gh(['release', 'view', tag, '--repo', historyRepository, '--json', 'assets,isDraft,isPrerelease']));
      } catch (error) {
        if (!/release not found|HTTP 404/i.test(error.stderr || error.message)) throw error;
      }
      if (!release) {
        await gh(['release', 'create', tag, attachment, '--repo', historyRepository, '--target', 'main',
          '--title', '传奇 I 每日样本 · ' + summary.date.slice(0, 7), '--prerelease', '--latest=false',
          '--notes', '按北京时间 13:00 划分联赛日。附件含去重玩家、采集时杯数及名次、近期攻防。每份为 gzip 压缩的 NDJSON，文件名最后一段是 SHA-256。']);
      } else {
        if (!release.isPrerelease || release.isDraft) throw new Error('同名发布不符合数据归档格式。');
        if (!release.assets.some(asset => asset.name === name && asset.size === summary.bytes)) {
          await gh(['release', 'upload', tag, attachment, '--repo', historyRepository]);
        }
      }
      await recordAsset(summary, tag, name);
      const url = 'https://github.com/' + historyRepository + '/releases/tag/' + tag;
      await writeFile(receipt, JSON.stringify({ finishedAt: summary.finishedAt, bytes: summary.bytes, mtimeMs, digest, url }));
      onPublished?.({ date: summary.date, bytes: summary.bytes, url });
    } finally {
      await unlink(attachment).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  }
}
