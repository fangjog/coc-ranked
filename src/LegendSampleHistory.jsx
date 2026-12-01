import { useEffect, useMemo, useRef, useState } from "react";
import LegendBandOverview from "./LegendBandOverview.jsx";
import "./legend-sample-history.css";

export function battlePeriod({ mode, anchor, from, to }) {
  if (mode === "range") {
    if (!from || !to || from > to) throw new Error("请选择有效的起止日期。");
    return { from, to };
  }
  if (!anchor) throw new Error("请选择联赛日。");
  if (mode === "day") return { from: anchor, to: anchor };
  const monday = new Date(anchor + "T00:00:00Z");
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  const start = monday.toISOString().slice(0, 10);
  monday.setUTCDate(monday.getUTCDate() + 6);
  return { from: start, to: monday.toISOString().slice(0, 10) };
}

export function overviewSnapshot(files) {
  return files.find(f => f.settledComplete && f.settledBattleDate) ?? files[0];
}

export function latestBattleDay(files) {
  const snapshot = overviewSnapshot(files);
  return snapshot?.settledComplete
    ? snapshot.settledBattleDate
    : files.map(f => f.latestBattleDate).filter(Boolean).sort().at(-1) || files[0]?.date;
}

function HistoryOverview({ defaultDay, revision, onLookupPlayer }) {
  const [editedDates, setEditedDates] = useState(null);
  const [appliedDates, setAppliedDates] = useState(null);
  const draft = editedDates ?? { mode: "day", anchor: defaultDay, from: defaultDay, to: defaultDay };
  const period = useMemo(() => appliedDates ?? { from: defaultDay, to: defaultDay }, [appliedDates, defaultDay]);
  const [error, setError] = useState("");
  function edit(patch) {
    setEditedDates({ ...draft, ...patch });
    setError("");
  }
  function apply(event) {
    event.preventDefault();
    try {
      setAppliedDates(battlePeriod(draft));
      setError("");
    } catch (e) { setError(e.message); }
  }
  const dateFilter = <form className="band-input history-dates" aria-label="战报日期" onSubmit={apply}>
    <select aria-label="日期范围" value={draft.mode} onChange={e => edit({ mode: e.target.value })}>
      <option value="day">单日</option><option value="week">整周</option><option value="range">日期范围</option>
    </select>
    {draft.mode === "range" ? <>
      <label>开始日期<input type="date" required max={draft.to || undefined} value={draft.from} onChange={e => edit({ from: e.target.value })}/></label>
      <label>结束日期<input type="date" required min={draft.from || undefined} value={draft.to} onChange={e => edit({ to: e.target.value })}/></label>
    </> : <label>{draft.mode === "week" ? "周内日期" : "联赛日"}<input type="date" required value={draft.anchor}
      onChange={e => edit({ anchor: e.target.value, from: e.target.value, to: e.target.value })}/></label>}
    <button type="submit">查询</button>
    {error && <span role="alert" className="feedback error">{error}</span>}
  </form>;
  return <LegendBandOverview key={period.from + "/" + period.to} period={period} dateFilter={dateFilter}
    revision={revision} onLookupPlayer={onLookupPlayer}/>;
}

export default function LegendSampleHistory({ syncIfEmpty, onLookupPlayer }) {
  const [revision, setRevision] = useState(0);
  const [catalog, setCatalog] = useState(null);
  const [sync, setSync] = useState(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [visitedHistory, setVisitedHistory] = useState(false);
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
  const latest = overviewSnapshot(catalog?.files ?? []);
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
  return <section className="legend-history" aria-label={historyOpen ? "历史查询" : "万人杯段总览"}>
    <header className="legend-board-header">
      <h2>{historyOpen ? "传奇 I · 历史查询" : "传奇 I · 万人杯段总览"}</h2>
      <div className="legend-board-controls">
        {latest && <button type="button" onClick={() => { setVisitedHistory(true); setHistoryOpen(!historyOpen); }}>
          {historyOpen ? "返回杯段总览" : "历史查询"}
        </button>}
        <button type="button" disabled={busy || sync?.busy} onClick={() => setRevision(x => x + 1)}>刷新本地</button>
        <button type="button" disabled={busy || sync?.busy} onClick={() => synchronize(false)}>{sync?.busy ? "同步中…" : "同步归档"}</button>
      </div>
    </header>
    {sync?.message && <p className="feedback" role="status">{sync.message}</p>}
    {sync?.error && <p className="feedback error" role="alert">{sync.error}</p>}
    {busy && <p role="status">正在读取归档目录…</p>}
    {!busy && catalog?.error && <p className="feedback error" role="alert">{catalog.error}</p>}
    {!busy && catalog?.files?.length === 0 && <div className="empty-card"><p>本机暂无传奇 I 采集归档。</p></div>}
    {latest && <div hidden={historyOpen}><LegendBandOverview date={latest.date} files={catalog.files} revision={catalog.revision} onLookupPlayer={onLookupPlayer}/></div>}
    {latest && visitedHistory && <div hidden={!historyOpen}><HistoryOverview defaultDay={latestBattleDay(catalog.files)}
      revision={catalog.revision} onLookupPlayer={onLookupPlayer}/></div>}
  </section>;
}
