import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

test("weekly history keeps the fixed roster's ranks, trophy band and basis when switching to defense", async t => {
  const vite = await createServer({
    configFile: false, esbuild: { jsx: "automatic" }, optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false },
  });
  t.after(() => vite.close());
  const { makeHistoryQuery } = await vite.ssrLoadModule("/src/LegendSampleHistory.jsx");
  const { makeRosterQuery } = await vite.ssrLoadModule("/src/LegendSampleRoster.jsx");
  const form = { date: "2026-12-01", rankType: "region", locationId: "7", basis: "baseline",
    minRank: "10", maxRank: "30", minTrophies: "5100", maxTrophies: "" };
  const filter = makeRosterQuery(form);
  assert.deepEqual(filter, { date: form.date, rankType: "region", locationId: 7, basis: "baseline",
    minRank: 10, maxRank: 30, minTrophies: 5100 });
  // The fixed filter belongs to the chosen snapshot. Reapplying the trophy bound to each
  // battle day would drop records for players who changed bands during the week.
  assert.deepEqual(makeHistoryQuery({ mode: "week", anchor: "2026-12-01", direction: "defense", cohort: { filter } }),
    { from: "2026-11-30", to: "2026-12-06", direction: "defense", rosterFilter: filter });
  assert.throws(() => makeRosterQuery({ ...form, minRank: "31" }));
  assert.throws(() => makeRosterQuery({ ...form, locationId: "" }));
  const own = makeHistoryQuery({ mode: "day", anchor: "2026-12-01", direction: "attack", basis: "observation", playerTag: "#ABC", filter: "all" });
  assert.deepEqual(own, { from: "2026-12-01", to: "2026-12-01", direction: "attack", basis: "observation", playerTag: "#ABC" });
});
