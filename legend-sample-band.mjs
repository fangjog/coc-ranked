import { decodeArmyShareCode } from './collector.mjs';
import { legendStrategyLeaderboard } from './insights.mjs';

let cached;

function within(value, low, high) {
  return (low == null || (value != null && value >= low)) && (high == null || (value != null && value <= high));
}

function collectBand(db, roster, {from,to,historyPeriod}, bounds, rankType, direction) {
  const [minTrophies,maxTrophies,minRank,maxRank] = bounds;
  const all = new Map(roster.rows.map(p => [p.tag,p]));
  const selected = new Map(), metrics = new Map();
  for (const p of roster.rows) {
    const rank = rankType === 'global' ? p.globalRank : p.sampleRank;
    if (rankType === 'global' && rank == null) continue;
    if (!within(p.trophies,minTrophies,maxTrophies) || !within(rank,minRank,maxRank)) continue;
    selected.set(p.tag,{ ...p, attacks:0, defenses:0, threeStars:0, attackScored:0, defenseScored:0,
      defenseThreeStars:0, commonStrategy:null, commonCount:0, attackRate:null, defenseRate:null,
      ...(historyPeriod && { attackTrophies:null, perfectDay:false }) });
    metrics.set(p.tag,{strategies:[]});
  }
  let battles=0, identified=0, identifiedScored=0, scored=0, threeStars=0, hasRecordedBattles=false;
  let attackDays = 0, defenseDays = 0, attackTotal = 0, defenseTotal = 0;
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM selectedTags');
    const insert = db.prepare('INSERT INTO selectedTags VALUES(?)');
    for (const tag of selected.keys()) insert.run(tag);
    if (from && to && selected.size) {
      const cohortWindow = `FROM sideStats s JOIN selectedTags cohort ON cohort.tag=s.tag
        ${historyPeriod ? 'JOIN historyMembers h ON h.tag=s.tag AND h.day=s.day' : ''}
        WHERE s.day BETWEEN ? AND ?`;
      const stats = db.prepare(`SELECT s.direction,s.tag,s.strategy,sum(s.n) n,sum(s.scored) scored,sum(s.threeStars) stars
        ${cohortWindow} GROUP BY s.direction,s.tag,s.strategy`);
      for (const r of stats.iterate(from,to)) {
        hasRecordedBattles = true;
        const player = selected.get(r.tag);
        if (r.direction === 'attack') {
          player.attacks += r.n;
          player.threeStars += r.stars;
          player.attackScored += r.scored;
          if (r.strategy && (r.n > player.commonCount || (r.n === player.commonCount && r.strategy < player.commonStrategy))) {
            player.commonStrategy = r.strategy;
            player.commonCount = r.n;
          }
        } else {
          player.defenses += r.n;
          player.defenseThreeStars += r.stars;
          player.defenseScored += r.scored;
        }
        if (r.direction !== direction) continue;
        battles += r.n;
        scored += r.scored;
        threeStars += r.stars;
        if (r.strategy) {
          identified += r.n;
          identifiedScored += r.scored;
          metrics.get(r.tag).strategies.push({ strategy:r.strategy, scoredCount:r.scored, threeStarCount:r.stars });
        }
      }
      const cups = db.prepare(`WITH daily AS (
        SELECT s.direction, s.tag, s.day, sum(s.n) AS battles,
          CASE WHEN sum(s.trophyCount) = sum(s.n) THEN sum(s.trophySum) END AS trophies
        ${cohortWindow} GROUP BY s.direction,s.tag,s.day
      )
      SELECT direction, count(trophies) FILTER (WHERE battles=8) AS fullDays,
        sum(trophies) FILTER (WHERE battles=8) AS fullDayTrophies
        ${historyPeriod ? ', tag, CASE WHEN count(trophies)=count(*) THEN sum(trophies) END AS periodTrophies' : ''}
      FROM daily GROUP BY direction ${historyPeriod ? ', tag' : ''}`);
      for (const row of cups.iterate(from,to)) {
        if (row.direction === 'attack') {
          attackDays += row.fullDays;
          attackTotal += row.fullDayTrophies ?? 0;
          if (historyPeriod) {
            const player = selected.get(row.tag);
            player.attackTrophies = row.periodTrophies;
            player.perfectDay = from === to && row.fullDayTrophies === 320;
          }
        } else {
          defenseDays += row.fullDays;
          defenseTotal += row.fullDayTrophies ?? 0;
        }
      }
    }
    for (const p of selected.values()) {
      p.attackRate = p.attackScored ? p.threeStars/p.attackScored : null;
      p.defenseRate = p.defenseScored ? p.defenseThreeStars/p.defenseScored : null;
    }
    const leaderboard = [...selected.values()].map(p => ({playerTag:p.tag,playerName:p.name || p.tag,rank:p.sampleRank}));
    const strategies = legendStrategyLeaderboard(leaderboard,metrics,{includeHighestRatePlayers:direction === 'attack'})
      .sort((a,b) => b.scoredCount-a.scoredCount || a.strategy.localeCompare(b.strategy,'zh-CN'));
    if (strategies.length) {
      const charts = new Map(strategies.map(g => [g.strategy,g]));
      const field = direction === 'defense' ? 'defenderTag' : 'attackerTag';
      const samples = db.prepare(`SELECT strategy,attackerTag,defenderTag,armyShareCode FROM battles
        JOIN selectedTags ON selectedTags.tag=battles.${field}
        ${historyPeriod ? 'JOIN historyMembers h ON h.tag=battles.' + field + ' AND h.day=battles.day' : ''}
        WHERE battles.day BETWEEN ? AND ?
          AND stars IS NOT NULL AND strategy IS NOT NULL AND armyShareCode IS NOT NULL ORDER BY timestamp DESC,attackerTag,defenderTag`);
      const seen = new Map(), complete = new Set();
      for (const hit of samples.iterate(from,to)) {
        const g = charts.get(hit.strategy);
        if (!g || complete.has(g.strategy)) continue;
        if (!seen.has(g.strategy)) seen.set(g.strategy,new Set());
        const codes = seen.get(g.strategy);
        if (codes.has(hit.armyShareCode) || g.lineups.some(sample => sample.playerTag === hit.attackerTag)) continue;
        codes.add(hit.armyShareCode);
        const army = decodeArmyShareCode(hit.armyShareCode);
        if (!army) continue;
        const p = all.get(hit.attackerTag);
        g.lineups.push({playerTag:hit.attackerTag,playerName:p?.name || hit.attackerTag,rank:p?.sampleRank ?? null,
          defenderTag:hit.defenderTag, army});
        if (g.lineups.length === 3) complete.add(g.strategy);
        if (complete.size === charts.size) break;
      }
    }
    return {all,selected,metrics,strategies,battles,identified,identifiedScored,scored,threeStars,hasRecordedBattles,
      averageDailyAttack:attackDays ? attackTotal / attackDays : null, attackDays,
      averageDailyDefense:defenseDays ? defenseTotal / defenseDays : null, defenseDays};
  } finally { db.exec('ROLLBACK'); }
}

