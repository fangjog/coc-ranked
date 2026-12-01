import { useEffect, useState } from "react";
import { scoreText, SortHeader } from "./Standings.jsx";
import { formatTime } from "./battle-time.mjs";
import HistoryCsvButton from "./HistoryCsvButton.jsx";

const rankLabels = { sample: "样本内名次", global: "官方全球名次", region: "地区榜名次" };
const sourceLabels = { global: "全球榜", region: "地区榜", opponent: "对战对手" };
const initialFilters = { rankType: "sample", basis: "observation", locationId: "", minRank: "", maxRank: "", minTrophies: "", maxTrophies: "" };

export function makeRosterQuery(form) {
  const { date, rankType, locationId } = form;
  const query = { date, rankType, basis: form.basis };
  if (rankType === "region") {
    if (!locationId) throw new Error("请选择地区。");
    query.locationId = Number(locationId);
  }
  for (const [minKey, maxKey, floor] of [["minRank", "maxRank", 1], ["minTrophies", "maxTrophies", 0]]) {
    for (const key of [minKey, maxKey]) {
      if (form[key] === "") continue;
      const n = Number(form[key]);
      if (!Number.isSafeInteger(n) || n < floor) throw new Error("请填写有效的整数范围。");
      query[key] = n;
    }
    if (query[minKey] > query[maxKey]) throw new Error("范围下限超过上限。");
  }
  return query;
}

function RosterPages({ data, pending, navigate, rankType, onAnalyze, exportQuery }) {
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  return <div className="legend-pages history-pages">
    <span>筛选结果 {scoreText(data.total)} / {scoreText(data.samplePlayers)} 人
      {rankType !== "sample" && Number.isFinite(data.rankedPlayers) && <> · 有{rankLabels[rankType]} {scoreText(data.rankedPlayers)} 人</>}</span>
    {onAnalyze && <button type="button" disabled={pending || !data.total} onClick={onAnalyze}>查看这批玩家的流派</button>}
    {exportQuery && <HistoryCsvButton view="players" query={exportQuery} disabled={pending || !data.total}/>}
    <label>每页 <select value={data.pageSize} disabled={pending} onChange={e => navigate({ page: 1, pageSize: Number(e.target.value) })}>
      <option value="50">50 人</option><option value="100">100 人</option>
    </select></label>
    <button type="button" disabled={pending || data.page <= 1} onClick={() => navigate({ page: data.page - 1 })}>上一页</button>
    <span>第 {data.page} / {pages} 页</span>
    <button type="button" disabled={pending || data.page >= pages} onClick={() => navigate({ page: data.page + 1 })}>下一页</button>
  </div>;
}

function RegionRanks({ ranks }) {
  if (!ranks?.length) return "—";
  const all = ranks.map(r => (r.locationName || r.locationId) + " · #" + r.rank);
  return <span title={all.join("、")}>{all[0]}{all.length > 1 && " +" + (all.length - 1)}</span>;
}

