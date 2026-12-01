import { useEffect, useRef, useState } from "react";
import LegendSampleRoster from "./LegendSampleRoster.jsx";
import LegendBandOverview from "./LegendBandOverview.jsx";
import LegendSampleTrend from "./LegendSampleTrend.jsx";
import HistoryCsvButton from "./HistoryCsvButton.jsx";
import "./legend-sample-history.css";

const number = new Intl.NumberFormat("zh-CN");
const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const rate = value => Number.isFinite(value) ? percent.format(value) : "—";

export function makeHistoryQuery(form) {
  const { direction, filter, lower, upper } = form;
  const { from, to } = selectedPeriod(form);
  if (!from || !to || from > to) throw new Error("请选择有效的起止日期。");
  const query = { from, to, direction, basis: form.basis };
  if (form.playerTag) query.playerTag = form.playerTag;
  if (form.cohort) return { from, to, direction, rosterFilter: form.cohort.filter };
  if (filter !== "all") {
    const min = lower === "" ? undefined : Number(lower);
    const max = upper === "" ? undefined : Number(upper);
    const floor = filter === "rank" ? 1 : 0;
    if ([min, max].every(n => n === undefined) ||
      [min, max].some(n => n !== undefined && (!Number.isSafeInteger(n) || n < floor)) ||
      (min !== undefined && max !== undefined && min > max)) {
      throw new Error("请填写有效范围，可以只填一端。");
    }
    const suffix = filter === "rank" ? "Rank" : "Trophies";
    if (min !== undefined) query["min" + suffix] = min;
    if (max !== undefined) query["max" + suffix] = max;
  }
  return query;
}

function selectedPeriod({ mode, anchor, from, to }) {
  if (mode === "range") return { from, to };
  if (mode !== "week" || !anchor) return { from: anchor, to: anchor };
  const monday = new Date(anchor + "T00:00:00Z");
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  const start = monday.toISOString().slice(0, 10);
  monday.setUTCDate(monday.getUTCDate() + 6);
  return { from: start, to: monday.toISOString().slice(0, 10) };
}

function queryCaption(query) {
  const period = query.from === query.to ? query.from : query.from + " 至 " + query.to;
  const bounds = [[query.minRank, query.maxRank, "全球名次"], [query.minTrophies, query.maxTrophies, "杯数"]];
  const selected = bounds.find(([min, max]) => min !== undefined || max !== undefined);
  if (!selected) return query.playerTag || query.rosterFilter ? period : period + " · 全部样本";
  const [min, max, label] = selected;
  const range = min === undefined ? "≤ " + max : max === undefined ? "≥ " + min : min + "–" + max;
  return period + " · " + label + " " + range;
}

function HistoryFilters({ form, setForm, onSubmit, busy, hasBaseline }) {
  const set = patch => setForm(current => ({ ...current, ...patch }));
  const numFloor = form.filter === "rank" ? 1 : 0;
  return <form className="history-filters query-card" onSubmit={onSubmit}>
    <label>时间范围
      <select value={form.mode} onChange={event => set({ mode: event.target.value })}>
        <option value="day">单日</option><option value="week">整周（周一至周日）</option><option value="range">自选日期</option>
      </select>
    </label>
    {form.mode === "range" ? <>
      <label>开始日期<input type="date" required value={form.from} max={form.to || undefined} onChange={e => set({ from: e.target.value })}/></label>
      <label>结束日期<input type="date" required value={form.to} min={form.from || undefined} onChange={e => set({ to: e.target.value })}/></label>
    </> : <label>{form.mode === "week" ? "周内日期" : "联赛日"}<input type="date" required value={form.anchor} onChange={e => set({ anchor: e.target.value, from: e.target.value, to: e.target.value })}/></label>}
    <label>统计视角
      <select value={form.direction} onChange={e => set({ direction: e.target.value })}>
        <option value="attack">进攻 · 玩家使用的流派</option><option value="defense">防守 · 对手使用的流派</option>
      </select>
    </label>
    {hasBaseline && <label>杯数参照<select value={form.basis} onChange={e => set({ basis: e.target.value })}>
      <option value="observation">采集时</option><option value="baseline">13:30 基准</option>
    </select></label>}
    {!form.playerTag && !form.cohort && <label>玩家筛选
      <select value={form.filter} onChange={e => set({ filter: e.target.value, lower: "", upper: "" })}>
        <option value="all">全部样本</option><option value="cups">按采集时杯数</option><option value="rank">按已知全球名次</option>
      </select>
    </label>}
    {form.filter !== "all" && <>
      <label>{form.filter === "rank" ? "起始名次" : "最低杯数"}<input type="number" min={numFloor} step="1" value={form.lower} placeholder="不限" onChange={e => set({ lower: e.target.value })}/></label>
      <label>{form.filter === "rank" ? "截至名次" : "最高杯数"}<input type="number" min={numFloor} step="1" value={form.upper} placeholder="不限" onChange={e => set({ upper: e.target.value })}/></label>
    </>}
    <button className="primary" disabled={busy} type="submit">查看统计</button>
  </form>;
}