export function bandResult(db, roster, context, input, bounds, exportAll) {
  const direction = input.direction || 'attack', rankType = input.rankType || 'sample';
  const sort = input.sort || (context.historyPeriod ? (direction === 'attack' ? 'attacks' : 'defenses') : 'rank');
  const order = input.order || (context.historyPeriod ? 'desc' : 'asc');
  const attackStrategy = input.strategy && direction === 'attack';
  const defenseStrategy = input.strategy && direction === 'defense';
  const key = {rank:'sampleRank',sampleRank:'sampleRank',globalRank:'globalRank',trophies:'trophies',
    attacks:attackStrategy ? 'strategyCount' : 'attacks', attackRate:attackStrategy ? 'strategyRate' : 'attackRate',
    defenses:defenseStrategy ? 'strategyCount' : 'defenses', defenseRate:defenseStrategy ? 'strategyRate' : 'defenseRate',
    strategyCount:'strategyCount', ...(context.historyPeriod && { attackTrophies:'attackTrophies' })}[sort];
  if (!key || !['attack','defense'].includes(direction) || !['asc','desc'].includes(order) || !['sample','global'].includes(rankType))
    throw new Error('不支持的杯段排序或攻防视角。');
  const denominator = {strategyRate:'strategyCount',
    ...(context.historyPeriod && {attackRate:'attackScored', defenseRate:'defenseScored'})}[key];
  const id = JSON.stringify([context.from,context.to,context.historyPeriod,bounds,rankType,direction]);
  if (cached?.db !== db || cached.roster !== roster || cached.id !== id)
    cached = {db,roster,id,band:collectBand(db,roster,context,bounds,rankType,direction)};
  const {all,selected,metrics, ...stats} = cached.band;
  const singleAttackDay = context.historyPeriod && direction === 'attack' && context.from === context.to;
  let perfectDayPlayers = singleAttackDay ? 0 : null;
  const rows = [];
  for (const p of selected.values()) {
    const strategy = input.strategy && metrics.get(p.tag).strategies.find(s => s.strategy === input.strategy);
    if (input.strategy && !strategy?.scoredCount) continue;
    if (singleAttackDay) {
      if (p.perfectDay) perfectDayPlayers++;
      else if (input.onlyPerfectDay === true) continue;
    }
    if (input.playerTag && p.tag !== input.playerTag) continue;
    rows.push({...p, strategyCount:strategy?.scoredCount ?? null, strategyThreeStars:strategy?.threeStarCount ?? null,
      strategyRate:strategy ? strategy.threeStarCount / strategy.scoredCount : null});
  }
  rows.sort((a,b) => {
    const av=a[key], bv=b[key];
    return Number(av==null)-Number(bv==null) || ((av ?? 0)-(bv ?? 0))*(order==='asc'?1:-1)
      || (denominator ? b[denominator]-a[denominator] : 0)
      || (a.sampleRank ?? Infinity)-(b.sampleRank ?? Infinity) || a.tag.localeCompare(b.tag);
  });
  const pageSize = [25,50,100,200].includes(Number(input.pageSize)) ? Number(input.pageSize) : 50;
  const page = Math.min(Math.max(1,Math.trunc(Number(input.page)) || 1),Math.max(1,Math.ceil(rows.length/pageSize)));
  const result = {...context,...stats,direction,strategy:input.strategy || null,samplePlayers:roster.rows.length,cohortPlayers:selected.size,total:rows.length,page,pageSize,
    perfectDayPlayers, rows:exportAll ? rows : rows.slice((page-1)*pageSize,page*pageSize)};
  if (input.playerTag) {
    result.battlesRows = [];
    if (rows.length && context.from && context.to) {
      const field = direction === 'defense' ? 'defenderTag' : 'attackerTag';
      const delta = direction === 'defense' ? 'defenseTrophies' : 'attackTrophies';
      const params = [input.playerTag,context.from,context.to];
      if (input.strategy) params.push(input.strategy);
      const detail = db.prepare(`SELECT attackerTag,defenderTag,timestamp,strategy,stars,destruction,${delta} delta,armyShareCode
        FROM battles ${context.historyPeriod ? 'JOIN historyMembers h ON h.tag=battles.' + field + ' AND h.day=battles.day' : ''}
        WHERE ${field}=? AND battles.day BETWEEN ? AND ? ${input.strategy?'AND strategy=? AND stars IS NOT NULL':''}
        ORDER BY timestamp DESC,attackerTag,defenderTag`);
      result.battlesRows = detail.all(...params).map(r => ({...r,attackerName:all.get(r.attackerTag)?.name || r.attackerTag,
        defenderName:all.get(r.defenderTag)?.name || r.defenderTag}));
    }
  }
  return result;
}