export default function LegendSampleRoster({ files, defaultDate, revision, onSelectPlayer, onAnalyze }) {
  const [form, setForm] = useState(() => ({ ...initialFilters, date: defaultDate, basis: files.find(f => f.date === defaultDate)?.baselineOnly ? "baseline" : "observation" }));
  const [query, setQuery] = useState(() => ({ ...makeRosterQuery(form), page: 1, pageSize: 50, sort: "rank", order: "asc" }));
  const [response, setResponse] = useState(null);
  const [invalid, setInvalid] = useState("");
  const set = patch => setForm(f => ({ ...f, ...patch }));
  useEffect(() => {
    let active = true;
    window.cocApp.queryLegendSamplePlayers(query).then(result => {
      if (active) setResponse({ query, revision, result });
    }).catch(e => {
      if (active) setResponse({ query, revision, error: e.message || "读取玩家名册失败。" });
    });
    return () => { active = false; };
  }, [query, revision]);
  const data = response?.result;
  const pending = response?.query !== query || response.revision !== revision;
  const regions = data?.regions || [];
  const file = files.find(f => f.date === form.date);
  function navigate(patch) { setQuery(q => ({ ...q, ...patch })); }
  function submit(event) {
    event.preventDefault();
    try {
      const next = makeRosterQuery(form);
      setQuery(q => ({ ...next, sort: "rank", order: "asc", page: 1, pageSize: q.pageSize }));
      setInvalid("");
    } catch (e) { setInvalid(e.message); }
  }
  const rankType = query.rankType;
  function analyzeCohort() {
    const { sort, order, page, pageSize, ...filter } = query;
    const region = regions.find(r => r.id === filter.locationId)?.name;
    const rankRange = filter.minRank !== undefined || filter.maxRank !== undefined
      ? " " + (filter.minRank ?? 1) + "–" + (filter.maxRank ?? "不限") : "";
    const cupRange = filter.minTrophies !== undefined || filter.maxTrophies !== undefined
      ? " · " + (filter.minTrophies ?? 0) + "–" + (filter.maxTrophies ?? "不限") + " 杯" : "";
    const scope = [region, rankLabels[rankType] + rankRange].filter(Boolean).join(" ");
    onAnalyze({ filter, label: scope + cupRange, players: data.total, date: filter.date });
  }
  const columns = [
    { key: "rank", label: rankLabels[rankType], ascendingFirst: true },
    { key: "name", label: "玩家", ascendingFirst: true },
    { key: "trophies", label: query.basis === "baseline" ? "基准杯数" : "采集时杯数" },
  ];
  if (rankType !== "global") columns.push({ key: "globalRank", label: "官方全球名次", ascendingFirst: true });
  function setSort({ key, ascending }) { navigate({ page: 1, sort: key, order: ascending ? "asc" : "desc" }); }
  return <section aria-label="玩家名册" aria-busy={pending}>
    <form className="history-filters query-card" onSubmit={submit}>
      <label>快照联赛日<select value={form.date} onChange={e => {
        const date = e.target.value;
        const nextFile = files.find(f => f.date === date);
        const basis = nextFile?.baselineOnly ? "baseline" : nextFile?.hasBaseline ? form.basis : "observation";
        const next = { ...form, date, basis };
        setForm(next);
        try {
          const filters = makeRosterQuery(next);
          setQuery(q => ({ ...filters, page: 1, pageSize: q.pageSize, sort: q.sort, order: q.order }));
          setInvalid("");
        } catch (e) { setInvalid(e.message); }
      }}>{files.map(f => <option key={f.date} value={f.date}>{f.date}</option>)}</select></label>
      {file?.hasBaseline && <label>杯数参照<select value={form.basis} onChange={e => set({ basis: e.target.value })}>
        {!file.baselineOnly && <option value="observation">采集时</option>}<option value="baseline">13:30 基准</option>
      </select></label>}
      <label>名次口径<select value={form.rankType} onChange={e => set({ rankType: e.target.value, locationId: form.locationId || String(regions[0]?.id || "") })}>
        {Object.entries(rankLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      {form.rankType === "region" && <label>地区<select aria-label="地区" required value={form.locationId} onChange={e => set({ locationId: e.target.value })}>
        <option value="">请选择地区</option>
        {form.locationId && !regions.some(r => String(r.id) === form.locationId) && <option value={form.locationId}>{form.locationId}（当日无名次）</option>}
        {regions.map(r => <option key={r.id} value={String(r.id)}>{r.name || r.id}</option>)}
      </select></label>}
      {[["minRank", "起始名次", 1], ["maxRank", "截至名次", 1], ["minTrophies", "最低杯数", 0], ["maxTrophies", "最高杯数", 0]].map(([field, label, min]) =>
        <label key={field}>{label}<input type="number" min={min} step="1" placeholder="不限" value={form[field]} onChange={e => set({ [field]: e.target.value })}/></label>)}
      <button type="submit" className="primary" disabled={pending}>筛选</button>
    </form>
    {invalid && <p className="feedback error" role="alert">{invalid}</p>}
    {!pending && response?.error && <p className="feedback error" role="alert">{response.error}</p>}
    {pending && <p className="history-coverage" role="status">正在读取玩家名册…</p>}
    {data && <>
      <RosterPages data={data} rankType={rankType} pending={pending} navigate={navigate} onAnalyze={analyzeCohort} exportQuery={query}/>
      {data.rows.length ? <div className="legend-table-card"><table className="legend-table history-roster-table">
        <thead><tr>{columns.map(col => <SortHeader key={col.key} column={col} sort={{ key: query.sort, ascending: query.order === "asc" }} onSort={setSort}/>)}
          <th scope="col">地区榜记录</th><th scope="col">采样来源</th></tr></thead>
        <tbody>{data.rows.map(row => <tr key={row.tag}>
          <td>{scoreText(row[{ sample: "sampleRank", global: "globalRank", region: "regionRank" }[rankType]])}</td>
          <th scope="row"><button className="legend-player-button" title={row.name || row.tag} disabled={pending} type="button"
            onClick={() => onSelectPlayer(row, data.date, query.basis)}>{row.name || row.tag}</button><small>{row.tag}</small></th>
          <td title={formatTime(row.observedAt)}>{scoreText(row.trophies)}</td>
          {rankType !== "global" && <td>{scoreText(row.globalRank)}</td>}
          <td><RegionRanks ranks={row.regionRanks}/></td><td>{sourceLabels[row.source] || "—"}</td></tr>)}</tbody>
      </table></div> : <div className="empty-card"><p>该筛选范围没有已收录的玩家。</p></div>}
      {data.total > data.pageSize && <RosterPages data={data} rankType={rankType} pending={pending} navigate={navigate}/>}
    </>}
  </section>;
}
