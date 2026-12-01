import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bandCsv, rosterCsv, strategyCsv } from "../desktop/legend-history-csv.mjs";
import { saveLegendSample } from "../legend-sample-archive.mjs";

test("UTF-8 CSV includes the whole selected ranking and keeps formula-like player names literal", async t => {
  const directory = await mkdtemp(join(tmpdir(), "coc-csv-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const startedAt = "2026-12-01T08:00:00Z";
  const players = Array.from({ length: 75 }, (_, i) => ({ tag: "#AA" + i, name: i === 0 ? ' =X("1,2")' : "P" + i,
    trophies: 5500 - i, globalRank: 5000 + i, source: "global", logStatus: "ok" }));
  await saveLegendSample(directory, { startedAt, players, battles: [{ timestamp: startedAt, attackerTag: "#AA0", defenderTag: "#AA1",
    attackObserved: true, defenseObserved: true, strategy: "龙流", stars: 3, destruction: 100 }] });
  const roster = await rosterCsv(directory, { date: "2026-12-01", rankType: "global", maxRank: 5073, page: 2, pageSize: 50 });
  assert.equal(roster.text.codePointAt(0), 0xfeff);
  assert.equal(roster.text.trimEnd().split("\r\n").length, 75);
  assert.ok(roster.text.includes('"\' =X(""1,2"")"'));
  assert.match(roster.text, /#AA73"/);
  assert.doesNotMatch(roster.text, /#AA74"/);
  const stats = await strategyCsv(directory, { from: "2026-12-01", to: "2026-12-01", direction: "defense" });
  assert.match(stats.text, /对手三星场数/);
  assert.match(stats.text, /"龙流",1,"100\.00%",1,1,"100\.00%","100\.0%"/);
  const historyQuery = { historyPeriod: true, from: "2026-11-30", to: "2026-12-01",
    direction: "defense", strategy: "龙流", page: 1, pageSize: 25 };
  const history = await bandCsv(directory, historyQuery);
  assert.equal(history.name, "传奇I-历史查询-2026-11-30至2026-12-01-防守玩家.csv");
  const [columns, player] = history.text.trimEnd().split("\r\n");
  assert.match(columns, /"进攻场数","进攻三星率","防守场数","对手三星率"/);
  assert.doesNotMatch(columns, /杯数|名次/);
  assert.match(player, /"2026-11-30","2026-12-01","#AA1".*"龙流",1,"100\.00%"/);
  const strategies = await strategyCsv(directory, historyQuery);
  assert.equal(strategies.name, "传奇I-历史查询-2026-11-30至2026-12-01-防守流派.csv");
  assert.match(strategies.text, /"龙流",1,1,"100\.00%",1,"100\.00%"/);
});
