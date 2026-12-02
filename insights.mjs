// Group-level views shared by the app and the Excel export.

export const DEFENSE_TOP_N = 10;

const HERO_ORDER = [0, 1, 2, 4, 6, 7];

function finite(value) {
  return Number.isFinite(value) ? value : null;
}

function averageStarsTaken(row) {
  return Number.isFinite(row.defenseStars) && Number.isInteger(row.defenseCount) && row.defenseCount > 0
    ? row.defenseStars / row.defenseCount : null;
}

// Rank by defense trophies (high first); ties go to fewer stars taken per defense, then the official rank.
export function defenseRanks(standings = [], trophyMode) {
  if (trophyMode === "lost" || trophyMode === "mixed") return new Map();
  const ranked = standings.filter((row) => row?.playerTag && Number.isFinite(row.defenseTrophies));
  ranked.sort((a, b) => b.defenseTrophies - a.defenseTrophies
    || (averageStarsTaken(a) ?? Infinity) - (averageStarsTaken(b) ?? Infinity)
    || (finite(a.rank) ?? Infinity) - (finite(b.rank) ?? Infinity));
  return new Map(ranked.map((row, index) => [row.playerTag, index + 1]));
}

export function defenseAverageStars(row) {
  return averageStarsTaken(row);
}

export function myAttacksByOpponent(battleViews) {
  const byOpponent = new Map();
  for (const battle of battleViews?.attacks ?? []) {
    if (!battle?.opponentTag) continue;
    const list = byOpponent.get(battle.opponentTag) ?? [];
    list.push({
      stars: battle.stars,
      destruction: battle.destruction,
      trophies: finite(battle.trophyDelta) ?? finite(battle.trophies),
      timestamp: battle.battleTimestamp || battle.timestamp || "",
    });
    byOpponent.set(battle.opponentTag, list);
  }
  for (const list of byOpponent.values()) list.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  return byOpponent;
}

export function attackEquipmentIds(army) {
  const ids = new Set();
  for (const hero of army?.heroes ?? []) {
    for (const gear of hero?.equipment ?? []) {
      if (Number.isInteger(gear?.id)) ids.add(gear.id);
    }
  }
  return ids;
}

export function weekWinRate(standing) {
  const wins = standing?.attackWins;
  const losses = standing?.attackLosses;
  return Number.isInteger(wins) && Number.isInteger(losses) && wins + losses > 0 ? wins / (wins + losses) : null;
}

export function playerStrategyStats(attacks = []) {
  const groups = new Map();
  for (const attack of attacks) {
    if (!attack || typeof attack !== "object" || Array.isArray(attack)) continue;
    const label = typeof attack.strategy === "string" ? attack.strategy.trim() : "";
    const strategy = label && !/^(?:未分类|未识别(?:流派)?|未知|unknown|unclassified)$/i.test(label) ? label : null;
    const stats = groups.get(strategy) ?? {
      strategy, count: 0, scoredCount: 0, threeStarCount: 0, destructionCount: 0, destructionTotal: 0,
    };
    stats.count += 1;
    if (Number.isInteger(attack.stars) && attack.stars >= 0 && attack.stars <= 3) {
      stats.scoredCount += 1;
      stats.threeStarCount += Number(attack.stars === 3);
    }
    if (Number.isFinite(attack.destruction) && attack.destruction >= 0 && attack.destruction <= 100) {
      stats.destructionCount += 1;
      stats.destructionTotal += attack.destruction;
    }
    groups.set(strategy, stats);
  }
  return [...groups.values()].map(({ destructionTotal, ...stats }) => ({
    ...stats,
    threeStarRate: stats.scoredCount ? stats.threeStarCount / stats.scoredCount : null,
    averageDestruction: stats.destructionCount ? destructionTotal / stats.destructionCount : null,
  })).sort((a, b) => b.count - a.count
    || Number(a.strategy === null) - Number(b.strategy === null)
    || (a.strategy ?? "").localeCompare(b.strategy ?? "", "zh-CN"));
}

