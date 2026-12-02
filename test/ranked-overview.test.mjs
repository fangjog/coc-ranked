import assert from "node:assert/strict";
import test from "node:test";
import { Children, createElement, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { legendStrategyLeaderboard } from "../insights.mjs";

function checkSiblingKeys(element) {
  const children = Children.toArray(element.props.children).filter(isValidElement);
  const keys = new Set();
  for (const child of children) {
    assert.ok(!keys.has(child.key), `duplicate React sibling key: ${child.key}`);
    keys.add(child.key);
    checkSiblingKeys(child);
  }
}

test("the overview keeps its network and strategy chart distinct as leaderboard samples arrive", async t => {
  const vite = await createServer({
    configFile: false, esbuild: { jsx: "automatic" }, optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false },
  });
  t.after(() => vite.close());
  const { default: RankedOverview } = await vite.ssrLoadModule("/src/RankedOverview.jsx");

  function CheckedOverview(props) {
    // Keys are consumed during reconciliation and aren't present in the finished HTML.
    const overview = RankedOverview(props);
    checkSiblingKeys(overview);
    return overview;
  }

  const rows = ["#P0", "#P1"].map((playerTag, i) => ({ playerTag, playerName: playerTag, rank: i + 1 }));
  const metrics = { strategies: [{ strategy: "龙流", count: 2, scoredCount: 2, threeStarCount: 1 }] };
  for (const received of [0, 1, 2]) {
    const metricsByTag = new Map(rows.slice(0, received).map(row => [row.playerTag, metrics]));
    const html = renderToStaticMarkup(createElement(CheckedOverview, {
      rows, chartScope: "global:20000", board: { data: { hasTierData: true } }, enabled: true,
      metricsByTag, metricStatuses: metricsByTag, strategies: legendStrategyLeaderboard(rows, metricsByTag),
    }));
    assert.equal(html.split('aria-label="玩家与流派关系图"').length - 1, 1);
    assert.equal(html.split('aria-label="流派统计"').length - 1, received ? 1 : 0);
    assert.match(html, /<dt>平均进攻杯<\/dt><dd><strong>—<\/strong><small>杯\/日 · 0 人日/);
  }

  const metricsByTag = new Map(rows.map(({ playerTag }, index) => [playerTag, {
    ...metrics, threeStarRate: index ? 0.5 : 1, attackCount: 2, averageDailyNet: index ? 30 : 60, completedDays: 1,
  }]));
  const html = renderToStaticMarkup(createElement(CheckedOverview, {
    rows, chartScope: "global:20000", board: { data: { hasTierData: true } }, enabled: true,
    metricsByTag, metricStatuses: metricsByTag, strategies: legendStrategyLeaderboard(rows, metricsByTag),
  }));
  assert.match(html, /近两个联赛日/);
  assert.match(html, /榜单实收 2 人/);
  assert.match(html, /战报 2 \/ 2 人/);
  assert.match(html, />100%<\/strong>/);
  assert.match(html, />\+60<\/strong>/);
  assert.match(html, />刷新<\/button>/);
  assert.doesNotMatch(html, /榜单口径|杯数范围|名次范围|13:30 快照|>应用<\/button>/);

  const defenseOnly = new Map([[rows[0].playerTag, { averageDailyDefense: 0, defenseDays: 1 }]]);
  const defenseHtml = renderToStaticMarkup(createElement(CheckedOverview, {
    rows, chartScope: "global:20000", board: { data: { hasTierData: true } }, enabled: true,
    metricsByTag: defenseOnly, metricStatuses: new Map(), strategies: [],
  }));
  assert.match(defenseHtml, /<dt>平均防守杯<\/dt><dd><strong>0<\/strong><small>杯\/日 · 1 人日/);
  assert.doesNotMatch(defenseHtml, /暂无有效攻防记录/);
});

test("archive strategy chart distinguishes the aggregate rate, all tied attack leaders, and opponent attacks", async t => {
  const vite = await createServer({
    configFile: false, esbuild: { jsx: "automatic" }, optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false },
  });
  t.after(() => vite.close());
  const { default: StrategyChart } = await vite.ssrLoadModule("/src/OverviewStrategyChart.jsx");
  const players = ["#A", "#B", "#C", "#D"].map(playerTag => ({
    playerTag, playerName: playerTag, scoredCount: 2, threeStarCount: 2, threeStarRate: 1,
  }));
  const strategy = {strategy: "气球冰狗", playerCount: 5, scoredCount: 10, threeStarCount: 8, threeStarRate: 0.8,
    topPlayers: players.slice(0, 3), highestRatePlayers: players};
  const other = { strategy: "龙流", playerCount: 1, scoredCount: 10, threeStarCount: 3, threeStarRate: 0.3, topPlayers: [], highestRatePlayers: [] };
  const chart = (defense, selectedStrategy = "气球冰狗") => renderToStaticMarkup(createElement(StrategyChart, {strategies: [strategy, other], total: 20, selectedStrategy, defense}));
  const attack = chart(false);
  assert.match(attack, /<dt>出场率<\/dt><dd>50%/);
  assert.match(attack, /<dt>三星率<\/dt><dd>80%/);
  assert.match(attack, /<dt>最高三星率<\/dt><dd>100%/);
  assert.match(attack, /aria-haspopup="dialog" aria-label="气球冰狗 · 查看 4 名最高三星率玩家"[^>]*>4 人并列/);
  const defense = chart(true);
  assert.match(defense, /<dt>三星率<\/dt><dd>80%/);
  assert.doesNotMatch(defense, /被三星率|受袭玩家|最高三星率|人并列|流派第一/);
  const all = chart(false, null);
  assert.match(all, /aria-label="全部流派"/);
  assert.match(all, /2 种流派 · 20 场有效进攻 · 三星率 55%/);
  assert.match(all, /aria-haspopup="dialog"[^>]*>4 人并列/);
  assert.doesNotMatch(all, /<dialog|colspan=|>#[A-D]</i);
  assert.doesNotMatch(all, /aria-label="流派详情"/);
  assert.match(all, /data-strategy="气球冰狗"[^>]*aria-pressed="false"[^>]*tabindex="0"/);
  assert.match(all, /data-strategy="龙流"[^>]*aria-pressed="false"/);
});
