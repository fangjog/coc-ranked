import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { listLegendSamples } from './legend-sample-archive.mjs';
import { listRankBands } from './legend-sample-rank-band.mjs';

export const historyRepository = 'fangjog/coc-ranked';
export const historyBranch = 'legend-history-data';
const dataAsset = /^(\d{4}-\d{2}-\d{2})_(\d{8}T\d{9}Z)_([0-9a-f]{64})(\.baseline|\.rank-band-5000-5100)?\.ndjson\.gz$/;
const rankSuffix = '.rank-band-5000-5100.ndjson.gz';
export const manifestFor = fileName => fileName.endsWith(rankSuffix) ? 'rank-index.json' : 'index.json';
const maxAssetSize = 100 * 1024 * 1024;

export async function fileDigest(path) {
  const hash = createHash('sha256');
  for await (const data of createReadStream(path)) hash.update(data);
  return hash.digest('hex');
}

export function assetIdentity(summary, digest) {
  const stamp = new Date(summary.finishedAt).toISOString().replace(/[-:.]/g, '');
  return { tag: 'legend-data-' + summary.date.slice(0, 7),
    name: summary.date + '_' + stamp + '_' + digest + summary.fileName.slice(summary.date.length) };
}

export async function localPackages(directory) {
  const result = [];
  for (const sample of await listLegendSamples(directory)) {
    if (sample.fileName) result.push(sample);
    if (sample.hasBaseline) result.push({ date: sample.date, fileName: sample.baselineFileName,
      bytes: sample.baselineBytes, finishedAt: sample.baselineFinishedAt, players: sample.baselinePlayers, reports: sample.baselineReports });
  }
  return result.concat(await listRankBands(directory)).sort((a, b) => a.fileName.localeCompare(b.fileName));
}

async function remoteAssets(manifest) {
  // The public index works without a GitHub account or shared REST API quota.
  const url = 'https://raw.githubusercontent.com/' + historyRepository + '/' + historyBranch + '/' + manifest;
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (response.status === 404) return new Map();
  if (!response.ok) throw new Error('读取 GitHub 归档索引失败（HTTP ' + response.status + '）。');
  const index = await response.json();
  if (index.version !== 1 || !Array.isArray(index.files)) throw new Error('无法识别 GitHub 归档索引。');
  const newest = new Map();
  for (const item of index.files) {
    const match = dataAsset.exec(item.name);
    if (!match || item.tag !== 'legend-data-' + match[1].slice(0, 7) ||
        !Number.isSafeInteger(item.size) || item.size <= 0 || item.size > maxAssetSize)
      throw new Error('GitHub 文件索引有无效的归档记录。');
    const [, date, stamp, digest, suffix] = match;
    const fileName = date + (suffix || '') + '.ndjson.gz';
    if (manifestFor(fileName) !== manifest) throw new Error('归档类型与 GitHub 索引不匹配。');
    if ((newest.get(fileName)?.stamp ?? '') > stamp) continue;
    newest.set(fileName, { date, fileName, stamp, digest, size: item.size,
      url: 'https://github.com/' + historyRepository + '/releases/download/' + item.tag + '/' + item.name });
  }
  return newest;
}

async function download(directory, asset) {
  const path = join(directory, asset.fileName);
  const temp = path + '.' + randomUUID() + '.part';
  const response = await fetch(asset.url, { signal: AbortSignal.timeout(180000) });
  if (!response.ok || !response.body) throw new Error('下载 ' + asset.date + ' 失败（HTTP ' + response.status + '）。');
  let bytes = 0;
  const hash = createHash('sha256');
  const verify = new Transform({
    transform(chunk, encoding, done) {
      bytes += chunk.length;
      if (bytes > asset.size) return done(new Error('下载大小超过归档记录。'));
      hash.update(chunk);
      done(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(response.body), verify, createWriteStream(temp, { flags: 'wx' }));
    if (bytes !== asset.size || hash.digest('hex') !== asset.digest) throw new Error('历史快照校验失败。');
    await rename(temp, path);
  } finally {
    await unlink(temp).catch(err => { if (err.code !== 'ENOENT') throw err; });
  }
}

const syncing = new Map();
export function downloadLegendHistory(directory, { latestOnly = false } = {}) {
  const pending = syncing.get(directory);
  if (pending) {
    if (!latestOnly && pending.latestOnly) return pending.task.then(() => downloadLegendHistory(directory));
    return pending.task;
  }
  const task = sync(directory, latestOnly).finally(() => syncing.delete(directory));
  syncing.set(directory, { task, latestOnly });
  return task;
}

async function sync(directory, latestOnly) {
  const [mainIndex, rankIndex, local] = await Promise.all([
    remoteAssets('index.json'), remoteAssets('rank-index.json'), localPackages(directory),
  ]);
  const work = join(directory, '.work');
  await mkdir(work, { recursive: true });
  const cachePath = join(work, 'verified-downloads.json');
  let known = {};
  try { known = JSON.parse(await readFile(cachePath, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
  const existing = new Map(local.map(row => [row.fileName, row]));
  let downloaded = 0, skipped = 0;
  const assets = [...mainIndex.values(), ...rankIndex.values()].sort((a, b) => b.date.localeCompare(a.date));
  const latestDate = assets.find(row => row.fileName === row.date + '.ndjson.gz')?.date || assets[0]?.date;
  for (const asset of assets) {
    if (latestOnly && asset.date < latestDate) continue;
    const row = existing.get(asset.fileName);
    if (row) {
      const { name } = assetIdentity(row, asset.digest);
      const localStamp = dataAsset.exec(name)[2];
      if (localStamp > asset.stamp) { skipped++; continue; }
      if (localStamp === asset.stamp && row.bytes === asset.size) {
        const path = join(directory, row.fileName);
        const { mtimeMs } = await stat(path);
        const saved = known[row.fileName];
        if ((saved?.mtimeMs === mtimeMs && saved.digest === asset.digest) || await fileDigest(path) === asset.digest) {
          known[row.fileName] = { mtimeMs, digest: asset.digest };
          skipped++;
          continue;
        }
      }
    }
    await download(directory, asset);
    known[asset.fileName] = { mtimeMs: (await stat(join(directory, asset.fileName))).mtimeMs, digest: asset.digest };
    downloaded++;
  }
  await writeFile(cachePath, JSON.stringify(known));
  return { downloaded, skipped };
}
