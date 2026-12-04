import { decodeArmyShareCode } from './collector.mjs';
import { legendStrategyLeaderboard } from './insights.mjs';
import { matchesNetworkFilters } from './legend-sample-player-filters.mjs';

let cached;

function playerFilterValues(input) {
  if (!input) return null;
  const styles = Array.isArray(input.styles) ? [...new Set(input.styles.filter(s => typeof s === 'string' && s))].sort() : [];
  const rate = input.rate || '', net = input.net || '';
  const attack = Number(input.attack) || 0, sample = Number(input.sample) || 0;
  if (!styles.length && !rate && !net && !attack && !sample) return null;
  return {styles, rate, net, attack, sample, perStyle:input.perStyle === true};
}

function within(value, low, high) {
  return (low == null || (value != null && value >= low)) && (high == null || (value != null && value <= high));
}

function withSelectedTags(db, tags, read) {
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM selectedTags');
    const insert = db.prepare('INSERT INTO selectedTags VALUES(?)');
    for (const tag of tags) insert.run(tag);
    return read();
  } finally { db.exec('ROLLBACK'); }
}

// Read both directions once for the current roster and period. Moving a threshold
// or switching to incoming defenses can then reuse the same player metrics.
function readBandPlayers(db, roster, {from, to, historyPeriod}, bounds, rankType) {
  const [minTrophies,maxTrophies,minRank,maxRank] = bounds;
  const all = new Map(roster.rows.map(p => [p.tag,p]));
  const players = new Map();
  const styleCounts = new Map();
  let hasRecordedBattles = false;
  for (const p of roster.rows) {
    const rank = rankType === 'global' ? p.globalRank : p.sampleRank;
    if (rankType === 'global' && rank == null) continue;
    if (!within(p.trophies,minTrophies,maxTrophies) || !within(rank,minRank,maxRank)) continue;
    const row = { ...p, attacks:0, defenses:0, threeStars:0, attackScored:0, defenseScored:0,
      defenseThreeStars:0, commonStrategy:null, commonCount:0, attackRate:null, defenseRate:null,
      attackDays:0, defenseDays:0, completedDays:0, averageDailyAttack:null, averageDailyDefense:null, averageDailyNet:null,
      ...(historyPeriod && { attackTrophies:null, perfectDay:false }) };
    players.set(p.tag, { row, attack:[], defense:[], attackTotal:0, defenseTotal:0 });
  }
  if (from && to && players.size) withSelectedTags(db, players.keys(), () => {
    const cohortWindow = `FROM sideStats s JOIN selectedTags cohort ON cohort.tag=s.tag
      ${historyPeriod ? 'JOIN historyMembers h ON h.tag=s.tag AND h.day=s.day' : ''}
      WHERE s.day BETWEEN ? AND ?`;
    const stats = db.prepare(`SELECT s.direction,s.tag,s.strategy,sum(s.n) n,sum(s.scored) scored,sum(s.threeStars) stars
      ${cohortWindow} GROUP BY s.direction,s.tag,s.strategy`);
    for (const r of stats.iterate(from,to)) {
      hasRecordedBattles = true;
      const player = players.get(r.tag);
      const { row } = player;
      if (r.direction === 'attack') {
        row.attacks += r.n;
        row.threeStars += r.stars;
        row.attackScored += r.scored;
        if (r.strategy) {
          styleCounts.set(r.strategy, (styleCounts.get(r.strategy) ?? 0) + r.n);
          if (r.n > row.commonCount || (r.n === row.commonCount && r.strategy < row.commonStrategy)) {
            row.commonStrategy = r.strategy;
            row.commonCount = r.n;
          }
        }
      } else {
        row.defenses += r.n;
        row.defenseThreeStars += r.stars;
        row.defenseScored += r.scored;
      }
      if (r.strategy) player[r.direction].push({ strategy:r.strategy, count:r.n, scoredCount:r.scored, threeStarCount:r.stars });
    }
    // Pair attack and defense on the same player AND league day before averaging net trophies.
    const cups = db.prepare(`WITH sides AS (
      SELECT s.tag,s.day,s.direction,sum(s.n) battles,
        CASE WHEN sum(s.trophyCount)=sum(s.n) THEN sum(s.trophySum) END trophies
      ${cohortWindow} GROUP BY s.tag,s.day,s.direction
    ), days AS (
      SELECT tag,day,
        max(trophies) FILTER (WHERE direction='attack' AND battles=8) attack,
        max(trophies) FILTER (WHERE direction='defense' AND battles=8) defense,
        max(trophies) FILTER (WHERE direction='attack') recordedAttack,
        count(*) FILTER (WHERE direction='attack' AND trophies IS NULL) missingAttack
      FROM sides GROUP BY tag,day
    ) SELECT tag, count(attack) attackDays, sum(attack) attackTotal, count(defense) defenseDays, sum(defense) defenseTotal,
        count(attack + defense) completedDays, avg(attack + defense) averageDailyNet,
        CASE WHEN sum(missingAttack)=0 THEN sum(recordedAttack) END periodTrophies
      FROM days GROUP BY tag`);
    for (const cupsRow of cups.iterate(from,to)) {
      const player = players.get(cupsRow.tag);
      const { row } = player;
      row.attackDays = cupsRow.attackDays;
      row.defenseDays = cupsRow.defenseDays;
      player.attackTotal = cupsRow.attackTotal ?? 0;
      player.defenseTotal = cupsRow.defenseTotal ?? 0;
      row.averageDailyAttack = row.attackDays ? player.attackTotal / row.attackDays : null;
      row.averageDailyDefense = row.defenseDays ? player.defenseTotal / row.defenseDays : null;
      row.completedDays = cupsRow.completedDays;
      row.averageDailyNet = cupsRow.averageDailyNet;
      if (historyPeriod) {
        row.attackTrophies = cupsRow.periodTrophies;
        row.perfectDay = from === to && cupsRow.attackTotal === 320;
      }
    }
  });
  for (const { row } of players.values()) {
    row.attackRate = row.attackScored ? row.threeStars/row.attackScored : null;
    row.defenseRate = row.defenseScored ? row.defenseThreeStars/row.defenseScored : null;
  }
  const availableStyles = [...styleCounts].sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0],'zh-CN')).map(([name]) => name);
  return { all, players, availableStyles, hasRecordedBattles };
}

