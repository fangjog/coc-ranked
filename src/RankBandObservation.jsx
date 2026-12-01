import { useEffect, useState } from "react";
import { formatTime } from "./battle-time.mjs";
import { scoreText } from "./Standings.jsx";

function mostUsed(rows = []) {
  const known = rows.filter(row => row.strategy).sort((a, b) => b.count - a.count);
  return known.length ? known[0].strategy + " · " + scoreText(known[0].count) + " 场" : "—";
}

async function readBaseline(date) {
  const filter = { date, basis: "baseline", rankType: "global", minRank: 5000, maxRank: 5100, sort: "rank", order: "asc", pageSize: 100 };
  const first = await window.cocApp.queryLegendSamplePlayers({ ...filter, page: 1 });
  const players = [...first.rows];
  for (let page = 2; page <= Math.ceil(first.total / first.pageSize); page++) {
    const next = await window.cocApp.queryLegendSamplePlayers({ ...filter, page });
    players.push(...next.rows);
  }
  return { players, distinctRanks: new Set(players.map(row => row.globalRank)).size };
}

export default function RankBandObservation({ files, revision, onLookupPlayer }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState(null);
  const [selection, setSelection] = useState(null);
  const [baseline, setBaseline] = useState(null);
  useEffect(() => {
    if (!open || state?.revision === revision) return;
    let active = true;
    window.cocApp.readLatestRankBand().then(data => {
      if (active) setState({ revision, data });
    }).catch(e => {
      if (active) setState({ revision, error: e.message || "无法读取官方名次补样。" });
    });
    return () => { active = false; };
  }, [revision, open, state]);
  const scan = state?.data;
  const baselineDates = (files || []).filter(file => file.hasBaseline).map(file => file.date);
  const defaultChoice = scan && (!baselineDates.length || scan.date >= baselineDates[0]) ? "scan" : baselineDates[0];
  const choice = (selection === "scan" ? scan : baselineDates.includes(selection)) ? selection : defaultChoice;
  const baselineDate = choice && choice !== "scan" ? choice : null;
  useEffect(() => {
    if (!open || state?.revision !== revision || !baselineDate || (baseline?.date === baselineDate && baseline.revision === revision)) return;
    let active = true;
    readBaseline(baselineDate).then(data => {
      if (active) setBaseline({ date: baselineDate, revision, data });
    }).catch(e => {
      if (active) setBaseline({ date: baselineDate, revision, error: e.message || "读取基准名册失败。" });
    });
    return () => { active = false; };
  }, [revision, open, baselineDate, baseline, state]);
  const current = baselineDate ? baseline?.date === baselineDate ? baseline : null : state;
  const data = current?.data;
  const columns = ["观测时全球名次", "玩家", "杯数", ...(baselineDate ? [] : ["常用进攻流派", "对手常用流派"]), "观测时间"];
  return <details className="history-days rank-band-observation" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>全球第 5000–5100 名 · 实测样本</summary>
    {open && (state?.revision !== revision ? <p role="status">正在读取官方名次补样…</p> : <>
      {choice && <label className="rank-band-source">观测快照
        <select value={choice} onChange={e => setSelection(e.target.value)}>
          {scan && <option value="scan">{scan.date} · 定向实测</option>}
          {baselineDates.map(date => <option key={date} value={date}>{date} · 13:30 基准名册</option>)}
        </select>
      </label>}
      {state.error && <p className="feedback error" role="alert">{state.error}</p>}
      {current?.revision !== revision ? <p role="status">正在读取基准名册…</p> :
        current.error ? baselineDate && <p className="feedback error" role="alert">{current.error}</p> :
        !data ? <p className="history-coverage">本地暂无这个名次段的实测归档。</p> : <>
        <p className="history-coverage">覆盖 {scoreText(data.distinctRanks)} / 101 个名次 · {scoreText(data.players.length)} 名玩家
          {!baselineDate && <> · {formatTime(data.startedAt)} 至 {formatTime(data.finishedAt)}（北京时间）</>}</p>
        {!!data.players.length && <div className="legend-table-card band-table-scroll"><table className="legend-table history-table">
          <thead><tr>{columns.map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
          <tbody>{data.players.toSorted((a,b) => a.globalRank - b.globalRank).map(row => <tr key={row.tag}>
            <td>{scoreText(row.globalRank)}</td><th scope="row">{onLookupPlayer ?
              <button className="legend-player-button" type="button" onClick={() => onLookupPlayer(row.tag)}>{row.name || row.tag}</button> : row.name || row.tag}</th>
            <td>{scoreText(row.trophies)}</td>{!baselineDate && <><td>{mostUsed(row.attacks)}</td><td>{mostUsed(row.defenses)}</td></>}<td>{formatTime(row.observedAt)}</td>
          </tr>)}</tbody>
        </table></div>}
      </>}</>)}
  </details>;
}
