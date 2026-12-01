import { listLegendSamples, readLegendPlayerDay } from './legend-sample-archive.mjs';

const dayMs = 86_400_000;

function comparison(current, date, previous) {
  if (current == null || !previous) return { previousDate: null, intervalDays: null, change: null, daily: null };
  const intervalDays = (Date.parse(date) - Date.parse(previous.date)) / dayMs;
  const change = current - previous.trophies;
  return { previousDate: previous.date, intervalDays, change, daily: intervalDays === 1 ? change : null };
}

export async function queryLegendSampleTrend(directory, { tag: input, to = '', limit = 30 } = {}) {
  const tag = String(input ?? '').trim().toUpperCase().replace(/^#/, '');
  if (!/^[A-Z0-9]{2,20}$/.test(tag)) throw new Error('玩家标签无效。');
  if (to && (!/^\d{4}-\d{2}-\d{2}$/.test(to) || !Number.isFinite(Date.parse(to))
      || new Date(to).toISOString().slice(0, 10) !== to)) throw new Error('走势截止日期无效。');
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('走势天数应为正整数。');
  const summaries = await listLegendSamples(directory);
  const archived = new Set();
  for (const entry of summaries) {
    if (entry.hasBaseline || entry.players > 0) archived.add(entry.date);
    if (entry.earliestObservationDate) archived.add(entry.earliestObservationDate);
    if (entry.latestObservationDate) archived.add(entry.latestObservationDate);
  }
  const dates = [...archived].filter(date => !to || date <= to).sort().slice(-Math.min(limit, 30));
  const playerTag = '#' + tag;
  const days = [];
  let lastSample, lastBaseline;
  for (const date of dates) {
    const { sample, baseline } = await readLegendPlayerDay(directory, date, playerTag, summaries);
    const trophies = sample?.trophies ?? null;
    const baselineTrophies = baseline?.trophies ?? null;
    const diff = comparison(trophies, date, lastSample);
    const baseDiff = comparison(baselineTrophies, date, lastBaseline);
    days.push({
      date, trophies, globalRank: sample?.globalRank ?? null, observedAt: sample?.observedAt ?? null,
      delta: diff.daily, previousDate: diff.previousDate, intervalDays: diff.intervalDays, changeSincePrevious: diff.change,
      baselineTrophies, baselineGlobalRank: baseline?.globalRank ?? null, baselineObservedAt: baseline?.observedAt ?? null,
      baselineDelta: baseDiff.daily, baselinePreviousDate: baseDiff.previousDate,
      baselineIntervalDays: baseDiff.intervalDays, baselineChangeSincePrevious: baseDiff.change,
    });
    if (trophies !== null) lastSample = {date, trophies};
    if (baselineTrophies !== null) lastBaseline = {date, trophies: baselineTrophies};
  }
  return { tag: playerTag, days };
}