export function playerStrategySamples(attacks, strategy) {
  const battles = (attacks ?? []).filter(battle => typeof battle?.strategy === "string" && battle.strategy.trim() === strategy
    && Number.isInteger(battle.stars) && battle.stars >= 0 && battle.stars <= 3);
  const time = battle => Date.parse(battle.battleTimestamp || battle.timestamp) || 0;
  const destruction = battle => Number.isFinite(battle.destruction) && battle.destruction >= 0 && battle.destruction <= 100
    ? battle.destruction : -1;
  const recent = (a, b) => time(b) - time(a);
  return {
    triple: battles.filter(battle => battle.stars === 3).sort(recent)[0],
    near: battles.filter(battle => battle.stars < 3).sort((a, b) =>
      b.stars - a.stars || destruction(b) - destruction(a) || recent(a, b))[0],
  };
}

const leagueDayMs = 86_400_000;
const legendResetOffsetMs = 5 * 3_600_000;
const legendDailyLimit = 8;

export function legendDayNumber(epoch) {
  return Math.floor((epoch - legendResetOffsetMs) / leagueDayMs);
}

export function nextLegendDayStart(epoch) {
  return (legendDayNumber(epoch) + 1) * leagueDayMs + legendResetOffsetMs;
}

export function previousLegendDayStart(epoch) {
  return (legendDayNumber(epoch) - 1) * leagueDayMs + legendResetOffsetMs;
}

export function freshLegendSnapshot(capturedAt, now = Date.now()) {
  const epoch = typeof capturedAt === "number" ? capturedAt : Date.parse(capturedAt);
  return Number.isFinite(epoch) && epoch <= now && now - epoch < 10 * 60_000
    && legendDayNumber(epoch) === legendDayNumber(now);
}

function battleInstant(battle) {
  return Date.parse(battle.battleTimestamp || battle.timestamp);
}

function recentLegendDays(battles, epoch, firstDay) {
  const days = new Map();
  for (const battle of battles) {
    if (battle?.battleType !== "LEGEND") continue;
    const time = battleInstant(battle);
    const day = legendDayNumber(time);
    if (!Number.isFinite(day) || day < firstDay || time > epoch) continue;
    const rows = days.get(day) ?? [];
    rows.push(battle);
    days.set(day, rows);
  }
  return days;
}

function fullDayTrophies(rows, min, max) {
  if (rows?.length !== legendDailyLimit) return null;
  let total = 0;
  for (const { trophyDelta } of rows) {
    if (!Number.isInteger(trophyDelta) || trophyDelta < min || trophyDelta > max) return null;
    total += trophyDelta;
  }
  return total;
}

export function recordedCastleSpells(army) {
  for (const spells of [army?.clanCastleSpells, army?.reinforcementSpells]) {
    if (Array.isArray(spells)) {
      if (spells.length) return spells;
    } else if (spells && typeof spells === "object") {
      const units = Object.entries(spells).filter(([, count]) => Number.isSafeInteger(count) && count > 0)
        .map(([name, count]) => ({ name, count }));
      if (units.length) return units;
    }
  }
}

