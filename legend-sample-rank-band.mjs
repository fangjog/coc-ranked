import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createGunzip, gunzipSync, gzipSync } from 'node:zlib';
import { classifyBattleArmy } from './analytics.mjs';
import { apiRequest, createLegendBattleLogCollector, legendOneTierId } from './collector.mjs';
import { legendDayNumber } from './insights.mjs';
import { forEachConcurrent, sampleNetwork } from './legend-sample-collector.mjs';

const minRank = 5000;
const maxRank = 5100;
const centerRank = (minRank + maxRank) / 2;
const fileSuffix = '.rank-band-5000-5100.ndjson.gz';
const filePattern = /^\d{4}-\d{2}-\d{2}\.rank-band-5000-5100\.ndjson\.gz$/;
const dayAt = time => new Date(legendDayNumber(time) * 86_400_000).toISOString().slice(0, 10);
const inBand = rank => Number.isSafeInteger(rank) && rank >= minRank && rank <= maxRank;

async function readSeedArchive(directory, fileName, onRow) {
  const input = createReadStream(join(directory, fileName));
  const gunzip = createGunzip();
  input.on('error', error => gunzip.destroy(error)).pipe(gunzip);
  const lines = createInterface({ input: gunzip, crlfDelay: Infinity });
  try {
    let header;
    for await (const line of lines) {
      const row = JSON.parse(line);
      if (header) onRow(row, header);
      else header = row;
    }
    return header;
  } finally {
    lines.close();
    input.destroy();
    gunzip.destroy();
  }
}

async function seedTags(directory, date) {
  const baseline = date + '.baseline.ndjson.gz';
  if (!(await readdir(directory)).includes(baseline)) throw new Error('尚无当日结算后的基准快照，请稍后再试。');
  const hints = new Map();
  const metadata = await readSeedArchive(directory, baseline, row => {
    if (row.status === 'ok') hints.set(row.tag, row);
  });
  if (metadata?.kind !== 'legend-baseline' || metadata.date !== date || !hints.size ||
      !/^\d{4}-\d{2}-\d{2}$/.test(metadata.sourceDate)) throw new Error('当日基准缺少有效的来源名册。');
  const known = new Map();
  const outsiders = new Map();
  await readSeedArchive(directory, metadata.sourceDate + '.ndjson.gz', (row, header) => {
    if (row[0] === 'p') {
      const player = Object.fromEntries(header.playerFields.map((key, i) => [key, row[i + 1]]));
      const recent = hints.get(player.tag);
      known.set(player.tag, recent?.observedAt > player.observedAt ? recent : player);
      return;
    }
    if (row[0] !== 'b') return;
    const [attacker, defender] = row.slice(1, 3);
    for (const [tag, opponent] of [[attacker, defender], [defender, attacker]]) {
      if (known.has(tag)) continue;
      const rank = known.get(opponent)?.globalRank;
      const score = rank ? Math.abs(rank - centerRank) : Infinity;
      if (!outsiders.has(tag) || score < outsiders.get(tag)) outsiders.set(tag, score);
    }
  });
  const candidates = [...outsiders].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
  return { known: [...known.values()], outsiders: candidates.map(([tag]) => tag) };
}

function median(numbers) {
  return numbers.length ? numbers.sort((a, b) => a - b)[Math.floor(numbers.length / 2)] : null;
}

function strategyCounts(rows) {
  const groups = new Map();
  for (const row of rows) {
    const strategy = classifyBattleArmy(row.army) || '未识别';
    const group = groups.get(strategy) ?? { strategy, count: 0, scored: 0, threeStars: 0 };
    group.count++;
    if (Number.isInteger(row.stars) && row.stars >= 0 && row.stars <= 3) {
      group.scored++;
      if (row.stars === 3) group.threeStars++;
    }
    groups.set(strategy, group);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.strategy.localeCompare(b.strategy));
}

