import { useEffect, useState } from "react";
import { scoreText } from "./Standings.jsx";
import { formatTime } from "./battle-time.mjs";

function ObservedTrophies({ value, change, observedAt }) {
  return <td title={observedAt ? formatTime(observedAt) + "（北京时间）" : undefined}>
    {scoreText(value)}{Number.isFinite(change) && <small className={change < 0 ? "trophy-negative" : change > 0 ? "trophy-positive" : undefined}>
      {change > 0 ? "+" : ""}{scoreText(change)} 杯
    </small>}
  </td>;
}

export default function LegendSampleTrend({ player, revision }) {
  const [expanded, setExpanded] = useState(false);
  const [state, setState] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!expanded || (state?.revision === revision && state.attempt === attempt)) return;
    let active = true;
    window.cocApp.queryLegendSampleTrend({ tag: player.tag, to: player.date, limit: 30 })
      .then(data => { if (active) setState({ revision, attempt, data }); })
      .catch(e => { if (active) setState({ revision, attempt, error: e.message || "读取玩家走势失败。" }); });
    return () => { active = false; };
  }, [expanded, revision, attempt, player.tag, player.date, state]);
  const days = state?.data?.days;
  return <details className="history-days history-trend" onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary>杯数与名次走势（近 30 个有记录的联赛日）</summary>
    {expanded && (state?.revision !== revision || state.attempt !== attempt ? <p role="status">正在读取历史走势…</p>
      : state.error ? <p role="alert" className="feedback error">{state.error} <button type="button" onClick={() => setAttempt(n => n + 1)}>重试</button></p>
      : !days?.length ? <p>没有已归档的杯数记录。</p>
      : <div className="legend-table-card"><table className="legend-table history-table"><thead><tr>
        <th scope="col">联赛日</th><th scope="col">采集时杯数</th><th scope="col">全球名次</th>
        <th scope="col">13:30 基准杯数</th><th scope="col">基准全球名次</th>
      </tr></thead><tbody>{[...days].reverse().map(day => <tr key={day.date}>
        <th scope="row">{day.date}</th><ObservedTrophies value={day.trophies} change={day.delta} observedAt={day.observedAt}/>
        <td>{scoreText(day.globalRank)}</td><ObservedTrophies value={day.baselineTrophies} change={day.baselineDelta} observedAt={day.baselineObservedAt}/>
        <td>{scoreText(day.baselineGlobalRank)}</td></tr>)}</tbody></table></div>)}
  </details>;
}