// Keep one observed lineup per player/style compact enough for the leaderboard workbook.
// Stable unit order makes deployments of the same army from different players compare equally.
function lineupSample(army) {
  function unit(item) {
    const name = item.displayName || item.name;
    return { ...(Number.isInteger(item.id) && { id: item.id }), ...(typeof name === "string" && { name }) };
  }
  const sample = {};
  const camps = {
    troops: army.troops, spells: army.spells, siegeMachines: army.siegeMachines,
    clanCastleTroops: army.clanCastleTroops ?? army.reinforcements,
    clanCastleSpells: recordedCastleSpells(army), clanCastleSiegeMachines: army.clanCastleSiegeMachines,
  };
  for (const [section, contents] of Object.entries(camps)) {
    const units = canonicalUnits(contents);
    if (units.length) sample[section] = units.map(item => ({ ...unit(item), count: item.count,
      ...(section === "troops" && Number.isFinite(item.housingSpace) && item.housingSpace > 0 && { housingSpace: item.housingSpace }) }));
  }
  if (!sample.troops?.length) return null;
  for (const section of ["pets", "equipment", "heroes"]) {
    const units = canonicalUnits(army[section]);
    if (units.length) sample[section] = units.map(item => {
      const entry = unit(item);
      if (section === "heroes") {
        if (item.pet) entry.pet = unit(item.pet);
        if (item.equipment?.length) entry.equipment = canonicalUnits(item.equipment).map(unit);
      }
      return entry;
    });
  }
  const json = JSON.stringify(sample);
  return json.length <= 32767 ? json : null;
}

export function legendPlayerMetrics(history, now = new Date()) {
  const epoch = now.getTime();
  const yesterday = legendDayNumber(epoch) - 1;
  const attacks = recentLegendDays(history?.attacks ?? [], epoch, yesterday);
  const defenses = recentLegendDays(history?.defenses ?? [], epoch, yesterday);
  const recentAttacks = [...attacks.values()].flatMap((rows) =>
    rows.toSorted((a, b) => battleInstant(b) - battleInstant(a)).slice(0, legendDailyLimit));
  const strategies = playerStrategyStats(recentAttacks);
  const named = strategies.filter(({ strategy }) => strategy && strategy !== "其他");
  const latestLineups = new Map();
  for (const hit of recentAttacks) {
    if (!hit.army?.troops?.length || !Number.isInteger(hit.stars) || hit.stars < 0 || hit.stars > 3) continue;
    const name = typeof hit.strategy === "string" ? hit.strategy.trim() : "";
    const previous = latestLineups.get(name);
    if (!previous || battleInstant(hit) > battleInstant(previous)) latestLineups.set(name, hit);
  }
  const common = named[0];
  const attackCount = strategies.reduce((sum, item) => sum + item.scoredCount, 0);
  const threeStarCount = strategies.reduce((sum, item) => sum + item.threeStarCount, 0);

  let attackTotal = 0;
  let attackDays = 0;
  let defenseTotal = 0;
  let defenseDays = 0;
  let net = 0;
  let completedDays = 0;
  for (let day = yesterday; day <= yesterday + 1; day++) {
    const gained = fullDayTrophies(attacks.get(day), 0, 40);
    const lost = fullDayTrophies(defenses.get(day), -40, 0);
    if (gained !== null) {
      attackTotal += gained;
      attackDays++;
    }
    if (lost !== null) {
      defenseTotal += lost;
      defenseDays++;
    }
    if (gained !== null && lost !== null) {
      net += gained + lost;
      completedDays++;
    }
  }

  return {
    strategy: common?.strategy ?? null,
    ...(!common && { strategyStatus: !recentAttacks.length ? 'no-attacks'
      : recentAttacks.some(attack => attack.army?.troops?.length) ? 'unrecognized' : 'no-army' }),
    strategyCount: common?.count ?? 0,
    strategies: named.map(({ strategy, count, scoredCount, threeStarCount }) => {
      const sample = latestLineups.get(strategy);
      const sampleArmy = sample && lineupSample(sample.army);
      return { strategy, count, scoredCount, threeStarCount, ...(sampleArmy && { sampleArmy }) };
    }),
    attackCount,
    threeStarRate: attackCount ? threeStarCount / attackCount : null,
    averageDailyAttack: attackDays ? attackTotal / attackDays : null,
    attackDays,
    averageDailyDefense: defenseDays ? defenseTotal / defenseDays : null,
    defenseDays,
    averageDailyNet: completedDays ? net / completedDays : null,
    completedDays,
  };
}

