import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import LegendBandOverview from "./LegendBandOverview.jsx";
import { CollectionProgress, useLegendCollection } from "./LegendCollection.jsx";
import ArchiveDatePicker from "./ArchiveDatePicker.jsx";
import { emptyFilters } from "./PlayerFilters.jsx";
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

export function availableBattleDays(files) {
  return [...new Set(files.flatMap(file => file.battleDates ?? []))].sort();
}

export function latestBattleDay(files, days = availableBattleDays(files)) {
  return files.find(file => file.settledComplete && days.includes(file.settledBattleDate))?.settledBattleDate ?? days.at(-1);
}

function HistoryOverview({ files, initialDay, revision, ...overviewProps }) {
  // A late defender observation can move to the next league day when a second archive identifies the attack.
  const [empty, setEmpty] = useState(null);
  const days = useMemo(() => availableBattleDays(files).filter(day => empty?.revision !== revision || !empty.days.includes(day)), [files, empty, revision]);
  const onEmptyDay = useCallback(day => {
    setEmpty(previous => ({ revision, days: [...(previous?.revision === revision ? previous.days : []), day] }));
  }, [revision]);
  const defaultDay = days.includes(initialDay) ? initialDay : latestBattleDay(files, days);
  const defaultDates = useMemo(() => ({ mode: "day", anchor: defaultDay, from: defaultDay, to: defaultDay }), [defaultDay]);
  const [editedDates, setEditedDates] = useState(null);
  const [appliedDates, setAppliedDates] = useState(null);
  const isAvailable = dates => dates && (dates.mode === "range"
    ? days.includes(dates.from) && days.includes(dates.to) : days.includes(dates.anchor));
  const draft = isAvailable(editedDates) ? editedDates : defaultDates;
  const selected = isAvailable(appliedDates) ? appliedDates : defaultDates;
  const period = useMemo(() => defaultDay ? battlePeriod(selected) : null, [selected, defaultDay]);
  const [error, setError] = useState("");
  function edit(patch) {
    setEditedDates({ ...draft, ...patch });
    setError("");
  }
  function apply(event) {
    event.preventDefault();
    try {
      if (!isAvailable(draft)) throw new Error("所选日期没有归档战报。");
      battlePeriod(draft);
      setAppliedDates(draft);
      setError("");
    } catch (e) { setError(e.message); }
  }
  const dateFilter = <form className="band-input history-dates" aria-label="战报日期" onSubmit={apply}>
    <select aria-label="日期范围" value={draft.mode} onChange={e => edit({ mode: e.target.value })}>
      <option value="day">单日</option><option value="week">整周</option><option value="range">日期范围</option>
    </select>
    {draft.mode === "range" ? <>
      <ArchiveDatePicker label="开始日期" value={draft.from} days={days} max={draft.to} onChange={from => edit({ from })}/>
      <ArchiveDatePicker label="结束日期" value={draft.to} days={days} min={draft.from} onChange={to => edit({ to })}/>
    </> : <ArchiveDatePicker label={draft.mode === "week" ? "周内日期" : "联赛日"} value={draft.anchor} days={days}
      onChange={anchor => edit({ anchor, from: anchor, to: anchor })}/>}
    <button type="submit" disabled={!period}>查询</button>
    {error && <span role="alert" className="feedback error">{error}</span>}
  </form>;
  if (!period) return <>{dateFilter}<p className="empty-card">暂无已归档的攻防战报。</p></>;
  return <LegendBandOverview key={period.from + "/" + period.to} period={period} dateFilter={dateFilter}
    revision={revision} {...overviewProps} onEmptyDay={onEmptyDay}/>;
}