export function HistoryResults({ result, query }) {
  const defense = query.direction === "defense";
  return <div className="history-results">
    <div className="legend-board-header"><h3>{defense ? "对手使用的流派" : "玩家使用的流派"}</h3>
      <HistoryCsvButton view="strategies" query={query} disabled={!result.strategies.length}/>
    </div>
    <p className="history-period">{queryCaption(query)}{query.basis === "baseline" && " · 13:30 基准"}</p>
    <dl className="battle-summary">
      <div><dt>快照玩家</dt><dd>{number.format(result.players)}</dd></div>
      <div><dt>{defense ? "已收录防守" : "已收录进攻"}</dt><dd>{number.format(result.battles)}</dd></div>
      <div><dt>已识别流派场次</dt><dd>{number.format(result.identified)}</dd></div>
      <div><dt>三星率</dt><dd>{rate(result.scored ? result.threeStars / result.scored : null)}</dd></div>
    </dl>
    <p className="history-coverage">三星 {number.format(result.threeStars)} / 有星数 {number.format(result.scored)} 场
      {result.missingSnapshotBattles > 0 && <> · {number.format(result.missingSnapshotBattles)} 场缺少同日玩家快照</>}
    </p>
    {result.strategies.length ? <div className="legend-table-card"><table className="legend-table history-table">
      <thead><tr><th scope="col">流派</th><th scope="col">场次</th><th scope="col" title="该流派有星数场数 ÷ 全部已识别且有星数的场数">出场率</th>
        <th scope="col">三星 / 有星数</th><th scope="col">三星率</th>
        <th scope="col">{defense ? "平均被摧毁率" : "平均摧毁率"}</th></tr></thead>
      <tbody>{result.strategies.map(row => <tr key={row.strategy ?? ""}>
        <th scope="row">{row.strategy || "未识别"}</th><td>{number.format(row.count)}</td><td>{rate(row.usageRate)}</td>
        <td>{number.format(row.threeStars)} / {number.format(row.scored)}</td><td>{rate(row.threeStarRate)}</td>
        <td>{Number.isFinite(row.averageDestruction) ? row.averageDestruction.toFixed(1) + "%" : "—"}</td>
      </tr>)}</tbody>
    </table></div> : <div className="empty-card"><p>这个范围没有已归档的{defense ? "防守" : "进攻"}记录。</p></div>}
    {result.days.length > 0 && query.from !== query.to && <details className="history-days">
      <summary>逐日统计</summary>
      <div className="legend-table-card"><table className="legend-table history-table">
        <thead><tr><th scope="col">联赛日</th><th scope="col">快照玩家</th><th scope="col">{defense ? "防守场数" : "进攻场数"}</th>
          <th scope="col">已识别场数</th><th scope="col">三星率</th></tr></thead>
        <tbody>{result.days.map(day => <tr key={day.date}><th scope="row">{day.date}</th><td>{number.format(day.players)}</td>
          <td>{number.format(day.battles)}</td><td>{number.format(day.identified)}</td><td>{rate(day.scored ? day.threeStars / day.scored : null)}</td></tr>)}</tbody>
      </table></div>
    </details>}
  </div>;
}

export function defaultBattleBasis(file, player) {
  if (player) return file?.hasBaseline && player.date === file.date && player.basis === "baseline" ? "baseline" : "observation";
  return file?.baselineOnly ? "baseline" : "observation";
}

function ArchiveReport({ latest, revision, player, cohort, files }) {
  const [form, setForm] = useState(() => ({ mode: "day", anchor: latest, from: latest, to: latest, direction: "attack",
    filter: "all", lower: "", upper: "", basis: defaultBattleBasis(files.find(f => f.date === latest), player), playerTag: player?.tag, cohort }));
  const [query, setQuery] = useState(() => makeHistoryQuery(form));
  const [invalid, setInvalid] = useState("");
  const [state, setState] = useState(null);
  useEffect(() => {
    let active = true;
    window.cocApp.queryLegendSamples(query).then(result => {
      if (active) setState({ query, revision, result });
    }).catch(e => {
      if (active) setState({ query, revision, error: e.message || "读取归档失败。" });
    });
    return () => { active = false; };
  }, [query, revision]);
  const busy = state?.query !== query || state.revision !== revision;
  const { from, to } = selectedPeriod(form);
  const hasBaseline = !cohort && files.some(f => f.hasBaseline && f.date >= from && f.date <= to);
  function submit(event) {
    event.preventDefault();
    try { setQuery(makeHistoryQuery({ ...form, basis: hasBaseline ? form.basis : "observation" })); setInvalid(""); } catch (e) { setInvalid(e.message); }
  }
  return <>
    <HistoryFilters form={form} setForm={setForm} onSubmit={submit} busy={busy} hasBaseline={hasBaseline}/>
    {invalid && <p className="feedback error" role="alert">{invalid}</p>}
    {busy ? <p role="status">正在统计归档数据…</p> : state.error ? <p className="feedback error" role="alert">{state.error}</p>
      : <HistoryResults query={query} result={state.result}/>}
  </>;
}