export async function scanRankBand({ known, outsiders }, options) {
  const { lookupPlayer, lookupLog, budget = 4500, concurrency = 8, clock = Date.now, onProgress } = options;
  if (!Number.isInteger(budget) || budget < 1 || budget > 10_000) throw new Error('名次查询人数须在 1 至 10000 之间。');
  const start = clock();
  const date = dayAt(start);
  const players = [];
  const checked = new Set();
  const ranks = new Set();
  const rankDrift = [];
  const extra = new Set();
  const counts = { ranked: 0, checkedOutsiders: 0, missingSeason: 0, missingRank: 0,
    priorMissingRechecked: 0, priorMissingNowRanked: 0 };
  const rankHints = known.filter(p => Number.isSafeInteger(p.globalRank) && p.globalRank > 0);
  const observations = new Map(known.map(p => [p.tag, p]));
  let lastProgress = 0;

  function checkDate() {
    if (dayAt(clock()) !== date) throw new Error('联赛日已经切换，请重新采集名次。');
  }

  async function checkPlayer(tag) {
    if (ranks.size === maxRank - minRank + 1) return;
    checkDate();
    checked.add(tag);
    const prior = observations.get(tag);
    if (!prior) counts.checkedOutsiders++;
    let profile;
    try {
      profile = await lookupPlayer(tag);
    } catch (error) {
      if (error.status !== 404) throw error;
      return;
    }
    const observedAt = new Date(clock()).toISOString();
    checkDate();
    if (profile?.tag !== tag) throw new Error('官方返回的玩家标签与待查询标签不符。');
    if (profile.leagueTier?.id !== legendOneTierId) return;
    const season = profile.legendStatistics?.currentSeason;
    const rank = Number.isSafeInteger(season?.rank) && season.rank > 0 ? season.rank : null;
    if (!season) counts.missingSeason++;
    else if (rank == null) counts.missingRank++;
    if (prior && !prior.globalRank) {
      counts.priorMissingRechecked++;
      if (rank != null) counts.priorMissingNowRanked++;
    }
    if (rank == null) return;
    counts.ranked++;
    if (prior?.globalRank) rankDrift.push(rank - prior.globalRank);
    if (!inBand(rank)) return;

    ranks.add(rank);
    let log;
    try {
      log = await lookupLog(tag);
    } catch (error) {
      if (error.status !== 404) throw error;
    }
    const attacks = log?.attacks ?? [];
    const defenses = log?.defenses ?? [];
    for (const hit of [...attacks, ...defenses]) {
      if (hit.opponentTag) extra.add(hit.opponentTag);
    }
    players.push({ tag, name: profile.name || tag, trophies: profile.trophies ?? null, globalRank: rank, observedAt,
      source: prior ? 'sample' : 'opponent', reportOk: Boolean(log),
      attacks: strategyCounts(attacks), defenses: strategyCounts(defenses) });
  }

  async function take(tags) {
    const todo = [...new Set(tags)].filter(tag => !checked.has(tag)).slice(0, budget - checked.size);
    await forEachConcurrent(todo, concurrency, async tag => {
      await checkPlayer(tag);
      if (clock() - lastProgress >= 15_000) {
        lastProgress = clock();
        onProgress?.({ checked: checked.size, ranked: counts.ranked, matches: players.length, distinctRanks: ranks.size });
      }
    });
  }
  function nearestRank(center) {
    return [...rankHints].sort((a, b) =>
      Math.abs(a.globalRank - center) - Math.abs(b.globalRank - center) || a.tag.localeCompare(b.tag));
  }

  await take(nearestRank(centerRank).slice(0, 100).map(p => p.tag));
  // Yesterday's profile rank and today's trophies help select whom to query.
  // Only the current official profile response can put someone in the result.
  const corrected = nearestRank(centerRank - (median(rankDrift) ?? 0));
  await take(corrected.slice(0, 650).map(p => p.tag));
  const trophyHint = median(players.map(p => p.trophies).filter(Number.isFinite))
    ?? median(corrected.slice(0, 30).map(p => p.trophies).filter(Number.isFinite));
  if (trophyHint != null) {
    const unranked = known.filter(p => !p.globalRank && Number.isFinite(p.trophies));
    unranked.sort((a, b) => Math.abs(a.trophies - trophyHint) - Math.abs(b.trophies - trophyHint) || a.tag.localeCompare(b.tag));
    await take(unranked.slice(0, 160).map(p => p.tag));
  }
  await take([...extra].filter(tag => !observations.has(tag)).concat(outsiders));
  await take([...extra]);
  await take(corrected.map(p => p.tag));
  checkDate();
  players.sort((a, b) => a.globalRank - b.globalRank || a.tag.localeCompare(b.tag));
  return { kind: 'legend-rank-band', version: 1, date, minRank, maxRank, startedAt: new Date(start).toISOString(),
    finishedAt: new Date(clock()).toISOString(), checked: checked.size, ...counts, distinctRanks: ranks.size, players };
}