export function legendDailyTrophyAverages(rows, metricsByTag) {
  let attackTotal = 0, attackDays = 0;
  let defenseTotal = 0, defenseDays = 0;
  for (const { playerTag } of rows) {
    const m = metricsByTag.get(playerTag);
    if (m?.attackDays > 0 && Number.isFinite(m.averageDailyAttack)) {
      attackTotal += m.averageDailyAttack * m.attackDays;
      attackDays += m.attackDays;
    }
    if (m?.defenseDays > 0 && Number.isFinite(m.averageDailyDefense)) {
      defenseTotal += m.averageDailyDefense * m.defenseDays;
      defenseDays += m.defenseDays;
    }
  }
  return {
    averageDailyAttack: attackDays ? attackTotal / attackDays : null, attackDays,
    averageDailyDefense: defenseDays ? defenseTotal / defenseDays : null, defenseDays,
  };
}

export function compareRows(a, b, key, ascending) {
  const first = a[key];
  const second = b[key];
  if (typeof first === "string" && typeof second === "string" && first && second) {
    return ascending ? first.localeCompare(second, "zh-CN") : second.localeCompare(first, "zh-CN");
  }
  if (typeof first === "string" && first) return -1;
  if (typeof second === "string" && second) return 1;
  if (!Number.isFinite(first)) return Number.isFinite(second) ? 1 : 0;
  if (!Number.isFinite(second)) return -1;
  return ascending ? first - second : second - first;
}

const legendMetricColumns = new Set(["strategy", "threeStarRate", "averageDailyAttack", "averageDailyNet"]);

export function sortLegendPlayers(rows, metricsByTag, key = "rank", direction = "asc") {
  const values = legendMetricColumns.has(key) ? (row) => metricsByTag.get(row.playerTag) ?? {} : (row) => row;
  return rows.toSorted((a, b) => compareRows(values(a), values(b), key, direction === "asc")
    || a.rank - b.rank || a.playerTag.localeCompare(b.playerTag));
}

function compareStrategyResults(a, b) {
  return b.threeStarRate - a.threeStarRate || b.scoredCount - a.scoredCount;
}

function compareStrategyPlayers(a, b) {
  return compareStrategyResults(a, b) || a.rank - b.rank || a.playerTag.localeCompare(b.playerTag);
}

export function legendStrategyLeaderboard(rows, metricsByTag, { includeHighestRatePlayers = false } = {}) {
  const groups = new Map();
  for (const { playerTag, playerName, rank } of rows) {
    for (const { strategy, scoredCount, threeStarCount, sampleArmy } of metricsByTag.get(playerTag)?.strategies ?? []) {
      if (!(scoredCount > 0)) continue;
      let group = groups.get(strategy);
      if (!group) {
        group = { strategy, scoredCount: 0, threeStarCount: 0, playerCount: 0, topPlayers: [], lineups: [] };
        if (includeHighestRatePlayers) group.highestRatePlayers = [];
        groups.set(strategy, group);
      }
      group.scoredCount += scoredCount;
      group.threeStarCount += threeStarCount;
      group.playerCount++;
      const player = { playerTag, playerName, rank, scoredCount, threeStarCount, threeStarRate: threeStarCount / scoredCount };
      const leaders = group.topPlayers;
      if (includeHighestRatePlayers) {
        const best = leaders[0];
        const difference = best ? threeStarCount * best.scoredCount - best.threeStarCount * scoredCount : 1;
        if (difference > 0) group.highestRatePlayers.length = 0;
        if (difference >= 0) group.highestRatePlayers.push(player);
      }
      const position = leaders.findIndex(other => compareStrategyPlayers(player, other) < 0);
      if (position >= 0) {
        leaders.splice(position, 0, player);
        if (leaders.length > 3) leaders.pop();
      } else if (leaders.length < 3) leaders.push(player);
      // Keep actual samples from the highest ranked sources, independent of arrival order.
      const samples = group.lineups;
      if (sampleArmy && (samples.length < 3 || rank <= samples[2].rank)) {
        const prior = samples.findIndex(s => s.sampleArmy === sampleArmy);
        if (prior >= 0 && (rank > samples[prior].rank || (rank === samples[prior].rank && playerTag >= samples[prior].playerTag))) continue;
        if (prior >= 0) samples.splice(prior, 1);
        samples.push({ sampleArmy, playerTag, playerName, rank });
        samples.sort((a, b) => a.rank - b.rank || a.playerTag.localeCompare(b.playerTag));
        if (samples.length > 3) samples.pop();
      }
    }
  }
  if (includeHighestRatePlayers) {
    for (const group of groups.values()) group.highestRatePlayers.sort(compareStrategyPlayers);
  }
  return [...groups.values()].map(group => ({
    ...group,
    lineups: group.lineups.map(({ sampleArmy, ...source }) => ({ ...source, army: JSON.parse(sampleArmy) })),
    threeStarRate: group.threeStarCount / group.scoredCount,
  })).sort((a, b) => compareStrategyResults(a, b) || a.strategy.localeCompare(b.strategy, "zh-CN"));
}