export default function LegendSampleHistory({ syncIfEmpty, onLookupPlayer }) {
  const [revision, setRevision] = useState(0);
  const [catalog, setCatalog] = useState(null);
  const [sync, setSync] = useState(null);
  const [view, setView] = useState("overview");
  const [player, setPlayer] = useState(null);
  const [cohort, setCohort] = useState(null);
  const triedAutoSync = useRef(false);
  useEffect(() => {
    let active = true;
    window.cocApp.listLegendSamples().then(files => {
      if (active) setCatalog({ revision, files });
    }).catch(e => {
      if (active) setCatalog({ revision, error: e.message || "读取归档目录失败。" });
    });
    return () => { active = false; };
  }, [revision]);
  const busy = catalog?.revision !== revision;
  const latest = catalog?.files?.[0];
  const reportDay = catalog?.files?.find(f => !f.baselineOnly) ?? latest;
  const rosterDate = player?.date || cohort?.date || reportDay?.date;
  const settled = catalog?.files?.find(f => f.date <= rosterDate && f.settledComplete && f.settledBattleDate);
  const battleDate = settled?.settledBattleDate || (player || cohort ? rosterDate : reportDay?.latestBattleDate || rosterDate);
  useEffect(() => {
    if (!syncIfEmpty || catalog?.files?.length !== 0 || triedAutoSync.current) return;
    triedAutoSync.current = true;
    void synchronize(true);
  }, [syncIfEmpty, catalog]);
  async function synchronize(latestOnly) {
    setSync({ busy: true });
    try {
      const { downloaded } = await window.cocApp.syncLegendSamples(latestOnly);
      setSync({ message: downloaded ? "已下载 " + downloaded + " 份归档。" : "本地归档已是最新。" });
      setRevision(x => x + 1);
    } catch (e) { setSync({ error: e.message || "从 GitHub 同步归档失败。" }); }
  }
  return <section className="legend-history" aria-label="万人杯段总览">
    <header className="legend-board-header">
      <h2>{view === "overview" ? "传奇 I · 万人杯段总览" : "传奇 I · 历史查询"}</h2>
      <div className="legend-board-controls">
        {latest && <button type="button" onClick={() => { setView(view === "overview" ? "players" : "overview"); setPlayer(null); setCohort(null); }}>
          {view === "overview" ? "历史与名次查询" : "返回杯段总览"}
        </button>}
        <button type="button" disabled={busy || sync?.busy} onClick={() => setRevision(x => x + 1)}>刷新本地</button>
        <button type="button" disabled={sync?.busy} onClick={() => synchronize(false)}>{sync?.busy ? "同步中…" : "同步归档"}</button>
      </div>
    </header>
    {sync?.message && <p className="feedback" role="status">{sync.message}</p>}
    {sync?.error && <p className="feedback error" role="alert">{sync.error}</p>}
    {busy && <p role="status">正在读取归档目录…</p>}
    {!busy && catalog?.error && <p className="feedback error" role="alert">{catalog.error}</p>}
    {!busy && catalog?.files?.length === 0 && <div className="empty-card"><p>本机暂无传奇 I 采集归档。</p></div>}
    {latest && <div hidden={view !== "overview"}><LegendBandOverview date={latest.date} files={catalog.files} revision={catalog.revision} onLookupPlayer={onLookupPlayer}/></div>}
    {latest && view !== "overview" && <>
      <div role="group" aria-label="历史视图" className="metric-control history-tabs">
        <button type="button" aria-pressed={view === "players"} onClick={() => { setView("players"); setPlayer(null); setCohort(null); }}>玩家名册</button>
        <button type="button" aria-pressed={view === "analysis"} onClick={() => { setView("analysis"); setPlayer(null); setCohort(null); }}>流派统计</button>
      </div>
      <div hidden={view !== "players" || Boolean(player || cohort)}>
        <LegendSampleRoster files={catalog.files} defaultDate={reportDay.date} revision={catalog.revision} onAnalyze={setCohort} onSelectPlayer={(row, date, basis) => {
          setPlayer({ tag: row.tag, name: row.name, date, basis });
        }}/>
      </div>
      {(player || cohort || view === "analysis") && <>
        {(player || cohort) && <div className="history-player-heading">
          <button type="button" onClick={() => { setPlayer(null); setCohort(null); }}>← 返回名册</button>
          {player ? <h3>{player.name || player.tag} <small>{player.tag}</small></h3> :
            <h3>{cohort.label} <small>{cohort.date} 名册 · {number.format(cohort.players)} 人{cohort.filter.basis === "baseline" && " · 13:30 基准"}</small></h3>}
          {player && onLookupPlayer && <button type="button" onClick={() => onLookupPlayer(player.tag)}>查看当前村庄</button>}
        </div>}
        {player && <LegendSampleTrend key={player.tag + player.date} player={player} revision={catalog.revision}/>}
        <ArchiveReport key={player?.tag || (cohort ? "cohort" : "all")} player={player} cohort={cohort}
          latest={battleDate} files={catalog.files} revision={catalog.revision}/>
      </>}
    </>}
  </section>;
}
