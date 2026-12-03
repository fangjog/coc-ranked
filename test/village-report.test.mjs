import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { sampleReport } from "../desktop/service.mjs";
import { directPlayerTag, matchingVillages } from "../src/village-search.mjs";

test("name suggestions combine aliases and duplicate observations but keep distinct players", () => {
  const accounts = [{ tag: "#P2Y9", name: "My Luna" }];
  const history = [{ playerTag: "#P2Y9", playerName: "Luna" }];
  const archive = [{ playerTag: "#P2Y9", playerName: "Luna" }, { playerTag: "#R9L2", playerName: "Ｌｕｎａ" }];
  const results = matchingVillages("lUnA", accounts, history, [], archive);
  assert.deepEqual(results.map(row => [row.playerTag, row.saved, row.order]), [["#P2Y9", true, 1], ["#R9L2", false, 1]]);
  assert.deepEqual(matchingVillages("#2y", accounts, history, [], archive).map(row => row.playerTag), ["#P2Y9"]);
  assert.equal(directPlayerTag("Luna"), null);
  assert.equal(directPlayerTag("p2y9"), "#P2Y9");
  assert.equal(directPlayerTag(" # P2Y9 "), "#P2Y9");
});

test("village navigation follows the ranked mode at both saved and search entry points", async t => {
  const vite = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, watch: null, ws: false } });
  t.after(() => vite.close());
  const { default: TemporaryPlayer, SavedPlayerHistory } = await vite.ssrLoadModule("/src/TemporaryPlayer.jsx");
  const { default: VillageReport } = await vite.ssrLoadModule("/src/VillageReport.jsx");
  const { ClanNavigation } = await vite.ssrLoadModule("/src/PlayerClan.jsx");
  const render = (Component, props) => renderToStaticMarkup(createElement(ClanNavigation.Provider,
    { value: { openClan: () => {} } }, createElement(Component, props)));
  const tabLabels = html => [...html.matchAll(/role="tab"[^>]*>([^<]+)/g)].map(match => match[1]);
  const saved = sampleReport();
  const { battleViews, groupTag, week, standings } = saved.raw;
  const tag = battleViews.playerTag;
  const weekly = { groupTag, week, rows: standings, battleViews, seasonId: 1 };
  const personal = { battleViews, fetchedAt: new Date().toISOString(), period: "week", weekStart: week };
  const live = render(TemporaryPlayer, { lookup: { result: { ...personal, weeklyLeaderboard: weekly } } });
  const cached = render(VillageReport, { entry: { tag, payload: saved }, history: createElement("span") });
  assert.deepEqual(tabLabels(live), tabLabels(cached));
  assert.equal(tabLabels(live).length, 7);
  for (const html of [live, cached]) {
    assert.match(html, /role="tab" aria-selected="true"[^>]*>小组流派/);
    assert.match(html, />个人历史</);
  }
  assert.match(live, /正在查询组员/);
  assert.match(cached, /流派占比饼图/);

  function personalViews(result) {
    const raw = { ...result, week };
    return [
      render(TemporaryPlayer, { lookup: { result } }),
      render(VillageReport, { entry: { tag, payload: { raw, report: saved.report } },
        history: createElement(SavedPlayerHistory, { raw, personalHistory: result }) }),
    ];
  }
  for (const legend of [true, false]) {
    const leagueTier = { id: legend ? 105000036 : 105000035, name: legend ? "传奇 I" : "传奇 II" };
    const result = { ...personal, leagueTier, weeklyLeaderboardStatus: "unavailable",
      period: legend ? "retained" : "week", battleViews: { ...battleViews, personalOnly: true } };
    for (const html of personalViews(result)) {
      assert.deepEqual(tabLabels(html), []);
      assert.match(html, /aria-label="对战方向"/);
      assert.match(html, legend ? /当前全球排名/ : /暂无可查询的本周小组排名/);
      assert.match(html, legend ? /selected="">[^<]+（当前）/ : /value="week" selected="">本周/);
    }
  }
  const legend = { ...personal, period: "retained", battleViews: { ...battleViews, personalOnly: true,
    currentLegendRankStatus: "outside-top-200", currentLegendTrophies: 5150 } };
  for (const html of personalViews(legend)) {
    assert.doesNotMatch(html, /当前全球排名|未进前 200|暂未获取/);
    assert.match(html, /当前传奇杯<\/dt><dd>5,150/);
  }
  for (const html of personalViews({ ...legend, battleViews: { ...legend.battleViews, currentLegendRank: 11476 } })) {
    assert.match(html, /当前全球排名<\/dt><dd>第 11,476 名/);
  }
  const profile = { playerTag: tag, clanTag: "#P22", clanName: "云海" };
  const savedGroup = render(VillageReport, { entry: { kind: "saved", tag,
    payload: { ...saved, raw: { ...saved.raw, profile } } } });
  for (const html of [...personalViews({ ...legend, profile }), savedGroup]) {
    assert.equal((html.match(/aria-label="查看部落 云海"/g) ?? []).length, 1);
  }
  for (const html of personalViews({ ...legend, profile: { ...profile, clanName: "", clanTag: "" } })) {
    assert.doesNotMatch(html, /aria-label="查看部落 /);
  }
});
