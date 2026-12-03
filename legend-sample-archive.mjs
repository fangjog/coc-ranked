import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { createGzip, createGunzip } from 'node:zlib';
import { legendDayNumber } from './insights.mjs';
import { legendMirrorWindowMs, reconcileLegendObservations } from './legend-sample-battles.mjs';
import { bandResult } from './legend-sample-band.mjs';

const playerFields = ['tag', 'observedAt', 'name', 'trophies', 'globalRank', 'source', 'reportOk', 'regionRanks'];
const battleFields = ['attackerTag', 'defenderTag', 'timestamp', 'strategy', 'stars', 'destruction',
  'attackTrophies', 'defenseTrophies', 'attackObserved', 'defenseObserved', 'armyShareCode', 'attackTimestamp','defenseTimestamp'];
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const dayMs = 86_400_000;
const firstRow = 'legend-sample';
const headerCache = new Map();
const rosterCache = new Map();
const baselineCache = new Map();
let nameIndex;
let rangeCache;
let rangeQueue = Promise.resolve();

function utcInstant(input) {
  const epoch = typeof input === 'number' ? input : Date.parse(input);
  if (!Number.isFinite(epoch)) throw new Error('快照或战斗缺少有效时间。');
  return new Date(epoch).toISOString();
}

function leagueDate(instant) {
  return new Date(legendDayNumber(Date.parse(instant)) * dayMs).toISOString().slice(0, 10);
}

function validateDate(date) {
  if (!datePattern.test(date) || !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date) throw new Error('日期必须是有效的 YYYY-MM-DD。');
  return date;
}