async function readBand(directory, fileName) {
  const data = gunzipSync(await readFile(join(directory, fileName))).toString('utf8');
  const [header, ...players] = data.trimEnd().split('\n').map(JSON.parse);
  if (header.kind !== 'legend-rank-band' || header.version !== 1 || header.date + fileSuffix !== fileName ||
      header.minRank !== minRank || header.maxRank !== maxRank || header.players !== players.length ||
      !Number.isFinite(Date.parse(header.finishedAt)) || !Number.isFinite(Date.parse(header.startedAt)) ||
      header.startedAt > header.finishedAt || dayAt(Date.parse(header.startedAt)) !== header.date ||
      new Set(players.map(p => p.tag)).size !== players.length ||
      players.some(p => !inBand(p.globalRank) || !p.tag || !p.observedAt || p.observedAt < header.startedAt ||
        p.observedAt > header.finishedAt || !Array.isArray(p.attacks) || !Array.isArray(p.defenses)) ||
      header.distinctRanks !== new Set(players.map(p => p.globalRank)).size) {
    throw new Error('全球名次观测文件不完整。');
  }
  return { ...header, players };
}

async function fileNames(directory) {
  try {
    return (await readdir(directory)).filter(name => filePattern.test(name)).sort().reverse();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

export async function listRankBands(directory) {
  const summaries = [];
  for (const fileName of await fileNames(directory)) {
    const { date, finishedAt, players, distinctRanks } = await readBand(directory, fileName);
    const { size: bytes } = await stat(join(directory, fileName));
    summaries.push({ date, minRank, maxRank, finishedAt, fileName, bytes, players: players.length, distinctRanks });
  }
  return summaries;
}

export async function readLatestRankBand(directory) {
  const [file] = await fileNames(directory);
  return file ? readBand(directory, file) : null;
}

export async function collectRankBand(options) {
  const { directory, token, onProgress, clock = Date.now } = options;
  const date = dayAt(clock());
  const fileName = date + fileSuffix;
  if ((await fileNames(directory)).includes(fileName)) return readBand(directory, fileName);
  const hints = await seedTags(directory, date);
  const network = sampleNetwork(options);
  const request = apiRequest(token, network.fetchImpl, 0);
  const logs = createLegendBattleLogCollector({ token }, { ...network, now: new Date(clock()) });
  const sample = await scanRankBand(hints, {
    lookupPlayer: tag => request('/players/' + encodeURIComponent(tag)), lookupLog: tag => logs({ playerTag: tag }),
    budget: options.budget, concurrency: options.concurrency, clock, onProgress,
  });
  if (sample.date !== date) throw new Error('采集时联赛日已经切换，请重新采集名次。');
  const { players, ...summary } = sample;
  const lines = [{ ...summary, players: players.length }, ...players].map(row => JSON.stringify(row)).join('\n') + '\n';
  const path = join(directory, fileName);
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(tmp, gzipSync(lines), { flag: 'wx' });
    await rename(tmp, path);
  } finally {
    await unlink(tmp).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
  onProgress?.({ ...summary, players: players.length });
  return sample;
}
