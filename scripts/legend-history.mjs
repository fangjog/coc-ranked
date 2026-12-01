import { app, safeStorage } from 'electron';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSealer } from '../desktop/accounts.mjs';
import { fetchLegendLocations } from '../collector.mjs';
import { legendDayNumber } from '../insights.mjs';

// The desktop window can keep running. Only Electron's encrypted key material
// is needed in this headless profile; the saved token is read from SQLite.
const profile = resolve(process.env.COC_RANKED_USER_DATA || join(process.env.APPDATA, 'coc-ranked'));
const directory = join(profile, 'legend-history');
const mode = process.argv.includes('--baseline') ? 'baseline' : process.argv.includes('--publish-only') ? 'publisher'
  : process.argv.includes('--rank-band') ? 'rank-band' : 'collector';
const runtime = resolve(process.env.LOCALAPPDATA || profile, 'coc-ranked-history-runner', mode);
mkdirSync(runtime, {recursive:true});
app.setPath('userData', runtime);
app.setPath('sessionData', runtime);
app.disableHardwareAcceleration();

function savedToken() {
  const db = new DatabaseSync(join(profile, 'coc-ranked.db'), { readOnly: true });
  try {
    const encrypted = db.prepare("SELECT value FROM settings WHERE key='developer_token'").get()?.value;
    if (!encrypted) throw new Error('请先在桌面端保存开发者 API 令牌。');
    return createSealer(safeStorage).open(encrypted);
  } finally {
    db.close();
  }
}

function log(event, fields = {}) {
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));
}

function removeFinishedCheckpoint(work, runDate) {
  for (const suffix of ['.sqlite', '.sqlite-wal', '.sqlite-shm']) {
    try { unlinkSync(join(work, runDate + suffix)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

async function publish() {
  const { publishPendingSamples } = await import('./publish-legend-history.mjs');
  await publishPendingSamples(directory, row => log('published', row));
}

async function main() {
  if (process.argv.includes('--publish-only')) {
    await app.whenReady();
    return publish();
  }
  const localState = JSON.parse(readFileSync(join(profile, 'Local State'), 'utf8'));
  if (localState.os_crypt) {
    const path = join(runtime, 'Local State');
    let state = {};
    try { state = JSON.parse(readFileSync(path, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (JSON.stringify(state.os_crypt) !== JSON.stringify(localState.os_crypt)) {
      writeFileSync(path, JSON.stringify({ ...state, os_crypt: localState.os_crypt }));
    }
  }
  await app.whenReady();
  const token = savedToken();
  if (process.argv.includes('--probe')) {
    const locations = await fetchLegendLocations({ token });
    log('probe', { regions: locations.length });
    return;
  }
  const work = join(directory, '.work');
  mkdirSync(work, { recursive: true });
  const baseline = process.argv.includes('--baseline');
  const guard = new DatabaseSync(join(work, mode + '-lock.sqlite'));
  try {
    guard.exec('BEGIN IMMEDIATE');
  } catch (error) {
    guard.close();
    if (error.errcode !== 5) throw error;
    log('already-running');
    return;
  }
  try {
    if (mode === 'rank-band') {
      const { collectRankBand } = await import('../legend-sample-rank-band.mjs');
      const sample = await collectRankBand({ token, directory, onProgress: progress => log('rank-band', progress) });
      log('rank-band-complete', { date: sample.date, players: sample.players.length, distinctRanks: sample.distinctRanks });
      if (process.argv.includes('--publish')) await publish();
      return;
    }
    const observationDay = legendDayNumber(Date.now());
    const leagueDate = day => new Date(day * 86_400_000).toISOString().slice(0, 10);
    const runDate = leagueDate(observationDay);
    const settledBattleDate = leagueDate(observationDay - 1);
    let lastLog = 0;
    const options = {
      token, outputDir: directory, runDate, target: 10_000, concurrency: 12,
      ...(!baseline && { settledBattleDate }),
      onProgress: (progress) => {
        if (Date.now() - lastLog < 15000) return;
        lastLog = Date.now();
        log('progress', progress);
      },
    };
    if (process.argv.includes('--seed')) {
      const { seedLegendSample } = await import('../legend-sample-collector.mjs');
      await seedLegendSample(options);
      log('seed-complete', { runDate });
      return;
    }
    const { saveLegendSample, listLegendSamples } = await import('../legend-sample-archive.mjs');
    if (baseline) {
      const hourMinute = new Date(Date.now() + 8 * 3600000).toISOString().slice(11, 16);
      if (hourMinute >= '13:30' && hourMinute < '14:00') {
        const { collectLegendBaseline } = await import('../legend-sample-baseline.mjs');
        const result = await collectLegendBaseline(options);
        log('baseline', { date: runDate, fileName: result.fileName, bytes: result.bytes, ...result.stats });
        if (!result.stats.missing) removeFinishedCheckpoint(work, runDate + '.baseline');
      } else {
        log('baseline-window-missed', { runDate });
      }
    } else {
      let result = (await listLegendSamples(directory)).find(s => s.date === runDate &&
        s.settledBattleDate === settledBattleDate && s.settledComplete && s.settledPlayers >= options.target);
      const repack = process.argv.includes('--repack');
      if (!result || repack) {
        const { collectLegendSample, readPartialLegendSample } = await import('../legend-sample-collector.mjs');
        log('start', { runDate, settledBattleDate, target: options.target });
        let sample;
        try {
          if (repack) {
            sample = readPartialLegendSample(options);
            if (!sample) throw new Error('没有可重新归档的采集断点。');
            if (!sample.locations?.length) sample.locations = await fetchLegendLocations({ token });
          } else {
            sample = await collectLegendSample(options);
          }
        } catch (error) {
          if (error.partialSample) {
            const partial = await saveLegendSample(directory, error.partialSample);
            log('partial', { date: partial.date, players: partial.players, battles: partial.battles });
            if (process.argv.includes('--publish')) await publish();
          }
          throw error;
        }
        result = await saveLegendSample(directory, sample);
      }
      log('archived', { date: result.date, settledBattleDate, settledComplete: result.settledComplete,
        settledPlayers: result.settledPlayers, players: result.players, reports: result.reports, battles: result.battles, bytes: result.bytes });
      if (!result.settledComplete || result.settledPlayers < options.target) {
        if (process.argv.includes('--publish')) await publish();
        throw new Error(`结算战报尚未达到目标（${result.settledPlayers ?? 0}/${options.target}），已保存采集断点。`);
      }
      removeFinishedCheckpoint(work, runDate + '.settled');
    }
    if (process.argv.includes('--publish')) await publish();
  } finally {
    guard.close();
  }
}

main().then(() => app.exit(0), (error) => {
  const message = String(error.message || error).replace(/[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[redacted]');
  console.error(message);
  app.exit(1);
});