export default function LegendSampleHistory({ syncIfEmpty, onLookupPlayer }) {
  const [revision, setRevision] = useState(0);
  const [catalog, setCatalog] = useState(null);
  const [sync, setSync] = useState(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [visitedHistory, setVisitedHistory] = useState(false);
  const [overviewDay, setOverviewDay] = useState(null);
  const [playerFilters, setPlayerFilters] = useState(emptyFilters);
  const triedAutoSync = useRef(false);
  const refreshCatalog = useCallback(() => setRevision(x => x + 1), []);
  const collection = useLegendCollection(refreshCatalog);
  const collecting = collection.starting || collection.running;
  const complete = collection.status?.state === "complete";
  useEffect(() => {
    let active = true;
    window.cocApp.listLegendSamples(visitedHistory).then(files => {
      if (active) setCatalog({ revision, files });
    }).catch(e => {
      if (active) setCatalog({ revision, error: e.message || "读取归档目录失败。" });
    });
    return () => { active = false; };
  }, [revision, visitedHistory]);
  const busy = catalog?.revision !== revision;
  const latest = overviewSnapshot(catalog?.files ?? []);
  const settled = (catalog?.files ?? []).filter(file => file.settledComplete && file.settledBattleDate);
  const snapshot = settled.find(file => file.settledBattleDate === overviewDay) ?? latest;
  const dayPicker = snapshot?.settledComplete && snapshot.settledBattleDate && <ArchiveDatePicker label="联赛日" value={snapshot.settledBattleDate}
    days={settled.map(file => file.settledBattleDate)} onChange={setOverviewDay}/>;
  useEffect(() => {
    if (!syncIfEmpty || collecting || catalog?.files?.length !== 0 || triedAutoSync.current) return;
    triedAutoSync.current = true;
    void synchronize(true);
  }, [syncIfEmpty, collecting, catalog]);
  async function synchronize(latestOnly) {
    setSync({ busy: true });
    try {
      const { downloaded } = await window.cocApp.syncLegendSamples(latestOnly);
      setSync({ message: downloaded ? "已下载 " + downloaded + " 份归档。" : "本地归档已是最新。" });
      refreshCatalog();
    } catch (e) { setSync({ error: e.message || "从 GitHub 同步归档失败。" }); }
  }
  return <section className="legend-history" aria-label={historyOpen ? "历史查询" : "万人杯段总览"}>
    <header className="legend-board-header">
      <h2>{historyOpen ? "传奇 I · 历史查询" : "传奇 I · 万人杯段总览"}</h2>
      <div className="legend-board-controls">
        {latest && <button type="button" onClick={() => { setVisitedHistory(true); setHistoryOpen(!historyOpen); }}>
          {historyOpen ? "返回杯段总览" : "历史查询"}
        </button>}
        <button type="button" disabled={busy || sync?.busy} onClick={refreshCatalog}>刷新本地</button>
        <button type="button" disabled={busy || sync?.busy || collecting} onClick={() => synchronize(false)}>{sync?.busy ? "同步中…" : "同步归档"}</button>
        <button type="button" className={complete ? undefined : "primary"} disabled={collecting || complete || sync?.busy}
          onClick={collection.start}>{collecting ? "采集中…" : complete ? "已采集" : collection.retry ? "重新采集" : "开始采集"}</button>
      </div>
    </header>
    <CollectionProgress {...collection}/>
    {sync?.message && <p className="feedback" role="status">{sync.message}</p>}
    {sync?.error && <p className="feedback error" role="alert">{sync.error}</p>}
    {busy && <p role="status">正在读取归档目录…</p>}
    {!busy && catalog?.error && <p className="feedback error" role="alert">{catalog.error}</p>}
    {!busy && catalog?.files?.length === 0 && <div className="empty-card"><p>本机暂无传奇 I 采集归档。</p></div>}
    {latest && <div hidden={historyOpen}><LegendBandOverview date={snapshot.date} snapshotDayPicker={dayPicker}
      active={!historyOpen} files={catalog.files} revision={catalog.revision} onLookupPlayer={onLookupPlayer}
      playerFilters={playerFilters} onPlayerFilters={setPlayerFilters}/></div>}
    {latest && visitedHistory && <div hidden={!historyOpen}>{catalog.files.some(file => !Array.isArray(file.battleDates))
      ? <p role="status">正在读取战报日期…</p> : <HistoryOverview files={catalog.files} initialDay={snapshot.settledBattleDate}
      revision={catalog.revision} onLookupPlayer={onLookupPlayer} active={historyOpen}
      playerFilters={playerFilters} onPlayerFilters={setPlayerFilters}/>}</div>}
  </section>;
}
