import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileLegendObservations } from '../legend-sample-battles.mjs';

const instant = min => new Date(Date.UTC(2026, 11, 1, 5) + min * 60_000).toISOString();
function hit(attack, min, fields = {}) {
  return {
    timestamp: instant(min), attackerTag: '#AA', defenderTag: '#BB', stars: 3, destruction: 100,
    attackObserved: attack, defenseObserved: !attack, attackTrophies: attack ? 40 : null, defenseTrophies: attack ? null : -40,
    strategy: attack ? '龙流' : null, armyShareCode: 'u8x8', ...fields,
  };
}

test('a unique mirrored Legend fight uses official attack time and retains the defender timestamp as a replay alias', () => {
  const a = hit(true, 2);
  const d = hit(false, -1); // preparation and attack span the 13:00 league boundary
  const [match] = reconcileLegendObservations([d, a]);
  assert.equal(match.timestamp, a.timestamp);
  assert.equal(match.defenseTimestamp, d.timestamp);
  assert.equal(match.attackTimestamp, a.timestamp);
  assert.deepEqual([match.attackTrophies, match.defenseTrophies], [40, -40]);
  for (const replay of [[a, d, match], [match, d, a], [d, match, a]]) {
    const result = reconcileLegendObservations(replay);
    assert.equal(result.length, 1);
    assert.deepEqual(result[0], match);
  }
});

test('two possible attackers or defenders, reverse time, mismatched armies and scores all remain separate', () => {
  for (const observations of [
    [hit(true, 3), hit(true, 4), hit(false, 1)],
    [hit(true, 3), hit(false, 1), hit(false, 2)],
    [hit(true, 1), hit(false, 2)], [hit(true, 8), hit(false, 2)],
    [hit(true, 3), hit(false, 2, {armyShareCode:'u8x9'})],
    [hit(true, 3), hit(false, 2, {stars:null})], [hit(true, 3), hit(false, 2, {destruction:99})],
  ]) assert.equal(reconcileLegendObservations(observations).length, observations.length);
  assert.equal(reconcileLegendObservations([hit(true,3), hit(true,40), hit(false,1), hit(false,37)]).length, 2);
});