function carriedTotal(item) {
  return item.players.reduce((sum, player) => sum + player.carried, 0);
}

function heroOrder(id) {
  const index = HERO_ORDER.indexOf(id);
  return index === -1 ? HERO_ORDER.length : index;
}

export const MAX_FILTER_HEROES = 4;
export const MAX_GEAR_PER_HERO = 2;

// Per-player results over a set of attacks, joined with the official weekly win/loss counts.
export function playerStats(attacks = [], standings = []) {
  const standingByTag = new Map(standings.map((row) => [row.playerTag, row]));
  const players = new Map();
  for (const attack of attacks) {
    if (!attack?.playerTag) continue;
    const player = players.get(attack.playerTag) ?? {
      playerTag: attack.playerTag,
      playerName: attack.playerName || standingByTag.get(attack.playerTag)?.playerName || "",
      carried: 0, threeStars: 0, starTotal: 0, starCount: 0, destructionTotal: 0, destructionCount: 0,
      attackIds: [],
    };
    player.carried += 1;
    player.attackIds.push(attack.id);
    if (Number.isInteger(attack.stars)) {
      player.starCount += 1;
      player.starTotal += attack.stars;
      player.threeStars += Number(attack.stars === 3);
    }
    if (Number.isFinite(attack.destruction)) {
      player.destructionCount += 1;
      player.destructionTotal += attack.destruction;
    }
    players.set(attack.playerTag, player);
  }
  return [...players.values()].map(({ starTotal, starCount, destructionTotal, destructionCount, ...player }) => {
    const standing = standingByTag.get(player.playerTag);
    return {
      ...player,
      scored: starCount,
      threeStarRate: starCount ? player.threeStars / starCount : null,
      averageStars: starCount ? starTotal / starCount : null,
      averageDestruction: destructionCount ? destructionTotal / destructionCount : null,
      attackWins: standing?.attackWins ?? null,
      attackLosses: standing?.attackLosses ?? null,
      weekWinRate: weekWinRate(standing),
    };
  }).sort((a, b) => b.carried - a.carried || (b.threeStarRate ?? -1) - (a.threeStarRate ?? -1)
    || a.playerTag.localeCompare(b.playerTag));
}

// Equipment carried in this week's group attacks, grouped under the hero that wore it.
export function equipmentUsage(attacks = [], standings = []) {
  const items = new Map();
  for (const attack of attacks) {
    if (!attack?.playerTag) continue;
    for (const hero of attack.army?.heroes ?? []) {
      for (const gear of hero?.equipment ?? []) {
        if (!Number.isInteger(gear?.id)) continue;
        const item = items.get(gear.id) ?? {
          id: gear.id,
          name: gear.displayName || gear.name || `装备 #${gear.id}`,
          heroId: Number.isInteger(hero.id) ? hero.id : null,
          heroName: hero.displayName || hero.name || "",
          attacks: [],
        };
        if (item.attacks.at(-1) !== attack) item.attacks.push(attack);
        items.set(gear.id, item);
      }
    }
  }

  return [...items.values()].map(({ attacks: carried, ...item }) => ({
    ...item, players: playerStats(carried, standings),
  })).sort((a, b) => heroOrder(a.heroId) - heroOrder(b.heroId)
    || b.players.length - a.players.length || carriedTotal(b) - carriedTotal(a)
    || a.name.localeCompare(b.name, "zh-CN"));
}