function playerTag(value) {
  const tag = String(value ?? '').trim().toUpperCase().replace(/^#/, '');
  if (!/^[A-Z0-9]{2,20}$/.test(tag)) throw new Error('采样记录缺少有效玩家标签。');
  return '#' + tag;
}

function numberInRange(value, min, max, integer = false) {
  return Number.isFinite(value) && value >= min && value <= max && (!integer || Number.isInteger(value)) ? value : null;
}

function playerRecord(player, fallbackTime) {
  return [playerTag(player.tag), utcInstant(player.observedAt ?? player.capturedAt ?? fallbackTime),
    typeof player.name === 'string' ? player.name : '', numberInRange(player.trophies, 0, Infinity, true),
    numberInRange(player.globalRank, 1, Infinity, true), player.source ?? null,
    Number(player.reportOk === true || player.logStatus === 'ok'), compactRegionRanks(player.regionRanks)];
}

function compactRegionRanks(rows = []) {
  const ranks = new Map();
  for (const row of rows) {
    const id = numberInRange(row.locationId ?? row[0], 1, Infinity, true);
    const rank = numberInRange(row.rank ?? row[1], 1, Infinity, true);
    if (id && rank) ranks.set(id, rank);
  }
  return [...ranks].sort((a, b) => a[0] - b[0]);
}

function battleRecord(hit) {
  const label = typeof hit.strategy === 'string' ? hit.strategy.trim() : '';
  const strategy = !label || /^(其他|未识别(?:流派)?|未分类|未知|unknown|unclassified)$/i.test(label) ? null : label;
  const attack = numberInRange(hit.attackTrophies, 0, 40, true);
  const defense = numberInRange(hit.defenseTrophies, -40, 0, true);
  const attackObserved = Number(hit.attackObserved ?? (attack !== null));
  const defenseObserved = Number(hit.defenseObserved ?? (defense !== null));
  const timestamp=utcInstant(hit.timestamp);
  return [playerTag(hit.attackerTag), playerTag(hit.defenderTag), timestamp, strategy,
    numberInRange(hit.stars, 0, 3, true), numberInRange(hit.destruction, 0, 100), attack, defense,
    attackObserved, defenseObserved, typeof hit.armyShareCode === 'string' && hit.armyShareCode ? hit.armyShareCode : null,
    hit.attackTimestamp ? utcInstant(hit.attackTimestamp) : attackObserved ? timestamp : null,
    hit.defenseTimestamp ? utcInstant(hit.defenseTimestamp) : defenseObserved ? timestamp : null];
}

// A private temporary SQLite database keeps memory bounded when reading multiple league days.
function tempStore() {
  const db = new DatabaseSync('');
  db.exec(`
    PRAGMA auto_vacuum=FULL;
    PRAGMA journal_mode=OFF;
    PRAGMA synchronous=OFF;
    CREATE TABLE players(tag TEXT, observedAt TEXT, name TEXT, trophies INTEGER, globalRank INTEGER,
      source TEXT, reportOk INTEGER, regionRanks TEXT, day TEXT, PRIMARY KEY(tag,observedAt)) WITHOUT ROWID;
    CREATE TABLE battles(attackerTag TEXT, defenderTag TEXT, timestamp TEXT, strategy TEXT,
      stars INTEGER, destruction REAL, attackTrophies INTEGER, defenseTrophies INTEGER,
      attackObserved INTEGER, defenseObserved INTEGER, armyShareCode TEXT, attackTimestamp TEXT, defenseTimestamp TEXT, day TEXT,
      PRIMARY KEY(attackerTag,defenderTag,timestamp)) WITHOUT ROWID;
    BEGIN;
  `);
  const insertPlayer = db.prepare(`INSERT INTO players VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(tag,observedAt) DO UPDATE SET
      name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE players.name END,
      trophies=coalesce(excluded.trophies,players.trophies), globalRank=coalesce(excluded.globalRank,players.globalRank),
      source=coalesce(excluded.source,players.source), reportOk=max(excluded.reportOk,players.reportOk),
      regionRanks=CASE WHEN excluded.regionRanks='[]' THEN players.regionRanks
        WHEN players.regionRanks='[]' OR players.regionRanks=excluded.regionRanks THEN excluded.regionRanks
        ELSE (SELECT json_group_array(json(value)) FROM (
          SELECT value FROM json_each(players.regionRanks) old WHERE NOT EXISTS (
            SELECT 1 FROM json_each(excluded.regionRanks) new WHERE old.value->>0=new.value->>0)
          UNION ALL SELECT value FROM json_each(excluded.regionRanks))) END`);
  const insertBattle = db.prepare(`INSERT INTO battles VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(attackerTag,defenderTag,timestamp) DO UPDATE SET
      strategy=coalesce(excluded.strategy,battles.strategy), stars=coalesce(excluded.stars,battles.stars),
      destruction=coalesce(excluded.destruction,battles.destruction),
      attackTrophies=coalesce(excluded.attackTrophies,battles.attackTrophies),
      defenseTrophies=coalesce(excluded.defenseTrophies,battles.defenseTrophies),
      attackObserved=max(excluded.attackObserved,battles.attackObserved),
      defenseObserved=max(excluded.defenseObserved,battles.defenseObserved),
      armyShareCode=coalesce(excluded.armyShareCode,battles.armyShareCode),
      attackTimestamp=coalesce(excluded.attackTimestamp,battles.attackTimestamp),
      defenseTimestamp=coalesce(excluded.defenseTimestamp,battles.defenseTimestamp)`);
  function add(type, row, from = '', to = '9999-12-31') {
    if (type === 'p' && Array.isArray(row) && row.length === 7) row = [...row, []];
    if (type === 'b' && Array.isArray(row) && row.length === 11) row = [...row, row[8]?row[2]:null,row[9]?row[2]:null];
    if (!Array.isArray(row) || row.length !== (type === 'p' ? playerFields.length : battleFields.length))
      throw new Error('快照记录字段不完整。');
    const instant = type === 'p' ? row[1] : row[2];
    const day = leagueDate(instant);
    if (day < from || day > to) return;
    if (type === 'p') insertPlayer.run(...row.slice(0, 7), JSON.stringify(row[7]), day);
    else insertBattle.run(...row, day);
  }
  function reconcile() {
    // Most pairs met only once. Reconcile just pairs with multiple timestamps, keeping large queries on disk.
    db.exec(`CREATE TEMP TABLE pairs AS SELECT attackerTag,defenderTag FROM battles
      GROUP BY attackerTag,defenderTag HAVING COUNT(*)>1 AND MAX(attackObserved) AND MAX(defenseObserved)`);
    const select = db.prepare('SELECT * FROM battles WHERE attackerTag=? AND defenderTag=? ORDER BY timestamp');
    const remove = db.prepare('DELETE FROM battles WHERE attackerTag=? AND defenderTag=?');
    for (const pair of db.prepare('SELECT * FROM pairs').iterate()) {
      const rows = select.all(pair.attackerTag,pair.defenderTag);
      const merged = reconcileLegendObservations(rows);
      if (merged.length >= rows.length) continue;
      remove.run(pair.attackerTag,pair.defenderTag);
      for (const hit of merged) add('b',battleRecord(hit));
    }
    db.exec('DROP TABLE pairs');
  }
  return { db, add, reconcile };
}

async function readPackage(path, onRow, kind = firstRow) {
  const input = createReadStream(path);
  const gzip = createGunzip();
  const reader = createInterface({ input: gzip, crlfDelay: Infinity });
  // Pipe errors from the file as well as from gzip to the line reader.
  input.on('error', error => gzip.destroy(error)).pipe(gzip);
  let header;
  try {
    for await (const line of reader) {
      if (!header) {
        header = JSON.parse(line);
        if (header.kind !== kind || ![1,2,3].includes(header.version)) throw new Error('不支持的传奇历史快照格式。');
        if (!onRow) break;
      } else if (kind === 'legend-baseline') {
        if (onRow(JSON.parse(line)) === false) break;
      } else {
        const [type, ...values] = JSON.parse(line);
        if (type !== 'p' && type !== 'b') throw new Error('无法读取快照记录类型。');
        if (onRow(type, values) === false) break;
      }
    }
    if (!header) throw new Error('快照缺少文件头。');
    return header;
  } finally {
    reader.close();
    input.destroy();
    gzip.destroy();
  }
}

async function metadata(directory, name, needBattleDates = true) {
  const path = join(directory, name);
  const file = await stat(path);
  const fingerprint = [file.size, file.mtimeMs, file.ino].join('/');
  const cached = headerCache.get(path);
  const baseline = name.endsWith('.baseline.ndjson.gz');
  if (cached?.fingerprint === fingerprint && (baseline || !needBattleDates || cached.summary.battleDates)) return cached.summary;
  const header = await readPackage(path, null, baseline ? 'legend-baseline' : firstRow);
  const { kind, version, locations, playerFields: ignoredPlayers, battleFields: ignoredBattles, ...summary } = header;
  if (name !== summary.date + (baseline ? '.baseline.ndjson.gz' : '.ndjson.gz')) throw new Error('快照文件名与文件日期不一致。');
  if (!baseline && needBattleDates && !Array.isArray(summary.battleDates)) {
    const first = summary.earliestBattleDate, last = summary.latestBattleDate;
    if (summary.battles === 0) summary.battleDates = [];
    else if (first && first === last) summary.battleDates = [first];
    else if (first && last && Date.parse(last) - Date.parse(first) === dayMs) summary.battleDates = [first, last];
  }
  Object.assign(summary, { fileName: name, bytes: file.size, schemaVersion: version });
  headerCache.set(path, { summary, locations: locations ?? [], fingerprint });
  return summary;
}

export async function readLegendDailySummary(directory, day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('快照日期无效。');
  try { return await metadata(directory, day + '.ndjson.gz', false); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

export async function listLegendSamples(directory, { includeBattleDates = false } = {}) {
  let names;
  try { names = await readdir(directory); } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  names = names.filter(name => /^\d{4}-\d{2}-\d{2}(\.baseline)?\.ndjson\.gz$/.test(name)).sort().reverse();
  const summaries = [];
  // Bound the number of simultaneously open gzip streams for multi-year archives.
  for (let start = 0; start < names.length; start += 12)
    summaries.push(...await Promise.all(names.slice(start, start + 12).map(name => metadata(directory, name))));
  const dates = new Map();
  for (const entry of summaries.filter(it => !it.fileName.endsWith('.baseline.ndjson.gz'))) {
    if (includeBattleDates && !Array.isArray(entry.battleDates)) {
      // Only the history calendar needs detail from legacy packages spanning nonadjacent days.
      const days = new Set();
      const path = join(directory, entry.fileName);
      await readPackage(path, (type, row) => { if (type === 'b') days.add(leagueDate(row[2])); });
      entry.battleDates = [...days].sort();
    }
    dates.set(entry.date, { ...entry, hasBaseline: false, baselineOnly: false });
  }
  for (const baseline of summaries.filter(it => it.fileName.endsWith('.baseline.ndjson.gz'))) {
    const entry = dates.get(baseline.date) ?? {date:baseline.date, fileName:null, bytes:0,
      startedAt:baseline.startedAt, finishedAt:baseline.finishedAt, target:baseline.players, players:0,
      reports:0, battles:0, battleDates:[], earliestBattleDate:null, latestBattleDate:null,
      earliestObservationDate:null, latestObservationDate:null, baselineOnly:true};
    Object.assign(entry, {hasBaseline:true, baselineFileName:baseline.fileName, baselineBytes:baseline.bytes,
      baselinePlayers:baseline.players, baselineReports:baseline.reports, baselineStartedAt:baseline.startedAt,
      baselineFinishedAt:baseline.finishedAt, baselineSourceDate:baseline.sourceDate ?? null});
    dates.set(entry.date,entry);
  }
  return [...dates.values()].sort((a,b)=>b.date.localeCompare(a.date));
}

async function baselineRows(directory, entry) {
  if (!entry?.hasBaseline) return new Map();
  const path = join(directory, entry.baselineFileName);
  const {fingerprint} = headerCache.get(path);
  const cached = baselineCache.get(path);
  if (cached?.fingerprint === fingerprint) return cached.rows;
  const rows = new Map();
  const tags = [];
  await readPackage(path, raw => {
    const tag = playerTag(raw.tag);
    tags.push(tag);
    if (raw.status !== 'ok' || !Number.isFinite(raw.trophies) || !raw.observedAt) return;
    const observedAt = utcInstant(raw.observedAt);
    if (leagueDate(observedAt) !== entry.date) return;
    rows.set(tag, { tag, name: raw.name ?? '', observedAt, trophies: raw.trophies, status: raw.status,
      leagueTierId: numberInRange(raw.leagueTierId, 1, Infinity, true),
      globalRank: numberInRange(raw.globalRank, 1, Infinity, true) });
  }, 'legend-baseline');
  if (baselineCache.size >= 4 && !cached) baselineCache.delete(baselineCache.keys().next().value);
  baselineCache.set(path, {fingerprint, rows, tags});
  return rows;
}

function* packageLines(header, db) {
  yield JSON.stringify(header) + '\n';
  let block = '';
  for (const [type, fields, table] of [['p', playerFields, 'players'], ['b', battleFields, 'battles']]) {
    const statement = db.prepare('SELECT ' + fields.join(',') + ' FROM ' + table);
    statement.setReturnArrays(true);
    for (const tuple of statement.iterate()) {
      if (type === 'p') tuple[7] = JSON.parse(tuple[7]);
      block += JSON.stringify([type, ...tuple]) + '\n';
      if (block.length >= 64 * 1024) { yield block; block = ''; }
    }
  }
  if (block) yield block;
}

export async function saveLegendSample(directory, sample) {
  const startedAt = utcInstant(sample.startedAt);
  const finishedAt = utcInstant(sample.finishedAt ?? startedAt);
  const date = leagueDate(startedAt);
  if (sample.settledBattleDate != null && sample.settledBattleDate !== leagueDate(new Date(Date.parse(startedAt) - dayMs).toISOString()))
    throw new Error('结算战报日期与实际采集时间不符。');
  const fileName = date + '.ndjson.gz';
  await mkdir(directory, { recursive: true });
  const path = join(directory, fileName);
  const tempPath = path + '.' + randomUUID() + '.tmp';
  // SQLite's OS lock is released on process exit, including crashes during a retry.
  const guard = new DatabaseSync(join(directory, '.archive-write.sqlite'));
  const { db, add, reconcile } = tempStore();
  try {
    guard.exec('PRAGMA busy_timeout=15000; BEGIN IMMEDIATE');
    let previous;
    try { previous = await readPackage(path, add); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    for (const player of sample.players) add('p', playerRecord(player, finishedAt));
    for (const hit of sample.battles) {
      const row = battleRecord(hit);
      if (sample.settledBattleDate && leagueDate(row[2]) !== sample.settledBattleDate)
        throw new Error('结算战报包含目标联赛日以外的对战。');
      add('b', row);
    }
    reconcile();
    const coverage = db.prepare(`SELECT count(DISTINCT tag) players,
      count(DISTINCT CASE WHEN reportOk THEN tag END) reports,
      count(DISTINCT CASE WHEN globalRank IS NOT NULL THEN tag END) officiallyRanked,
      min(day) earliestObservationDate,max(day) latestObservationDate FROM players`).get();
    const events = db.prepare(`SELECT count(*) battles,min(day) earliestBattleDate,max(day) latestBattleDate,
      coalesce(sum(attackObserved),0) attackObservations,coalesce(sum(defenseObserved),0) defenseObservations,
      coalesce(sum(attackObserved AND defenseObserved),0) mirroredBattles FROM battles`).get();
    events.battleDates = db.prepare('SELECT DISTINCT day FROM battles ORDER BY day').all().map(row => row.day);
    const target = Math.max(previous?.target ?? 0, sample.stats?.target ?? sample.target ?? 0) || null;
    const collection = {...previous?.collection};
    for (const key of ['boards','totalBoards','regionBoards','seedPlayers','checked','discoveredOpponents']) {
      const n = numberInRange(sample.stats?.[key],0,Infinity,true);
      if (n !== null) collection[key] = Math.max(collection[key] ?? 0,n);
    }
    const sources = Object.fromEntries(db.prepare(`SELECT source,count(*) n FROM (
      SELECT tag,source,row_number() OVER(PARTITION BY tag ORDER BY observedAt) pos FROM players
    ) WHERE pos=1 AND source IS NOT NULL GROUP BY source`).all().map(r=>[r.source,r.n]));
    const catalog = new Map();
    for (const loc of [...(previous?.locations ?? []), ...(sample.locations ?? [])]) {
      if (Number.isSafeInteger(loc.id) && typeof loc.name === 'string')
        catalog.set(loc.id, {id: loc.id, name: loc.name, countryCode: loc.countryCode ?? ''});
    }
    const header = { kind: firstRow, version: 3, date,
      startedAt: previous?.startedAt && previous.startedAt < startedAt ? previous.startedAt : startedAt,
      finishedAt: previous?.finishedAt && previous.finishedAt > finishedAt ? previous.finishedAt : finishedAt,
      target, ...coverage, ...events, sources, collection, locations: [...catalog.values()], playerFields, battleFields };
    const settledBattleDate = sample.settledBattleDate ?? previous?.settledBattleDate;
    if (settledBattleDate) {
      // A rolling snapshot (or a partial retry) may share this observation date.
      // Only players checked by the settlement pass count towards its completion.
      const current = sample.settledBattleDate ? new Set(sample.players.map(p => playerTag(p.tag))).size : 0;
      const prior = previous?.settledPlayers ?? 0;
      const settledPlayers = Math.max(current, prior);
      const sampleTarget = sample.stats?.target ?? sample.target;
      const settledComplete = Boolean((previous?.settledComplete && prior === settledPlayers) ||
        (sample.settledComplete && current === settledPlayers && sampleTarget > 0 && current >= sampleTarget));
      Object.assign(header, { settledBattleDate, settledPlayers, settledComplete });
    }
    await pipeline(packageLines(header, db), createGzip({ level: 6 }), createWriteStream(tempPath, { flags: 'wx' }));
    await rename(tempPath, path);
    headerCache.delete(path);
    return await metadata(directory, fileName);
  } finally {
    guard.close();
    db.close();
    await unlink(tempPath).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

function rangeNumber(value, minimum) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < minimum) throw new Error('杯数或名次范围无效。');
  return n;
}

function dateOverlap(first, last, from, to) {
  return first != null && last != null && first <= to && last >= from;
}

function emptyDay(date) {
  return { date, players: 0, reports: 0, battles: 0, identified: 0, scored: 0, threeStars: 0, unknown: 0 };
}

function sideSummarySQL(tagColumn, observedColumn, direction) {
  const trophyColumn = direction === 'attack' ? 'attackTrophies' : 'defenseTrophies';
  return `SELECT day,${tagColumn} tag,'${direction}' direction,${observedColumn} observed,strategy,
    count(*) n, count(stars) scored, sum(CASE WHEN stars=3 THEN 1 ELSE 0 END) threeStars,
    count(${trophyColumn}) trophyCount, sum(${trophyColumn}) trophySum,
    count(destruction) nDestruction, coalesce(sum(destruction),0) sumDestruction
    FROM battles GROUP BY day,${tagColumn},${observedColumn},strategy`;
}

async function rangeIndex(directory, selected, baselines, keepBattles = false) {
  const files = [...selected.map(s => s.fileName), ...baselines.map(s => s.baselineFileName)].sort();
  const fingerprint = JSON.stringify([directory, keepBattles, ...files.map(file => [file, headerCache.get(join(directory, file)).fingerprint])]);
  if (rangeCache?.fingerprint === fingerprint) return rangeCache.db;
  rangeCache?.db.close();
  rangeCache = null;
  const { db, add, reconcile } = tempStore();
  try {
    for (const entry of [...selected].reverse()) await readPackage(join(directory, entry.fileName), add);
    if (selected.length > 1 || selected.some(s => s.schemaVersion < 3)) reconcile();
    db.exec(`CREATE TABLE snapshots AS SELECT tag, day, name, observedAt, source, trophies, globalRank, reported FROM (
      SELECT *, row_number() OVER(PARTITION BY tag,day ORDER BY observedAt) AS position,
        max(reportOk) OVER(PARTITION BY tag,day) AS reported FROM players
      ) WHERE position=1;
      CREATE UNIQUE INDEX byPlayerDay ON snapshots(tag,day);
      CREATE TABLE reference(tag TEXT,day TEXT,trophies INTEGER,globalRank INTEGER,PRIMARY KEY(tag,day)) WITHOUT ROWID;
      CREATE TABLE sideStats AS ${sideSummarySQL('attackerTag', 'attackObserved', 'attack')} UNION ALL
        ${sideSummarySQL('defenderTag', 'defenseObserved', 'defense')};
      CREATE INDEX byParticipant ON sideStats(direction,tag,day);
      CREATE INDEX bySideDay ON sideStats(direction,day);
      CREATE TABLE selectedTags(tag TEXT PRIMARY KEY) WITHOUT ROWID;
      DROP TABLE players;`);
    if (keepBattles) db.exec('CREATE INDEX byDefenderDay ON battles(defenderTag,day); CREATE INDEX byAttackDay ON battles(attackerTag,day)');
    else db.exec('DROP TABLE battles');
    const store = db.prepare('INSERT INTO reference VALUES(?,?,?,?)');
    for (const entry of baselines) {
      for (const player of (await baselineRows(directory, entry)).values())
        store.run(player.tag, entry.date, player.trophies, player.globalRank);
    }
    db.exec(`CREATE TABLE baselines AS SELECT b.tag,b.day,b.trophies,b.globalRank,coalesce(s.reported,0) reported
        FROM reference b LEFT JOIN snapshots s ON s.tag=b.tag AND s.day=b.day;
      CREATE UNIQUE INDEX byBaselinePlayerDay ON baselines(tag,day);
      DROP TABLE reference; COMMIT;`);
    rangeCache = {fingerprint, db};
    return db;
  } catch (error) { db.close(); throw error; }
}

// The utility process serves overlapping IPC requests. Serialize access to its single ephemeral
// SQLite index so switching dates cannot close a database while another query is reading it.
export function queryLegendSamples(directory, input) {
  const pending = rangeQueue.then(() => analyzeRange(directory, input));
  rangeQueue = pending.catch(() => {});
  return pending;
}

async function analyzeRange(directory, { from, to, direction = 'attack', minTrophies, maxTrophies,
  minRank, maxRank, playerTag: selectedTag, basis = 'observation', rosterFilter }) {
  validateDate(from);
  validateDate(to);
  if (from > to || !['attack', 'defense'].includes(direction) || !['observation','baseline'].includes(basis)) throw new Error('历史查询日期区间或攻防视角无效。');
  const bounds = [rangeNumber(minTrophies, 0), rangeNumber(maxTrophies, 0), rangeNumber(minRank, 1), rangeNumber(maxRank, 1)];
  if ((bounds[0] != null && bounds[1] != null && bounds[0] > bounds[1]) ||
    (bounds[2] != null && bounds[3] != null && bounds[2] > bounds[3])) throw new Error('范围下限超过上限。');
  const summaries = await listLegendSamples(directory);
  const fixedRoster = rosterFilter ? await filteredRoster(directory, rosterFilter, summaries) : null;
  const earliest = leagueDate(new Date(Date.parse(from+'T05:00:00Z')-legendMirrorWindowMs).toISOString());
  const latest = leagueDate(new Date(Date.parse(to+'T05:00:00Z')+dayMs+legendMirrorWindowMs).toISOString());
  const selected = summaries.filter(s => !s.baselineOnly && (dateOverlap(s.earliestBattleDate, s.latestBattleDate, earliest, latest) ||
    dateOverlap(s.earliestObservationDate, s.latestObservationDate, from, to) || (s.date >= from && s.date <= to)));
  const baselines = summaries.filter(s => s.hasBaseline && s.date >= earliest && s.date <= latest);
  const db = await rangeIndex(directory, selected, baselines);
  const cohort = basis === 'baseline' ? 'baselines' : 'snapshots';
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM selectedTags');
    if (fixedRoster) {
      const insert = db.prepare('INSERT INTO selectedTags VALUES(?)');
      for (const player of fixedRoster.rows) insert.run(player.tag);
    }
    const conditions = ['trophies >= ?', 'trophies <= ?', 'globalRank >= ?', 'globalRank <= ?']
      .filter((_, i) => bounds[i] != null);
    const parameters = bounds.filter(n => n != null);
    const identity = ['day >= ?', 'day <= ?'];
    const datesAndTags = [from, to];
    if (fixedRoster) identity.push('tag IN (SELECT tag FROM selectedTags)');
    if (selectedTag) { identity.push('tag = ?'); datesAndTags.push(playerTag(selectedTag)); }
    conditions.push(...identity);
    parameters.push(...datesAndTags);
    if (basis === 'baseline') conditions.push('trophies IS NOT NULL');
    const predicate = conditions.join(' AND ');
    const byDate = new Map();
    function getDay(date) {
      if (!byDate.has(date)) byDate.set(date, emptyDay(date));
      return byDate.get(date);
    }
    const players = db.prepare(`SELECT count(DISTINCT tag) n FROM ${cohort} WHERE ${predicate}`).get(...parameters).n;
    let playerDays = 0, reports = 0;
    for (const row of db.prepare(`SELECT day,count(*) players,sum(reported) reports FROM ${cohort} WHERE ${predicate} GROUP BY day`).iterate(...parameters)) {
      Object.assign(getDay(row.day), { players: row.players, reports: row.reports });
      playerDays += row.players;
      reports += row.reports;
    }
    const sampledSide = selectedTag || fixedRoster ? '1' : 'b.observed=1 OR p.tag IS NOT NULL';
    const eligible = `(SELECT b.*,p.trophies,p.globalRank FROM sideStats b
      LEFT JOIN ${cohort} p ON p.tag=b.tag AND p.day=b.day WHERE b.direction=? AND (${sampledSide}))`;
    const missingSnapshotBattles = db.prepare(`SELECT coalesce(sum(n),0) n FROM ${eligible}
      WHERE trophies IS NULL AND ${identity.join(' AND ')}`).get(direction, ...datesAndTags).n;
    const aggregates = db.prepare(`SELECT day,strategy,sum(n) n,sum(scored) scored,
      sum(threeStars) threeStars,sum(nDestruction) nDestruction,sum(sumDestruction) sumDestruction
      FROM ${eligible} WHERE ${predicate} GROUP BY day,strategy`);
    const groups = new Map();
    let battles = 0, identified = 0, identifiedScored = 0, scored = 0, threeStars = 0;
    for (const row of aggregates.iterate(direction, ...parameters)) {
      const day = getDay(row.day);
      day.battles += row.n;
      day.scored += row.scored;
      day.threeStars += row.threeStars;
      if (row.strategy) { day.identified += row.n; identified += row.n; identifiedScored += row.scored; }
      else day.unknown += row.n;
      battles += row.n;
      scored += row.scored;
      threeStars += row.threeStars;
      const g = groups.get(row.strategy) ?? { strategy: row.strategy, count: 0, scored: 0, threeStars: 0, nDestruction: 0, sumDestruction: 0 };
      g.count += row.n;
      g.scored += row.scored;
      g.threeStars += row.threeStars;
      g.nDestruction += row.nDestruction;
      g.sumDestruction += row.sumDestruction;
      groups.set(row.strategy, g);
    }
    const strategies = [...groups.values()].map(({ nDestruction, sumDestruction, ...g }) => ({ ...g,
      threeStarRate: g.scored ? g.threeStars / g.scored : null,
      usageRate: g.strategy && identifiedScored ? g.scored / identifiedScored : null,
      averageDestruction: nDestruction ? sumDestruction / nDestruction : null
    })).sort((a, b) => (b.usageRate ?? -1) - (a.usageRate ?? -1) || b.count - a.count || (a.strategy ?? '').localeCompare(b.strategy ?? ''));
    const availableDays = db.prepare(`SELECT day FROM ${cohort} WHERE day BETWEEN ? AND ?
      UNION SELECT day FROM sideStats WHERE direction=? AND day BETWEEN ? AND ? ORDER BY day`).all(from,to,direction,from,to).map(r => r.day);
    for (const date of availableDays) getDay(date);
    return { from, to, direction, basis, rosterPlayers: fixedRoster?.rows.length ?? null, rosterDate: fixedRoster?.date ?? null,
      snapshots: selected.length, players, playerDays, reports, battles,
      identified, identifiedScored, scored, threeStars, unknown: battles - identified, missingSnapshotBattles,
      strategies, availableDays, days: [...byDate.values()].sort((a,b) => a.date.localeCompare(b.date)) };
  } finally { db.exec('ROLLBACK'); }
}

function rankByTrophies(rows) {
  rows.sort((a, b) => (b.trophies ?? -1) - (a.trophies ?? -1) || a.tag.localeCompare(b.tag));
  let rank = null;
  for (const [index, row] of rows.entries()) {
    if (row.trophies == null) { row.sampleRank = null; continue; }
    if (index === 0 || row.trophies !== rows[index - 1].trophies) rank = index + 1;
    row.sampleRank = rank;
  }
  return rows;
}

// Packages write all player rows before the first battle. Reading a roster never scans battles.
async function playerIndex(directory, date, summaries) {
  const parts = summaries.filter(entry => !entry.baselineOnly && dateOverlap(entry.earliestObservationDate, entry.latestObservationDate, date, date));
  const fingerprint = JSON.stringify(parts.map(entry => [entry.fileName, headerCache.get(join(directory, entry.fileName)).fingerprint]));
  const cacheKey = join(directory, date);
  const cached = rosterCache.get(cacheKey);
  if (cached?.fingerprint === fingerprint) return cached.value;
  const roster = new Map();
  const catalog = new Map();
  const usedRegions = new Set();
  for (const entry of parts) {
    const path = join(directory, entry.fileName);
    for (const loc of headerCache.get(path).locations) catalog.set(loc.id, loc);
    await readPackage(path, (type, values) => {
      if (type === 'b') return false;
      const [tag, observedAt, name, trophies, globalRank, source, report, regionRanks = []] = values;
      if (leagueDate(observedAt) !== date) return;
      const existing = roster.get(tag);
      const reportOk = Boolean(report || existing?.reportOk);
      if (!existing || observedAt < existing.observedAt)
        roster.set(tag, {tag, observedAt, name, trophies, globalRank, source, reportOk, regionRanks, sampleRank: null});
      else existing.reportOk = reportOk;
    });
  }
  const rows = rankByTrophies([...roster.values()]);
  for (const row of rows) {
    row.regionRanks = row.regionRanks.map(([locationId, rank]) => {
      usedRegions.add(locationId);
      return { locationId, rank, locationName: catalog.get(locationId)?.name ?? String(locationId) };
    });
  }
  const regions = [...usedRegions].map(id => ({id, name: catalog.get(id)?.name ?? String(id),
    countryCode: catalog.get(id)?.countryCode ?? ''})).sort((a,b) => a.name.localeCompare(b.name));
  const value = {rows, regions};
  // Keep the latest handful of opened days hot without retaining an entire season of player rows.
  if (rosterCache.size >= 4 && !cached) rosterCache.delete(rosterCache.keys().next().value);
  rosterCache.set(cacheKey, {value, fingerprint});
  return value;
}

export async function listLatestPlayers(directory, { minPlayers = 1, throughDate } = {}) {
  const summaries = await listLegendSamples(directory);
  const dates = summaries.filter(s => s.players >= minPlayers && s.latestObservationDate &&
    (!throughDate || s.latestObservationDate <= throughDate)).map(s => s.latestObservationDate);
  for (const date of [...new Set(dates)].sort().reverse()) {
    const { rows } = await playerIndex(directory, date, summaries);
    if (rows.length >= minPlayers) return { date, players: rows };
  }
  return { date: null, players: [] };
}

async function archivedPlayerNames(directory) {
  const summaries = await listLegendSamples(directory);
  const paths = summaries.filter(entry => entry.fileName).reverse().map(entry => join(directory, entry.fileName));
  const fingerprints = paths.map(path => path + '|' + headerCache.get(path).fingerprint);
  const previous = nameIndex;
  const canAppend = previous?.directory === directory &&
    previous.fingerprints.every((fingerprint, i) => fingerprint === fingerprints[i]);
  if (canAppend && previous.fingerprints.length === fingerprints.length) return previous.players;

  // A new day only adds its roster. Replaced or removed packages require a rebuild.
  const players = (async () => {
    const names = canAppend ? new Map(await previous.players) : new Map();
    for (const path of paths.slice(canAppend ? previous.fingerprints.length : 0)) {
      await readPackage(path, (type, [tag, observedAt, name]) => {
        if (type === 'b') return false;
        const current = names.get(tag);
        const playerName = name?.trim() || tag;
        if (!current || (playerName !== tag && (current.playerName === tag || observedAt >= current.observedAt))) {
          names.set(tag, { playerName, searchName: playerName.normalize('NFKC').toUpperCase(), observedAt });
        }
      });
    }
    return names;
  })();
  const index = { directory, fingerprints, players };
  nameIndex = index;
  try { return await players; }
  catch (error) {
    if (nameIndex === index) nameIndex = undefined;
    throw error;
  }
}

export async function searchArchivedPlayers(directory, query) {
  if (typeof query !== 'string' || query.length > 64) return [];
  const input = query.normalize('NFKC').trim().toUpperCase();
  const tagOnly = input.startsWith('#');
  const term = tagOnly ? input.slice(1).trim() : input;
  if (!term) return [];
  const matches = [];
  for (const [playerTag, { playerName, searchName }] of await archivedPlayerNames(directory)) {
    const tag = playerTag.slice(1);
    const name = tagOnly ? '' : searchName;
    if (!name.includes(term) && !tag.includes(term)) continue;
    const order = name === term || tag === term ? 0 : name.startsWith(term) || tag.startsWith(term) ? 1 : 2;
    matches.push({ playerTag, playerName, order });
  }
  matches.sort((a,b) => a.order - b.order || a.playerName.localeCompare(b.playerName) || a.playerTag.localeCompare(b.playerTag));
  return matches.slice(0, 50).map(({ playerTag, playerName }) => ({ playerTag, playerName }));
}

export async function readLegendPlayerDay(directory, date, tag, summaries) {
  validateDate(date);
  const catalog = summaries ?? await listLegendSamples(directory);
  const owner = playerTag(tag);
  const { rows } = await playerIndex(directory, date, catalog);
  const baseline = await baselineRows(directory, catalog.find(entry => entry.date === date));
  return { sample: rows.find(row => row.tag === owner) ?? null, baseline: baseline.get(owner) ?? null };
}

function between(value, lo, hi) {
  return (lo == null || (value != null && value >= lo)) && (hi == null || (value != null && value <= hi));
}

async function filteredRoster(directory, { date, rankType = 'sample', locationId, minRank, maxRank,
  minTrophies, maxTrophies, sort = 'rank', order = 'asc', basis = 'observation' }, summaries) {
  date = date || summaries.map(it => it.latestObservationDate || it.date).sort().at(-1) || null;
  if (date) validateDate(date);
  if (!['observation','baseline'].includes(basis) || !['sample','global','region'].includes(rankType) ||
    !['rank','trophies','name','globalRank','sampleRank','regionRank'].includes(sort) || !['asc','desc'].includes(order))
    throw new Error('不支持的名册排序或名次类型。');
  minRank = rangeNumber(minRank, 1);
  maxRank = rangeNumber(maxRank, 1);
  minTrophies = rangeNumber(minTrophies, 0);
  maxTrophies = rangeNumber(maxTrophies, 0);
  locationId = rangeNumber(locationId, 1);
  if ((minRank != null && maxRank != null && minRank > maxRank) ||
      (minTrophies != null && maxTrophies != null && minTrophies > maxTrophies)) throw new Error('范围下限超过上限。');
  let { rows, regions } = date ? await playerIndex(directory, date, summaries) : { rows: [], regions: [] };
  const entry = summaries.find(it => it.date === date);
  if (entry?.baselineOnly && rows.length === 0) basis = 'baseline';
  if (basis === 'baseline') {
    const reference = await baselineRows(directory, entry);
    const current = new Map(rows.map(row => [row.tag, row]));
    const prior = entry?.baselineSourceDate && entry.baselineSourceDate !== date
      ? await playerIndex(directory, entry.baselineSourceDate, summaries) : { rows: [], regions: [] };
    const source = new Map(prior.rows.map(row => [row.tag, row]));
    regions = [...new Map([...prior.regions,...regions].map(region => [region.id, region])).values()];
    const tags = entry?.hasBaseline ? baselineCache.get(join(directory,entry.baselineFileName)).tags : [...current.keys()];
    rows = rankByTrophies(tags.map(tag => {
      const row = current.get(tag), old = source.get(tag), value = reference.get(tag);
      return { tag, name: value?.name || row?.name || old?.name || '', source: row?.source ?? old?.source ?? null,
        regionRanks: row?.regionRanks.length ? row.regionRanks : old?.regionRanks ?? [],
        regionRankDate: row?.regionRanks.length ? date : old?.regionRanks.length ? entry.baselineSourceDate : null,
        reportOk: row?.reportOk ?? false, snapshotObservedAt: row?.observedAt ?? null, snapshotTrophies: row?.trophies ?? null,
        snapshotGlobalRank: row?.globalRank ?? null, leagueTierId: value?.leagueTierId ?? null,
        observedAt: value?.observedAt ?? null, trophies: value?.trophies ?? null, globalRank: value?.globalRank ?? null };
    }));
  }
  const rankField = {sample: 'sampleRank', global: 'globalRank', region: 'regionRank'}[rankType];
  const sortField = sort === 'rank' ? rankField : sort;
  const result = [];
  let rankedPlayers = 0;
  for (const row of rows) {
    const regionRank = locationId ? row.regionRanks.find(r => r.locationId === locationId)?.rank ?? null : null;
    const rank = rankType === 'region' ? regionRank : row[rankField];
    if (rank != null) rankedPlayers++;
    if (!between(row.trophies, minTrophies, maxTrophies)) continue;
    if ((rankType !== 'sample' && rank == null) || !between(rank, minRank, maxRank)) continue;
    result.push({ ...row, regionRank });
  }
  result.sort((a, b) => {
    const left = a[sortField], right = b[sortField];
    if (left == null || right == null) return Number(left == null) - Number(right == null) || a.tag.localeCompare(b.tag);
    const difference = typeof left === 'string' ? left.localeCompare(right) : left - right;
    return difference * (order === 'asc' ? 1 : -1) || a.tag.localeCompare(b.tag);
  });
  return { date, basis, total: result.length, samplePlayers: rows.length, rankedPlayers, regions, rows: result };
}

export async function listFilteredLegendSamplePlayers(directory, filters = {}) {
  return filteredRoster(directory, filters, await listLegendSamples(directory));
}

export async function queryLegendSamplePlayers(directory, filters = {}) {
  const all = await listFilteredLegendSamplePlayers(directory, filters);
  const pageSize = Number(filters.pageSize) === 100 ? 100 : 50;
  const page = Math.min(rangeNumber(filters.page, 1) || 1, Math.max(1, Math.ceil(all.total / pageSize)));
  return { ...all, page, pageSize, rows: all.rows.slice((page - 1) * pageSize, page * pageSize) };
}

let bandRosterCache;
let historyRosterCache;

async function historyRoster(directory, db, files, summaries, from, to) {
  const fingerprint = JSON.stringify([from,to,...summaries.map(s => [s.date,...[s.fileName,s.baselineFileName]
    .filter(Boolean).map(file=>headerCache.get(join(directory,file)).fingerprint)])]);
  if (historyRosterCache?.db === db && historyRosterCache.fingerprint === fingerprint)
    return historyRosterCache.roster;
  const inRange = date => date >= from && date <= to;
  const sources = new Map();
  for (const file of files) {
    if (!file.settledBattleDate && inRange(file.date)) sources.set(file.date, file.date);
  }
  // Settlement reports were captured the day after the battles. A rolling
  // snapshot observed mid-day has lower priority for that same battle day.
  for (const file of files) {
    if (file.settledBattleDate && inRange(file.settledBattleDate))
      sources.set(file.settledBattleDate, file.date);
  }
  db.exec('BEGIN');
  try {
    db.exec(`CREATE TEMP TABLE IF NOT EXISTS historyMembers (
      day TEXT, tag TEXT, observationDay TEXT, PRIMARY KEY(day,tag)
    ) WITHOUT ROWID; DELETE FROM historyMembers;`);
    const insertMember = db.prepare('INSERT INTO historyMembers VALUES(?,?,?)');
    const insertObserved = db.prepare(`INSERT INTO historyMembers
      SELECT day,tag,NULL FROM sideStats WHERE day=? AND observed=1 GROUP BY day,tag`);
    const attachObservation = db.prepare(`UPDATE historyMembers SET observationDay=?
      WHERE day=? AND observationDay IS NULL AND tag IN (SELECT tag FROM snapshots WHERE day=?)`);
    const profiles = new Map();
    for (const [day, source] of sources) {
      const entry = summaries.find(s => s.date === source);
      const basis = entry?.baselineReports ? 'baseline' : 'observation';
      const roster = await filteredRoster(directory, {date:source,basis}, summaries);
      for (const p of roster.rows) {
        insertMember.run(day,p.tag,source);
        if (!profiles.has(p.tag) || profiles.get(p.tag).observationDate < source)
          profiles.set(p.tag,{...p,observationDate:source});
      }
    }
    const days = db.prepare("SELECT DISTINCT day FROM sideStats WHERE direction='attack' AND day BETWEEN ? AND ?").all(from,to);
    for (const { day } of days) {
      if (sources.has(day)) continue;
      // Old rolling packages can contain the previous day's fights without a
      // roster for that day. Count only the participants whose own log was read.
      insertObserved.run(day);
      const legacy = files.filter(s => dateOverlap(s.earliestBattleDate,s.latestBattleDate,day,day))
        .sort((a,b) => Math.abs(Date.parse(a.date)-Date.parse(day))-Math.abs(Date.parse(b.date)-Date.parse(day)));
      for (const file of legacy) attachObservation.run(file.date,day,file.date);
    }
    const rows = db.prepare(`SELECT h.tag,s.name,s.trophies,s.globalRank,s.observedAt,s.source,h.observationDay observationDate
      FROM (SELECT tag, max(observationDay) observationDay FROM historyMembers GROUP BY tag) h
      LEFT JOIN snapshots s ON s.tag=h.tag AND s.day=h.observationDay`).all()
      .map(row => profiles.get(row.tag)?.observationDate === row.observationDate ? profiles.get(row.tag)
        : {...row, name:row.name || row.tag, sampleRank:null});
    db.exec('COMMIT');
    const roster = { rows };
    historyRosterCache = { db, fingerprint, roster };
    return roster;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

async function historyBand(directory, input, summaries, exportAll) {
  const from = validateDate(input.from || input.to);
  const to = validateDate(input.to || from);
  if (from > to) throw new Error('日期下限超过上限。');
  const start = leagueDate(new Date(Date.parse(from+'T05:00:00Z')-legendMirrorWindowMs).toISOString());
  const end = leagueDate(new Date(Date.parse(to+'T05:00:00Z')+dayMs+legendMirrorWindowMs).toISOString());
  const files = summaries.filter(s => s.fileName && (
    dateOverlap(s.earliestBattleDate,s.latestBattleDate,start,end) ||
    (s.date >= from && s.date <= to) || (s.settledBattleDate >= from && s.settledBattleDate <= to)
  ));
  const db = await rangeIndex(directory, files, [], true);
  const roster = await historyRoster(directory, db, files, summaries, from, to);
  return bandResult(db, roster, {historyPeriod:true, date:null, basis:'history', observedAt:null, from, to},
    {...input, rankType:'sample', playerTag:input.playerTag ? playerTag(input.playerTag) : null},
    [null,null,null,null], exportAll);
}

async function analyzeBand(directory, input, exportAll) {
  const summaries = await listLegendSamples(directory);
  if (input.historyPeriod === true) return historyBand(directory, input, summaries, exportAll);
  const latestComplete = summaries.find(s => s.settledComplete && s.settledBattleDate);
  const date = input.date ? validateDate(input.date) : latestComplete?.date ??
    summaries.map(s => s.latestObservationDate || s.date).sort().at(-1) ?? null;
  const entry = summaries.find(s => s.date === date);
  const basis = entry?.hasBaseline && (entry.baselineReports || entry.baselineOnly) ? 'baseline' : 'observation';
  const fingerprint = JSON.stringify([directory,date,basis,...summaries.flatMap(s => [s.fileName,s.baselineFileName].filter(Boolean))
    .map(file => headerCache.get(join(directory,file)).fingerprint)]);
  if (bandRosterCache?.fingerprint !== fingerprint) {
    const roster = await filteredRoster(directory, { date, basis }, summaries);
    bandRosterCache = { fingerprint, roster };
  }
  const bounds = [rangeNumber(input.minTrophies,0),rangeNumber(input.maxTrophies,0),
    rangeNumber(input.minRank,1),rangeNumber(input.maxRank,1)];
  if ((bounds[0] != null && bounds[1] != null && bounds[0] > bounds[1]) ||
    (bounds[2] != null && bounds[3] != null && bounds[2] > bounds[3])) throw new Error('范围下限超过上限。');
  // The package date identifies the roster. Its settled battle day starts at 13:00 the day before.
  const settledBattleDate = summaries.find(s => s.date <= date && s.settledComplete && s.settledBattleDate)?.settledBattleDate;
  const rangeEnd = input.to || input.from || settledBattleDate;
  const fixedRange = Boolean(rangeEnd);
  const candidates = summaries.filter(s => s.fileName && s.earliestBattleDate);
  let to = fixedRange ? validateDate(rangeEnd) : candidates.filter(s => s.earliestBattleDate <= date)
    .map(s => s.latestBattleDate < date ? s.latestBattleDate : date).sort().at(-1) ?? null;
  let from = fixedRange ? validateDate(input.from || to) : to && new Date(Date.parse(to)-dayMs).toISOString().slice(0,10);
  if (from > to) throw new Error('日期下限超过上限。');
  let selected = [], db;
  if (to) {
    const lowestDay = candidates.map(s => s.earliestBattleDate).sort()[0];
    for (;;) {
      const start = leagueDate(new Date(Date.parse(from+'T05:00:00Z')-legendMirrorWindowMs).toISOString());
      const end = leagueDate(new Date(Date.parse(to+'T05:00:00Z')+dayMs+legendMirrorWindowMs).toISOString());
      selected = candidates.filter(s => dateOverlap(s.earliestBattleDate,s.latestBattleDate,start,end));
      db = await rangeIndex(directory, selected, [], true);
      if (fixedRange) break;
      const days = db.prepare('SELECT DISTINCT day FROM sideStats WHERE direction=? AND day BETWEEN ? AND ? ORDER BY day DESC LIMIT 2')
        .all('attack',from,to).map(r => r.day);
      if (days.length === 2 || !lowestDay || from <= lowestDay) {
        from = days.at(-1) ?? null;
        to = days[0] ?? null;
        break;
      }
      // History can skip league days. Jump directly to the nearest earlier archive or battle in this index.
      const earlier = db.prepare('SELECT max(day) day FROM sideStats WHERE direction=? AND day<?').get('attack',from).day;
      const next = candidates.filter(s => s.latestBattleDate < from).map(s => s.latestBattleDate).concat(earlier || []).sort().at(-1);
      from = next || lowestDay;
    }
  }
  db ??= await rangeIndex(directory, [], [], true);
  return bandResult(db, bandRosterCache.roster, { date, basis, settledBattleDate: from === to && from === settledBattleDate ? from : null,
    observedAt: basis === 'baseline' ? entry?.baselineStartedAt ?? null : entry?.startedAt ?? null, from,to },
    { ...input, playerTag:input.playerTag ? playerTag(input.playerTag) : null },bounds, exportAll);
}

export function queryLegendBandOverview(directory, input = {}, exportAll = false) {
  const pending = rangeQueue.then(() => analyzeBand(directory,input,exportAll));
  rangeQueue = pending.catch(() => {});
  return pending;
}
