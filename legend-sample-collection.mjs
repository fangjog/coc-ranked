import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { legendDayNumber } from './insights.mjs';
import { readLegendDailySummary, saveLegendSample } from './legend-sample-archive.mjs';
import { collectLegendSample, readPartialLegendSample } from './legend-sample-collector.mjs';
import { fetchLegendLocations } from './collector.mjs';

const targetPlayers = 10_000;
const dayMs = 86_400_000;

function initialStatus(now, target) {
  const day = legendDayNumber(now);
  const leagueDate = n => new Date(n * dayMs).toISOString().slice(0, 10);
  return { state:'idle', phase:'starting', runDate:leagueDate(day), settledBattleDate:leagueDate(day-1),
    players:0, target, boards:0, totalBoards:0, battles:0 };
}

function acquire(file, wait = 0) {
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=' + wait + '; BEGIN IMMEDIATE');
    return db;
  } catch (e) {
    db.close();
    if (e.errcode !== 5) throw e;
    return null;
  }
}

function statusFile(directory) { return join(directory, '.work', 'settled-status.json'); }
function lockFile(directory) { return join(directory, '.work', 'collector-lock.sqlite'); }

function readStatus(directory, initial) {
  try {
    const {ownerPid, ...status} = JSON.parse(readFileSync(statusFile(directory), 'utf8'));
    if (status.runDate !== initial.runDate) return initial;
    if (status.state === 'running') {
      let alive = false;
      if (Number.isInteger(ownerPid) && ownerPid > 0) {
        try { process.kill(ownerPid, 0); alive = true; }
        catch (error) { if (error.code === 'EPERM') alive = true; else if (error.code !== 'ESRCH') throw error; }
      }
      if (!alive) return { ...status, state:'error', message:'上次采集已中断，点击继续采集。' };
    }
    return status;
  } catch (e) { if (e.code !== 'ENOENT') throw e; return initial; }
}

function completeStatus(initial, summary) {
  if (!summary?.settledComplete || summary.settledBattleDate !== initial.settledBattleDate || summary.settledPlayers < initial.target) return null;
  // A settled pass can merge into an older, rolling package for the same date.
  // Its package-wide total only describes this league day if every battle fits.
  const day = initial.settledBattleDate;
  const battles = !summary.battles || (summary.earliestBattleDate === day && summary.latestBattleDate === day) ? summary.battles : null;
  return { ...initial, state:'complete', phase:'done', players:summary.settledPlayers, battles,
    boards:summary.collection?.boards ?? 0, totalBoards:summary.collection?.totalBoards ?? 0,
    updatedAt:summary.finishedAt, runId:initial.runId || summary.finishedAt };
}

export async function getLegendCollectionStatus(directory, {clock = Date.now, target = targetPlayers} = {}) {
  const initial = initialStatus(clock(), target);
  const status = readStatus(directory, initial);
  if (status.state === 'running') return status;
  // Only read the header for the current observation day. This also recognises
  // packages written by older installations and archives downloaded from GitHub.
  const summary = await readLegendDailySummary(directory, initial.runDate);
  const done = completeStatus(initial, summary);
  if (done) return done;
  return status.state === 'complete' ? initial : status;
}

function safeError(error, token) {
  let message = String(error?.message || '采集失败，请重试。');
  if (token) message = message.replaceAll(token, '[redacted]');
  return message.replace(/[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[redacted]');
}

export function removeFinishedCheckpoint(work, runDate) {
  for (const suffix of ['.sqlite', '.sqlite-wal', '.sqlite-shm']) {
    try { unlinkSync(join(work, runDate + suffix)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

// The scheduler and every open application share this job, lock and checkpoint.
export async function runLegendCollection({directory, getToken, onStatus, repack = false,
  clock = Date.now, target = targetPlayers, collect = collectLegendSample}) {
  const initial = initialStatus(clock(), target);
  const work = join(directory, '.work');
  mkdirSync(work, {recursive:true});
  const guard = acquire(lockFile(directory), 150);
  if (!guard) {
    const attached = { ...readStatus(directory, initial), state:'running' };
    onStatus?.(attached);
    return { attached:true, status:attached };
  }
  let status = { ...initial, state:'running', runId:randomUUID() };
  let token, lastUpdate = 0;
  function update(patch) {
    status = { ...status, ...patch, updatedAt:new Date(clock()).toISOString() };
    const file = statusFile(directory);
    writeFileSync(file + '.tmp', JSON.stringify({...status, ownerPid:process.pid}));
    renameSync(file + '.tmp', file);
    onStatus?.(status);
  }
  try {
    let summary = await readLegendDailySummary(directory, initial.runDate);
    const done = completeStatus(initial, summary);
    if (!repack && done) {
      update(done);
      return { status, summary };
    }
    update({});
    token = await getToken();
    if (!token) throw new Error('请先保存 Supercell 开发者 API 令牌。');
    const options = { outputDir:directory, token, target, clock, concurrency:12,
      runDate:initial.runDate, settledBattleDate:initial.settledBattleDate,
      onProgress(progress) {
        const now = clock();
        if (now-lastUpdate < 1000 && status.phase === progress.phase && progress.players !== target) return;
        lastUpdate = now;
        const { phase, players = 0, battles = 0, boards = 0, totalBoards = 0 } = progress;
        update({ phase, players, battles, boards, totalBoards });
      } };
    let sample;
    try {
      if (repack) {
        sample = readPartialLegendSample(options);
        if (!sample) throw new Error('没有可重新归档的采集断点。');
        if (!sample.locations?.length) sample.locations = await fetchLegendLocations({token});
      } else sample = await collect(options);
    } catch (error) {
      if (error.partialSample) {
        const partial = await saveLegendSample(directory, error.partialSample);
        update({ players:partial.settledPlayers ?? status.players, battles:partial.battles });
      }
      throw error;
    }
    update({phase:'saving', players:sample.players.length, battles:sample.battles.length});
    summary = await saveLegendSample(directory, sample);
    const complete = completeStatus(status, summary);
    if (!complete) throw new Error('结算战报尚未达到目标（' + (summary.settledPlayers ?? 0) + '/' + target + '），已保存采集断点。');
    removeFinishedCheckpoint(work, initial.runDate + '.settled');
    update(complete);
    return { status, summary };
  } catch (error) {
    const message = safeError(error, token);
    update({state:'error', message});
    throw new Error(message);
  } finally { guard.close(); }
}
