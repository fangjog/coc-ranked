import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

test("history dates use battle league days across weekends and year boundaries", async t => {
  const vite = await createServer({
    configFile: false, esbuild: { jsx: "automatic" }, optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false },
  });
  t.after(() => vite.close());
  const { battlePeriod, latestBattleDay, overviewSnapshot } = await vite.ssrLoadModule("/src/LegendSampleHistory.jsx");
  const { parseTrophyRange } = await vite.ssrLoadModule("/src/LegendBandOverview.jsx");
  assert.deepEqual(parseTrophyRange("5050", "5060"), { minTrophies: 5050, maxTrophies: 5060 });
  assert.deepEqual(parseTrophyRange(" ５０００ ", "５１００"), { minTrophies: 5000, maxTrophies: 5100 });
  assert.deepEqual(parseTrophyRange("5050", "5050"), { minTrophies: 5050, maxTrophies: 5050 });
  assert.deepEqual(parseTrophyRange("0", ""), { minTrophies: 0, maxTrophies: undefined });
  assert.deepEqual(parseTrophyRange("", "5100"), { minTrophies: undefined, maxTrophies: 5100 });
  assert.deepEqual(parseTrophyRange("", ""), { minTrophies: undefined, maxTrophies: undefined });
  for (const [low, high] of [["0.5", "50"], ["", "-5000"], ["5100", "5050"], ["5050-5060", ""], ["5000", "abc"], ["", "9007199254740992"]]) {
    assert.throws(() => parseTrophyRange(low, high));
  }
  assert.deepEqual(battlePeriod({ mode: "day", anchor: "2026-12-01" }), { from: "2026-12-01", to: "2026-12-01" });
  assert.deepEqual(battlePeriod({ mode: "week", anchor: "2027-01-03" }), { from: "2026-12-28", to: "2027-01-03" });
  assert.deepEqual(battlePeriod({ mode: "week", anchor: "2027-01-04" }), { from: "2027-01-04", to: "2027-01-10" });
  assert.deepEqual(battlePeriod({ mode: "range", from: "2026-11-28", to: "2026-12-01" }), { from: "2026-11-28", to: "2026-12-01" });
  assert.throws(() => battlePeriod({ mode: "day", anchor: "" }));
  assert.throws(() => battlePeriod({ mode: "range", from: "2026-12-01", to: "2026-11-30" }));
  const baseline = {date:"2026-12-02", baselineOnly:true};
  const legacy = {date:"2026-12-01", latestBattleDate:"2026-11-30"};
  assert.equal(latestBattleDay([baseline, legacy]), "2026-11-30");
  assert.equal(overviewSnapshot([baseline, legacy]), baseline);
  const settled = {...baseline, baselineOnly:false, settledComplete:true, settledBattleDate:"2026-12-01"};
  const tomorrow = {date:"2026-12-03", settledComplete:false, settledBattleDate:"2026-12-02"};
  assert.equal(latestBattleDay([tomorrow, settled, legacy]), "2026-12-01");
  assert.equal(overviewSnapshot([tomorrow, settled, legacy]), settled);
  assert.equal(overviewSnapshot([{date:"2026-12-03", baselineOnly:true}, settled]), settled);
});
