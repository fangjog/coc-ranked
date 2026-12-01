import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  apiRequest, createLegendBattleLogCollector, fetchLegendLeaderboard, fetchLegendLocations, legendOneTierId,
} from './collector.mjs';
import { classifyBattleArmy } from './analytics.mjs';
import { reconcileLegendObservations } from './legend-sample-battles.mjs';
import { legendDayNumber } from './insights.mjs';

function checkpointFile({ outputDir, runDate, settledBattleDate }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(runDate)) throw new Error('采集日期应为 YYYY-MM-DD。');
  if (settledBattleDate != null && settledBattleDate !== new Date(Date.parse(runDate) - 86_400_000).toISOString().slice(0, 10))
    throw new Error('结算战报仅接受采集联赛日的前一个联赛日。');
  return path.join(outputDir, '.work', runDate + (settledBattleDate ? '.settled.sqlite' : '.sqlite'));
}

function checkDay(options) {
  const epoch = (options.clock ?? Date.now)();
  if (new Date(legendDayNumber(epoch) * 86_400_000).toISOString().slice(0, 10) !== options.runDate) {
    throw Object.assign(new Error('该联赛日的实时采集窗口已关闭，旧日只能读取已保存的断点。'), {code:'SAMPLE_WINDOW_CLOSED'});
  }
  return epoch;
}

