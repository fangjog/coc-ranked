import { listFilteredLegendSamplePlayers, queryLegendSamples, queryLegendBandOverview } from "../legend-sample-archive.mjs";

// Excel interprets leading formula characters in quoted CSV fields as formulas too.
function cell(value) {
  if (value == null) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  const text = String(value);
  const literal = /^[\s\uFEFF]*[=+\-@]/u.test(text) || /^[\t\r\n]/u.test(text) ? "'" + text : text;
  return '"' + literal.replaceAll('"', '""') + '"';
}

function csv(rows) {
  return "\uFEFF" + rows.map(row => row.map(cell).join(",")).join("\r\n") + "\r\n";
}

const sources = { global: "全球榜", region: "地区榜", opponent: "对战对手" };
export async function rosterCsv(directory, input) {
  const result = await listFilteredLegendSamplePlayers(directory, input);
  const basis = result.basis === "baseline" ? "13:30 基准" : "采集时";
  const rows = result.rows.map(p => [result.date, p.tag, p.name, basis, p.trophies,
    p.sampleRank, p.globalRank, p.regionRank, p.regionRanks.map(r => (r.locationName || r.locationId) + " #" + r.rank).join(" / "),
    sources[p.source], p.observedAt]);
  rows.unshift(["快照联赛日", "玩家标签", "玩家名", "杯数参照", "杯数", "样本内名次", "官方全球名次", "所选地区榜名次", "地区榜记录", "采样来源", "采集时间（UTC）"]);
  return { name: "传奇I-玩家名册-" + result.date + ".csv", text: csv(rows) };
}

function rate(value) {
  return Number.isFinite(value) ? (value * 100).toFixed(2) + "%" : "";
}

function historyFile(result, subject) {
  const period = result.from === result.to ? result.from : result.from + "至" + result.to;
  return `传奇I-历史查询-${period}-${result.direction === "defense" ? "防守" : "进攻"}${subject}.csv`;
}

export async function strategyCsv(directory, input) {
  if (input.historyPeriod === true) {
    const result = await queryLegendBandOverview(directory, input);
    const defense = result.direction === "defense";
    const rows = result.strategies.filter(s => !input.strategy || s.strategy === input.strategy).map(s => [
      result.from, result.to, s.strategy, s.playerCount, s.scoredCount,
      rate(s.scoredCount / result.identifiedScored), s.threeStarCount, rate(s.threeStarRate),
    ]);
    rows.unshift(["战报开始联赛日", "战报结束联赛日", "流派", defense ? "遇到该流派的玩家" : "使用玩家",
      "有效进攻", "出场率", defense ? "对手三星场数" : "三星场数", defense ? "对手三星率" : "进攻三星率"]);
    return { name: historyFile(result, "流派"), text: csv(rows) };
  }
  const result = await queryLegendSamples(directory, input);
  const defense = result.direction === "defense";
  const rows = result.strategies.map(row => [result.from, result.to, defense ? "防守" : "进攻",
    row.strategy ?? "未识别", row.count, rate(row.usageRate), row.threeStars, row.scored,
    rate(row.threeStarRate), row.averageDestruction == null ? null : row.averageDestruction.toFixed(1) + "%"]);
  rows.unshift(["开始联赛日", "结束联赛日", "视角", "流派", "场数", "出场率", defense ? "对手三星场数" : "三星场数",
    "有星数场数", defense ? "对手三星率" : "三星率", defense ? "平均被摧毁率" : "平均摧毁率"]);
  return { name: "传奇I-" + (defense ? "防守" : "进攻") + "流派-" + result.from + "-" + result.to + ".csv", text: csv(rows) };
}

export async function bandCsv(directory, input) {
  const result = await queryLegendBandOverview(directory,input,true);
  const history = input.historyPeriod === true;
  const defense = result.direction === "defense";
  const rows = result.rows.map((p, index) => [
    history ? index + 1 : result.date, result.from, result.to, p.tag, p.name,
    ...(history ? [] : [p.trophies, p.sampleRank, p.globalRank]),
    p.commonStrategy, ...(history ? [p.attackTrophies] : []), p.attacks, rate(p.attackRate),
    p.defenses, rate(p.defenseRate),
    ...(history ? [p.threeStars, p.attackScored, p.defenseThreeStars, p.defenseScored] : []),
    input.strategy || null, p.strategyCount, rate(p.strategyRate),
    p.averageDailyAttack, p.attackDays, p.averageDailyDefense, p.defenseDays, p.averageDailyNet, p.completedDays,
  ]);
  rows.unshift([
    history ? "序号" : "杯数日期", "战报开始联赛日", "战报结束联赛日", "玩家标签", "玩家名",
    ...(history ? [] : ["杯数", "样本内名次", "官方全球名次"]),
    "常用进攻流派", ...(history ? ["已收录进攻得杯"] : []), "进攻场数", "进攻三星率", "防守场数", "对手三星率",
    ...(history ? ["进攻三星场数", "有星数的进攻场数", "对手三星场数", "有星数的防守场数"] : []),
    defense ? "所选对手流派" : "所选进攻流派", "该流派场数", defense ? "该流派对手三星率" : "该流派进攻三星率",
    "日均进攻杯", "完整进攻日", "日均防守杯", "完整防守日", "日均净杯", "完整攻防日",
  ]);
  const name = history ? historyFile(result, "玩家") : `传奇I-万人杯段-${result.date}.csv`;
  return { name, text: csv(rows) };
}
