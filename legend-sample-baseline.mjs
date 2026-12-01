import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { createGunzip, gunzipSync, gzipSync } from 'node:zlib';
import { apiRequest, legendOneTierId } from './collector.mjs';
import { forEachConcurrent, sampleNetwork } from './legend-sample-collector.mjs';
import { listLatestPlayers } from './legend-sample-archive.mjs';

function validateDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value))
      || new Date(value).toISOString().slice(0, 10) !== value) throw new Error('基准采集日期无效。');
}

function tagsFor(players) {
  const unique = new Set();
  for (const player of players) {
    const raw = typeof player === 'string' ? player : player?.tag;
    const tag = String(raw ?? '').trim().toUpperCase().replace(/^#/, '');
    if (!/^[A-Z0-9]{2,20}$/.test(tag)) throw new Error('基准名册中存在无效标签。');
    unique.add('#' + tag);
  }
  if (!unique.size) throw new Error('尚无可采集基准杯数的玩家名册。');
  return [...unique].sort();
}

function baselineHeader(line, date) {
  const header = JSON.parse(line);
  if (header.kind !== 'legend-baseline' || header.version !== 1 || header.date !== date) {
    throw new Error('基准快照表头或日期无效。');
  }
  return header;
}

export async function listLegendBaselines(directory) {
  let files;
  try { files = await readdir(directory); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const baselines = [];
  for (const fileName of files.filter(f => /^\d{4}-\d{2}-\d{2}\.baseline\.ndjson\.gz$/.test(f)).sort().reverse()) {
    const name = join(directory, fileName);
    const input = createReadStream(name);
    const gzip = createGunzip();
    input.on('error', err => gzip.destroy(err)).pipe(gzip);
    const lines = createInterface({ input: gzip, crlfDelay: Infinity });
    try {
      const first = await lines[Symbol.asyncIterator]().next();
      baselines.push({ ...baselineHeader(first.value, fileName.slice(0, 10)), fileName, bytes: statSync(name).size });
    } finally { lines.close(); input.destroy(); gzip.destroy(); }
  }
  return baselines;
}

function observedInteger(value, min = 0) {
  return Number.isSafeInteger(value) && value >= min ? value : null;
}

export async function collectLegendBaseline(options) {
  const { runDate, outputDir, players: roster, concurrency = 8, onProgress } = options;
  let sourceDate = options.sourceDate ?? null;
  validateDate(runDate);
  if (sourceDate != null) validateDate(sourceDate);
  const windowStart = Date.parse(runDate + 'T05:30:00Z'); // Beijing 13:30–14:00
  const windowEnd = windowStart + 30 * 60_000;
  const clock = options.clock ?? Date.now;
  const fileName = runDate + '.baseline.ndjson.gz';
  const file = join(outputDir, fileName);
  const work = join(outputDir, '.work');
  mkdirSync(work, { recursive: true });
  const db = new DatabaseSync(join(work, runDate + '.baseline.sqlite'));
  try {
    db.exec(`PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS profiles (tag TEXT PRIMARY KEY, value TEXT NOT NULL);`);
    const meta = key => db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value;
    const setMeta = db.prepare('INSERT OR IGNORE INTO meta VALUES (?,?)');
    const save = db.prepare(`INSERT INTO profiles VALUES (?,?) ON CONFLICT(tag) DO UPDATE SET value=excluded.value
      WHERE json_extract(profiles.value, '$.status') != 'ok'`);
    let existing, archivedTags;
    if (existsSync(file)) {
      const [first, ...rows] = gunzipSync(readFileSync(file)).toString('utf8').trimEnd().split('\n');
      existing = baselineHeader(first, runDate);
      // An archive can also be the only remaining recovery source after checkpoint cleanup.
      setMeta.run('startedAt', existing.startedAt);
      const restore = db.prepare('INSERT OR IGNORE INTO profiles VALUES (?,?)');
      archivedTags = [];
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const line of rows) {
          const p = JSON.parse(line);
          archivedTags.push(p.tag);
          if (p.status !== 'missing') restore.run(p.tag, line);
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
    let candidates = archivedTags ?? roster;
    if (!candidates && !meta('roster')) {
      const target = options.target ?? 10_000;
      const sample = await listLatestPlayers(outputDir, { minPlayers: target, throughDate: meta('sourceDate') ?? runDate });
      if (!sample.players.length) throw new Error(`尚无达到 ${target} 人的完整战报名册可供基准采集。`);
      candidates = sample.players.slice(0,target);
      sourceDate = sample.date;
    }
    const frozen = meta('roster');
    const tags = tagsFor(frozen ? JSON.parse(frozen) : candidates);
    const fingerprint = createHash('sha256').update(tags.join('\n')).digest('hex');
    if (existing && ((existing.rosterHash && existing.rosterHash !== fingerprint) || existing.players !== tags.length))
      throw new Error('已归档的基准名册校验失败。');
    if (meta('rosterHash') && meta('rosterHash') !== fingerprint) throw new Error('基准续采时的名册已改变。');
    if (frozen || existing) sourceDate = meta('sourceDate') ?? existing?.sourceDate ?? null;
    const byTag = new Map(db.prepare('SELECT tag,value FROM profiles').all().map(row => [row.tag, JSON.parse(row.value)]));
    const now = clock();
    const inWindow = now >= windowStart && now < windowEnd;
    if (!inWindow && !byTag.size) throw new Error('基准杯数仅在北京时间 13:30–14:00 采集，已错过的杯数无法回补。');
    db.exec('BEGIN IMMEDIATE');
    try {
      setMeta.run('roster', JSON.stringify(tags));
      setMeta.run('rosterHash', fingerprint);
      if (sourceDate) setMeta.run('sourceDate', sourceDate);
      if (inWindow) setMeta.run('startedAt', new Date(now).toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    const startedAt = meta('startedAt');
    const network = sampleNetwork(options);
    const request = apiRequest(options.token, network.fetchImpl, 0);
    let failure;
    const pending = inWindow ? tags.filter(tag => !byTag.has(tag)) : [];
    try {
      await forEachConcurrent(pending, concurrency, async tag => {
        if (clock() >= windowEnd) return;
        let p;
        try { p = await request('/players/' + encodeURIComponent(tag)); }
        catch (error) { if (error.status !== 404) throw error; }
        if (p?.tag && p.tag !== tag) throw new Error('官方 API 返回的基准玩家标签不匹配。');
        const end = clock();
        if (end >= windowEnd) return;
        const observedAt = new Date(end).toISOString();
        const leagueTierId = observedInteger(p?.leagueTier?.id, 1);
        const row = { tag, observedAt, status: p ? 'ok' : 'unavailable', leagueTierId,
          trophies: observedInteger(p?.trophies)
            ?? (leagueTierId === legendOneTierId ? observedInteger(p?.legendStatistics?.currentSeason?.trophies) : null),
          // A demoted player's old Legend statistics can still be present.
          globalRank: leagueTierId === legendOneTierId ? observedInteger(p?.legendStatistics?.currentSeason?.rank, 1) : null };
        save.run(tag, JSON.stringify(row));
        byTag.set(tag, row);
        onProgress?.({ phase: 'baseline', players: byTag.size, target: tags.length });
      });
    } catch (error) { failure = error; }
    if (!byTag.size) throw failure ?? new Error('未在基准窗口取得玩家数据。');
    db.exec('BEGIN IMMEDIATE');
    for (const row of db.prepare('SELECT tag,value FROM profiles').iterate()) byTag.set(row.tag, JSON.parse(row.value));
    const players = tags.map(tag => byTag.get(tag) ?? {
      tag, observedAt: null, status: 'missing', leagueTierId: null, trophies: null, globalRank: null,
    });
    const observed = players.filter(p => p.status === 'ok').length;
    const unavailable = players.filter(p => p.status === 'unavailable').length;
    const finishedAt = players.reduce((last, p) => p.observedAt && p.observedAt > last ? p.observedAt : last, startedAt);
    const header = { kind: 'legend-baseline', version: 1, date: runDate, sourceDate: meta('sourceDate') ?? existing?.sourceDate ?? null,
      rosterHash: fingerprint, startedAt, finishedAt, players: tags.length, reports: observed, unavailable, missing: tags.length - byTag.size };
    // All observations are committed before publishing. An identical replay keeps its original timestamp and bytes.
    if (!existing || existing.missing !== header.missing || existing.reports !== observed) {
      const temporary = file + '.' + randomUUID() + '.tmp';
      try {
        const json = [header, ...players].map(row => JSON.stringify(row)).join('\n') + '\n';
        writeFileSync(temporary, gzipSync(json), { flag: 'wx' });
        renameSync(temporary, file);
      } finally { if (existsSync(temporary)) unlinkSync(temporary); }
    }
    db.exec('COMMIT');
    if (failure) throw failure;
    return { runDate, sourceDate: header.sourceDate, startedAt, finishedAt, fileName, bytes: statSync(file).size, players,
      stats: { target: tags.length, players: byTag.size, observed, unavailable, missing: header.missing } };
  } finally { db.close(); }
}