function openCheckpoint(options) {
  const epoch = checkDay(options);
  const file = checkpointFile(options);
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout=10000;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS boards (location TEXT PRIMARY KEY, board TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reports (tag TEXT PRIMARY KEY, player TEXT, hits TEXT);
  `);
  db.prepare("INSERT OR IGNORE INTO meta VALUES ('startedAt', ?)").run(new Date(epoch).toISOString());
  return db;
}

// Share one clock across board, profile and log readers, including their internal retries.
function pacedFetch(fetchImpl, intervalMs) {
  let next = 0, blockedUntil = 0;
  let permit = Promise.resolve();
  return async (url, init) => {
    // After a global cooldown only one waiting caller gets the first slot.
    const start = permit.then(async () => {
      while (Date.now() < Math.max(next, blockedUntil)) await sleep(Math.max(next, blockedUntil) - Date.now());
      next = Date.now() + intervalMs;
    });
    permit = start.catch(() => {});
    await start;
    const response = await fetchImpl(url, init);
    if (response.status === 429) {
      const value = response.headers?.get('retry-after');
      const retry = value && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
      blockedUntil = Math.max(blockedUntil, Date.now() + (Number.isFinite(retry) ? Math.max(200, retry) : 1000));
    }
    return response;
  };
}

export function sampleNetwork(options) {
  if (!Number.isInteger(options.concurrency ?? 8) || (options.concurrency ?? 8) < 1) throw new Error('并发数应为正整数。');
  const interval = options.requestIntervalMs ?? 55;
  if (!Number.isFinite(interval) || interval < 0) throw new Error('请求间隔无效。');
  return { fetchImpl: pacedFetch(options.fetchImpl ?? globalThis.fetch, interval), requestIntervalMs: 0 };
}

export async function forEachConcurrent(values, concurrency, callback) {
  let i = 0, failure;
  async function worker() {
    while (i < values.length && !failure) {
      const value = values[i++];
      try { await callback(value); } catch (error) { failure ??= error; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(values.length, concurrency) }, worker));
  if (failure) throw failure;
}

async function readBoards(db, options, network) {
  const { token, concurrency = 8, onProgress } = options;
  const cached = db.prepare("SELECT value FROM meta WHERE key='locations'").get();
  let locations = cached ? JSON.parse(cached.value) : null;
  const catalog = db.prepare("SELECT value FROM meta WHERE key='locationNames'").get();
  if (!locations || !catalog) {
    const names = await fetchLegendLocations({ token }, network);
    db.prepare("INSERT OR REPLACE INTO meta VALUES ('locationNames', ?)").run(JSON.stringify(names));
    locations ??= names.map(x => x.id);
    db.prepare("INSERT OR REPLACE INTO meta VALUES ('locations', ?)").run(JSON.stringify(locations));
  }
  const existing = new Set(db.prepare('SELECT location FROM boards').all().map(row => row.location));
  const all = ['global', ...locations];
  const pending = all.filter(location => !existing.has(String(location)));
  let done = all.length - pending.length;
  const save = db.prepare('INSERT OR REPLACE INTO boards VALUES (?, ?)');
  await forEachConcurrent(pending, concurrency, async location => {
    checkDay(options);
    let board;
    try {
      board = await fetchLegendLeaderboard({ token, location }, network);
      if (board.paginationInterrupted) throw new Error('官方榜单分页中断，请续采。');
    } catch (error) {
      if (error.status !== 404 || location === 'global') throw error;
      board = { rows: [], unavailable: true };
    }
    checkDay(options);
    save.run(String(location), JSON.stringify(board));
    onProgress?.({ phase: 'boards', boards: ++done, totalBoards: all.length });
  });
  return { boards: done, totalBoards: all.length };
}

export async function seedLegendSample(options) {
  const db = openCheckpoint(options);
  try { return await readBoards(db, options, sampleNetwork(options)); }
  finally { db.close(); }
}

function boardCandidates(db) {
  const seeds = new Map();
  const boards = db.prepare("SELECT location,board FROM boards ORDER BY (location = 'global') DESC, location");
  for (const record of boards.iterate()) {
    const board = JSON.parse(record.board);
    const global = record.location === 'global';
    for (const row of board.rows) {
      const regionRank = global ? null : { locationId: Number(record.location), rank: row.rank };
      const candidate = seeds.get(row.playerTag);
      if (candidate) {
        candidate.confirmed ||= board.hasTierData === true;
        if (regionRank) candidate.regionRanks.push(regionRank);
        continue;
      }
      seeds.set(row.playerTag, {
        tag: row.playerTag, name: row.playerName, trophies: row.trophies,
        globalRank: global ? row.rank : null, source: global ? 'global' : 'region',
        confirmed: board.hasTierData === true, observedAt: board.fetchedAt,
        regionRanks: regionRank ? [regionRank] : [],
      });
    }
  }
  return seeds;
}

function packHit(row, owner, attack) {
  const trophies = Number.isFinite(row.trophyDelta) ? row.trophyDelta : null;
  return {
    attackerTag: attack ? owner : row.opponentTag, defenderTag: attack ? row.opponentTag : owner,
    timestamp: row.battleTimestamp || row.timestamp, stars: row.stars, destruction: row.destruction,
    attackObserved: attack, defenseObserved: !attack,
    attackTrophies: attack ? trophies : null, defenseTrophies: attack ? null : trophies,
    ...(row.armyShareCode && { armyShareCode: row.armyShareCode }),
    strategy: classifyBattleArmy(row.army) ?? null,
  };
}

// Sample the discovered opponents independently of the order in which countries and logs arrived.
function tagOrder(tag, date) {
  let hash = 2166136261;
  for (const c of date + tag) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return hash >>> 0;
}

function count(value, min = 0) {
  return Number.isSafeInteger(value) && value >= min ? value : null;
}

function playerReader(token, network, startedAt, settledDayOnly) {
  const request = apiRequest(token, network.fetchImpl, 0);
  const getLog = createLegendBattleLogCollector({ token }, { ...network, now: new Date(startedAt), settledDayOnly });
  return async seed => {
    const { tag } = seed;
    let profile;
    if (seed.source !== 'global' || !seed.confirmed) {
      try { profile = await request('/players/' + encodeURIComponent(tag)); }
      catch (error) {
        if (error.status === 404) return { player: null, hits: [] };
        throw error;
      }
      if (typeof profile.tag === 'string' && profile.tag !== tag) throw new Error('官方 API 返回的玩家标签不匹配。');
      const tier = profile.leagueTier?.id;
      if (tier !== legendOneTierId && !(tier == null && seed.confirmed)) return { player: null, hits: [] };
    }
    const current = profile?.legendStatistics?.currentSeason;
    const capturedAt = profile ? new Date().toISOString() : seed.observedAt;
    const player = {
      tag, name: profile?.name || seed.name || tag,
      trophies: count(current?.trophies) ?? count(profile?.trophies) ?? seed.trophies ?? null,
      globalRank: count(current?.rank, 1) ?? seed.globalRank ?? null,
      source: seed.source, regionRanks: seed.regionRanks ?? [],
      capturedAt, observedAt: capturedAt, reportOk: true, logStatus: 'ok',
    };
    let log;
    try { log = await getLog({ playerTag: tag }); }
    catch (error) {
      if (error.status !== 404) throw error;
      return { player: { ...player, logStatus: 'unavailable', reportOk: false }, hits: [] };
    }
    return { player, hits: [
      ...log.attacks.map(row => packHit(row, tag, true)),
      ...log.defenses.map(row => packHit(row, tag, false)),
    ] };
  };
}

function mergeHits(battles, row) {
  const id = [row.attackerTag, row.defenderTag, row.timestamp].join('|');
  const hit = battles.get(id);
  if (!hit) {
    battles.set(id, row);
    return;
  }
  hit.attackTrophies ??= row.attackTrophies;
  hit.defenseTrophies ??= row.defenseTrophies;
  if (row.strategy && (!hit.strategy || row.attackObserved)) {
    hit.strategy = row.strategy;
    hit.armyShareCode = row.armyShareCode;
  }
  hit.armyShareCode ||= row.armyShareCode;
  hit.attackObserved ||= row.attackObserved;
  hit.defenseObserved ||= row.defenseObserved;
}

function checkpointState(db, runDate, target, settledBattleDate) {
  const meta = key => db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value;
  const startedAt = meta('startedAt');
  if (new Date(legendDayNumber(Date.parse(startedAt)) * 86_400_000).toISOString().slice(0, 10) !== runDate) {
    throw new Error('断点内记录的实际开始时间与联赛日不符。');
  }
  const locations = JSON.parse(meta('locationNames') ?? '[]');
  const boards = db.prepare('SELECT count(*) AS n FROM boards').get().n;
  const totalBoards = JSON.parse(meta('locations') ?? '[]').length + 1;
  const seeds = boardCandidates(db);
  const checked = new Set(), players = [], battles = new Map(), opponents = new Set();
  function useResult(tag, player, hits) {
    checked.add(tag);
    if (!player) return;
    player.regionRanks = seeds.get(tag)?.regionRanks ?? [];
    players.push(player);
    for (const hit of hits) {
      opponents.add(hit.attackerTag === tag ? hit.defenderTag : hit.attackerTag);
      mergeHits(battles, hit);
    }
  }
  for (const { tag, player, hits } of db.prepare('SELECT tag,player,hits FROM reports ORDER BY rowid').iterate()) {
    if (players.length >= target) break;
    useResult(tag, JSON.parse(player), JSON.parse(hits));
  }
  const stats = () => ({
    target, boards, totalBoards, regionBoards: Math.max(0, boards - 1), seedPlayers: seeds.size,
    players: players.length, checked: checked.size, battles: battles.size, discoveredOpponents: opponents.size,
  });
  function result(finishedAt) {
    const rows = reconcileLegendObservations(battles.values()).map(hit => ({
      ...hit, trophies: hit.attackTrophies ?? (hit.defenseTrophies == null ? null : -hit.defenseTrophies),
    }));
    if (!finishedAt) {
      finishedAt = players.reduce((latest, p) => p.observedAt > latest ? p.observedAt : latest, meta('lastReportAt') ?? startedAt);
    }
    return { runDate, startedAt, finishedAt, locations, players, battles: rows,
      ...(settledBattleDate && { settledBattleDate, settledComplete: Number(meta('settledCollected')) >= target && players.length >= target }),
      stats: { ...stats(), battles: rows.length, reportsOk: players.filter(x => x.reportOk).length, reachedTarget: players.length >= target } };
  }
  return { seeds, startedAt, checked, players, opponents, useResult, stats, result };
}

export function readPartialLegendSample(options) {
  const { runDate, target = 10_000, settledBattleDate } = options;
  if (!count(target, 1)) throw new Error('采集目标人数应为正整数。');
  const file = checkpointFile(options);
  if (!existsSync(file)) return null;
  const db = new DatabaseSync(file, {readOnly:true});
  try {
    db.exec('BEGIN');
    const state = checkpointState(db, runDate, target, settledBattleDate);
    return state.players.length ? state.result() : null;
  } finally { db.close(); }
}

export async function collectLegendSample(options) {
  const { token, runDate, settledBattleDate, target = 10_000, concurrency = 8, onProgress } = options;
  if (!count(target, 1)) throw new Error('采集目标人数应为正整数。');
  let db, state;
  try {
    const network = sampleNetwork(options);
    db = openCheckpoint(options);
    await readBoards(db, options, network);
    state = checkpointState(db, runDate, target, settledBattleDate);
    const { seeds, startedAt, checked, players, opponents, useResult, stats } = state;
    const getPlayer = playerReader(token, network, startedAt, Boolean(settledBattleDate));
    const save = db.prepare('INSERT OR REPLACE INTO reports VALUES (?, ?, ?)');
    const noteLast = db.prepare("INSERT OR REPLACE INTO meta VALUES ('lastReportAt', ?)");
    const collect = async (phase, candidates) => {
      let i = 0;
      while (i < candidates.length && players.length < target) {
        // Reserve at most the unfilled places, even when multiple workers complete together.
        const end = i + Math.min(candidates.length - i, target - players.length);
        await forEachConcurrent(candidates.slice(i, end), concurrency, async seed => {
          checkDay(options);
          const { player, hits } = await getPlayer(seed);
          const epoch = checkDay(options);
          save.run(seed.tag, player ? JSON.stringify(player) : null, JSON.stringify(hits));
          useResult(seed.tag, player, hits);
          if (checked.size % 50 === 0 || players.length === target) noteLast.run(new Date(epoch).toISOString());
          onProgress?.({ phase, ...stats() });
        });
        i = end;
      }
    };
    onProgress?.({ phase: 'seeds', ...stats() });
    await collect('seeds', [...seeds.values()].filter(seed => !checked.has(seed.tag)));
    while (players.length < target) {
      const candidates = [...opponents].filter(tag => !checked.has(tag)).map(tag => ({
        tag, source: 'opponent', order: tagOrder(tag, runDate),
      })).sort((a, b) => a.order - b.order || a.tag.localeCompare(b.tag));
      if (!candidates.length) break;
      await collect('opponents', candidates);
    }
    const finishedAt = new Date(checkDay(options)).toISOString();
    if (settledBattleDate && players.length >= target)
      db.prepare("INSERT INTO meta VALUES ('settledCollected', ?) ON CONFLICT(key) DO UPDATE SET value=max(CAST(value AS INTEGER),excluded.value+0)").run(players.length);
    return state.result(finishedAt);
  } catch (error) {
    // An upstream failure can be reported and the current dated sample published in the same run.
    try {
      const partial = state?.players.length ? state.result() : readPartialLegendSample(options);
      if (partial) error.partialSample = partial;
    } catch { /* Preserve the original error if storage itself is unavailable. */ }
    throw error;
  } finally { db?.close(); }
}