function addLineupSamples(db, all, selected, strategies, {from,to,historyPeriod}, direction) {
  if (!strategies.length) return;
  withSelectedTags(db, selected.keys(), () => {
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
  });
}

function collectBand(db, base, context, direction, filters) {
  const { all, players, availableStyles, hasRecordedBattles } = base;
  const selected = new Map(), metrics = new Map();
  let battles=0, identified=0, identifiedScored=0, scored=0, threeStars=0;
  let attackDays=0, defenseDays=0, attackTotal=0, defenseTotal=0;
  const offense = direction === 'attack';
  for (const player of players.values()) {
    const { row } = player;
    if (filters && !matchesNetworkFilters({ uses:player.attack, stats:{
      attackCount:row.attackScored, threeStarRate:row.attackRate, attackDays:row.attackDays, averageDailyAttack:row.averageDailyAttack,
      completedDays:row.completedDays, averageDailyNet:row.averageDailyNet,
    } }, filters)) continue;
    selected.set(row.tag, row);
    metrics.set(row.tag, {strategies:player[direction]});
    battles += offense ? row.attacks : row.defenses;
    scored += offense ? row.attackScored : row.defenseScored;
    threeStars += offense ? row.threeStars : row.defenseThreeStars;
    for (const style of player[direction]) {
      identified += style.count;
      identifiedScored += style.scoredCount;
    }
    attackDays += row.attackDays;
    defenseDays += row.defenseDays;
    attackTotal += player.attackTotal;
    defenseTotal += player.defenseTotal;
  }
  const leaderboard = [...selected.values()].map(p => ({playerTag:p.tag,playerName:p.name || p.tag,rank:p.sampleRank}));
  const strategies = legendStrategyLeaderboard(leaderboard,metrics,{includeHighestRatePlayers:offense})
    .sort((a,b) => b.scoredCount-a.scoredCount || a.strategy.localeCompare(b.strategy,'zh-CN'));
  addLineupSamples(db,all,selected,strategies,context,direction);
  return {all,selected,metrics,availableStyles,basePlayers:players.size,strategies,battles,identified,identifiedScored,scored,threeStars,hasRecordedBattles,
    averageDailyAttack:attackDays ? attackTotal / attackDays : null, attackDays,
    averageDailyDefense:defenseDays ? defenseTotal / defenseDays : null, defenseDays};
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
    strategyCount:'strategyCount', averageDailyAttack:'averageDailyAttack', averageDailyDefense:'averageDailyDefense',
    averageDailyNet:'averageDailyNet', ...(context.historyPeriod && { attackTrophies:'attackTrophies' })}[sort];
  if (!key || !['attack','defense'].includes(direction) || !['asc','desc'].includes(order) || !['sample','global'].includes(rankType))
    throw new Error('不支持的杯段排序或攻防视角。');
  const denominator = {strategyRate:'strategyCount',
    ...(context.historyPeriod && {attackRate:'attackScored', defenseRate:'defenseScored'})}[key];
  const filters = playerFilterValues(input.playerFilters);
  const id = JSON.stringify([context.from,context.to,context.historyPeriod,bounds,rankType]);
  if (cached?.db !== db || cached.roster !== roster || cached.id !== id)
    cached = {db,roster,id,base:readBandPlayers(db,roster,context,bounds,rankType)};
  const selectionId = JSON.stringify([direction,filters]);
  if (cached.selectionId !== selectionId) {
    cached.band = collectBand(db,cached.base,context,direction,filters);
    cached.selectionId = selectionId;
  }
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
