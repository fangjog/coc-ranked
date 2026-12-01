// The defender's official observation is normally logged before the attacker's.
// This allowance covers the preparation and attack time only in that direction.
export const legendMirrorWindowMs = 5 * 60_000;

function merge(left, right) {
  const primary = left.attackObserved ? left : right;
  const other = primary === left ? right : left;
  const attackTimestamp = primary.attackTimestamp ?? other.attackTimestamp;
  const defenseTimestamp = primary.defenseTimestamp ?? other.defenseTimestamp;
  const attackTrophies = primary.attackTrophies ?? other.attackTrophies ?? null;
  const defenseTrophies = primary.defenseTrophies ?? other.defenseTrophies ?? null;
  return {
    ...primary, timestamp: attackTimestamp ?? defenseTimestamp,
    attackTimestamp, defenseTimestamp, attackObserved: !!attackTimestamp, defenseObserved: !!defenseTimestamp,
    attackTrophies, defenseTrophies, trophies: attackTrophies ?? (defenseTrophies == null ? null : -defenseTrophies),
    strategy: primary.strategy ?? other.strategy ?? null, armyShareCode: primary.armyShareCode || other.armyShareCode || null,
  };
}

function reconcileGroup(group) {
  // Completed pairs provide exact aliases when a later archive contains just one side.
  const aliases = new Map();
  const unique = new Set();
  for (const row of group) {
    const keys = [];
    if (row.attackTimestamp) keys.push('a' + row.attackTimestamp);
    if (row.defenseTimestamp) keys.push('d' + row.defenseTimestamp);
    const already = new Set(keys.map(key => aliases.get(key)).filter(Boolean));
    let merged = row;
    for (const other of already) {
      merged = merge(merged, other);
      unique.delete(other);
    }
    if (merged.attackTimestamp) aliases.set('a' + merged.attackTimestamp, merged);
    if (merged.defenseTimestamp) aliases.set('d' + merged.defenseTimestamp, merged);
    unique.add(merged);
  }

  const attacks = [], defenses = [];
  for (const row of unique) {
    if (row.attackTimestamp && !row.defenseTimestamp) attacks.push(row);
    if (row.defenseTimestamp && !row.attackTimestamp) defenses.push(row);
  }
  const byAttack = new Map(), byDefense = new Map();
  for (const attack of attacks) for (const defense of defenses) {
    const lag = Date.parse(attack.attackTimestamp) - Date.parse(defense.defenseTimestamp);
    if (!(lag >= 0 && lag <= legendMirrorWindowMs)) continue;
    if (attack.armyShareCode && defense.armyShareCode && attack.armyShareCode !== defense.armyShareCode) continue;
    byAttack.set(attack, byAttack.has(attack) ? null : defense);
    byDefense.set(defense, byDefense.has(defense) ? null : attack);
  }
  for (const [attack, defense] of byAttack) {
    if (!defense || byDefense.get(defense) !== attack) continue;
    unique.delete(attack);
    unique.delete(defense);
    unique.add(merge(attack, defense));
  }
  return unique;
}

export function reconcileLegendObservations(rows) {
  const groups = new Map(), result = [];
  for (const row of rows) {
    const prepared = { ...row,
      attackTimestamp: row.attackObserved ? row.attackTimestamp ?? row.timestamp : null,
      defenseTimestamp: row.defenseObserved ? row.defenseTimestamp ?? row.timestamp : null };
    if (row.stars == null || row.destruction == null) {
      result.push(prepared);
      continue;
    }
    const key = [row.attackerTag, row.defenderTag, row.stars, row.destruction].join('|');
    const group = groups.get(key);
    if (group) group.push(prepared);
    else groups.set(key, [prepared]);
  }
  for (const group of groups.values()) {
    if (group.length === 1) result.push(group[0]);
    else for (const row of reconcileGroup(group)) result.push(row);
  }
  return result;
}