// Equipment grouped by hero, in hero order, for the filter picker.
export function equipmentByHero(usage) {
  const heroes = [];
  for (const item of usage) {
    const last = heroes.at(-1);
    if (last && last.heroId === item.heroId) last.items.push(item);
    else heroes.push({ heroId: item.heroId, heroName: item.heroName || "其他英雄", items: [item] });
  }
  return heroes;
}

// Attacks that carried every selected equipment (all at once, in the same attack).
export function attacksWithEquipment(attacks = [], ids = []) {
  if (!ids.length) return [];
  return attacks.filter((attack) => {
    const carried = attackEquipmentIds(attack?.army);
    return ids.every((id) => carried.has(id));
  });
}

// Merge repeated units and sort by id, so the order units were deployed in does not matter.
function canonicalUnits(units) {
  const merged = new Map();
  for (const unit of Array.isArray(units) ? units : []) {
    const key = unit?.id ?? unit?.name;
    if (key == null) continue;
    const count = unit.count ?? 1;
    const existing = merged.get(key);
    merged.set(key, existing ? { ...existing, count: existing.count + count } : { ...unit, count });
  }
  return [...merged.values()].sort((a, b) => (a.id ?? Infinity) - (b.id ?? Infinity)
    || String(a.name).localeCompare(String(b.name)));
}

// Group by camp and castle composition, showing the newest hero loadout in each group.
export function armySets(attacks = []) {
  const sets = new Map();
  for (const attack of attacks) {
    const army = attack?.army;
    if (!army?.troops?.length) continue;
    const units = {
      troops: canonicalUnits(army.troops),
      spells: canonicalUnits(army.spells),
      siegeMachines: canonicalUnits(army.siegeMachines),
      clanCastleTroops: canonicalUnits(army.clanCastleTroops ?? army.reinforcements),
      clanCastleSpells: canonicalUnits(recordedCastleSpells(army)),
      clanCastleSiegeMachines: canonicalUnits(army.clanCastleSiegeMachines),
    };
    const key = JSON.stringify(Object.values(units).map((items) => items.map(({ id, name, count }) => [id ?? name, count])));
    const set = sets.get(key) ?? {
      key,
      count: 0, threeStars: 0, starTotal: 0, starCount: 0, destructionTotal: 0, destructionCount: 0,
    };
    const time = finite(Date.parse(attack.battleTimestamp || attack.timestamp)) ?? -Infinity;
    if (!set.army || time > set.time) {
      set.time = time;
      set.army = {
        ...army,
        ...units,
        heroes: [...(army.heroes ?? [])].sort((a, b) => (a.id ?? 0) - (b.id ?? 0)),
      };
    }
    set.count += 1;
    if (Number.isInteger(attack.stars)) {
      set.starCount += 1;
      set.starTotal += attack.stars;
      set.threeStars += Number(attack.stars === 3);
    }
    if (Number.isFinite(attack.destruction)) {
      set.destructionCount += 1;
      set.destructionTotal += attack.destruction;
    }
    sets.set(key, set);
  }
  return [...sets.values()].map(({ time, starTotal, starCount, destructionTotal, destructionCount, ...set }) => ({
    ...set,
    averageStars: starCount ? starTotal / starCount : null,
    averageDestruction: destructionCount ? destructionTotal / destructionCount : null,
  })).sort((a, b) => b.count - a.count || (b.averageStars ?? -1) - (a.averageStars ?? -1));
}
