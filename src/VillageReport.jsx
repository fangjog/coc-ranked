import { useId, useRef, useState } from "react";
import { toBlob } from "html-to-image";
import BattleLog from "./BattleLog.jsx";
import EquipmentFilter from "./EquipmentFilter.jsx";
import GroupPlayer, { useGroupRecordNavigation } from "./GroupPlayer.jsx";
import GroupReport from "./GroupReport.jsx";
import PlayerStrategyStats from "./PlayerStrategyStats.jsx";
import Standings from "./Standings.jsx";
import { formatTime } from "./battle-time.mjs";
import { themeColor } from "./theme.mjs";
import { ReportClan } from "./PlayerClan.jsx";

const labels = { meta: "小组流派", standings: "排位排名", records: "玩家记录", equipment: "装备筛选", attacks: "进攻", defenses: "防守", history: "个人历史" };

export default function VillageReport({ entry, busy, run, onOpenLegend, onLookupPlayer, onSnapshotPlayer = onLookupPlayer, onManage,
  profile, history, groupLoad, onMemberProfile, initialTab }) {
  const { payload, name, tag, loading, notice } = entry;
  const { raw, report, fetchedAt } = payload ?? {};
  const battles = raw?.battleViews;
  const personal = !!battles?.personalOnly;
  const [selected, setSelected] = useState(initialTab ?? "meta");
  const [visitedHistory, setVisitedHistory] = useState(initialTab === "history");
  const [legacyFocus, setLegacyFocus] = useState(null);
  const chart = useRef(null);
  const id = useId();
  const tabs = personal ? (history ? ["history"] : ["attacks", "defenses"]) : Object.keys(labels).filter(key => key !== "history" || history);
  const tab = tabs.includes(selected) ? selected : tabs[0];
  const records = useGroupRecordNavigation(tab, setSelected);
  const sample = report?.source === "sample";
  const statusText = loading === true ? "正在查询最新战报…" : loading || notice;
  const group = raw?.source === "api" && raw.groupTag && raw.seasonId != null && raw.week && fetchedAt
    ? { reportOwnerTag: tag, groupTag: raw.groupTag, seasonId: raw.seasonId, week: raw.week, fetchedAt } : null;
  const openProfile = onMemberProfile ?? (group && onSnapshotPlayer ? (playerTag) => onSnapshotPlayer(playerTag, group) : undefined);
  const lookupOpponent = sample ? undefined : onLookupPlayer;

  async function saveImage() {
    await document.fonts.ready;
    const node = chart.current;
    if (!node) throw new Error("当前没有可保存的流派图。");
    const blob = await toBlob(node, {
      backgroundColor: themeColor("--page", "#f4f8fa"), pixelRatio: 2, skipFonts: true,
      width: node.offsetWidth + 56, height: node.offsetHeight + 56,
      style: { padding: "28px", boxSizing: "border-box" },
      filter: (element) => element.dataset?.noExport !== "true",
    });
    if (!blob) throw new Error("无法生成图片。");
    const filename = "COC-" + (report.groupTag || "report").replace(/[^a-z0-9-]/gi, "") + (report.week ? "-" + report.week : "") + ".png";
    return window.cocApp.saveImage(new Uint8Array(await blob.arrayBuffer()), filename);
  }

  function switchTab(next) {
    if (next === "history") setVisitedHistory(true);
    records.selectView(next);
    setLegacyFocus(null);
  }
  function keyboard(event) {
    const index = tabs.indexOf(tab);
    const next = { ArrowRight: tabs[(index + 1) % tabs.length], ArrowLeft: tabs[(index + tabs.length - 1) % tabs.length],
      Home: tabs[0], End: tabs[tabs.length - 1] }[event.key];
    if (!next) return;
    event.preventDefault();
    switchTab(next);
    document.getElementById(id + next)?.focus();
  }
  return <article className="village-report">
    {profile ?? <header className="village-heading"><div>
      <h2>{name || battles?.playerName || tag || "示例村庄"}</h2>
      <div className="village-meta">{tag || battles?.playerTag}{sample ? " · 示例数据" : null}
        {entry.kind === "saved" && report && !sample && !statusText && fetchedAt && <> · 查询于 <time dateTime={fetchedAt}>{formatTime(fetchedAt)}</time></>}
        {entry.kind === "saved" && report && !personal && <ReportClan playerTag={tag} profile={raw.profile}/>}</div>
    </div><div className="export-actions">
      {report && run && <button type="button" disabled={busy} onClick={() => run("正在保存 Excel…", () => window.cocApp.downloadWorkbook(raw), "已保存 Excel。")}>导出 Excel</button>}
      {report && run && tab === "meta" && <button type="button" disabled={busy} onClick={() => run("正在生成图片…", saveImage, "已保存 PNG。")}>保存图片</button>}
    </div></header>}
    {statusText && <p className="feedback" role="status">{statusText}</p>}
    {!report && !groupLoad ? <>
      {!statusText && <p className="empty-results empty-card">暂无本周战报</p>}
      {!loading && onManage && <button type="button" onClick={onManage}>管理村庄与令牌</button>}
    </> : <>
      {tabs.length > 1 && <div className="tabs village-tabs" role="tablist" aria-label="村庄战报">
        {tabs.map((key) => <button key={key} id={id + key} type="button" role="tab" aria-selected={tab === key}
          aria-controls={id + "panel"} tabIndex={tab === key ? 0 : -1} onKeyDown={keyboard} onClick={() => switchTab(key)}>
          {labels[key]}{Array.isArray(battles?.[key]) ? " " + battles[key].length : ""}</button>)}
      </div>}
      <div className="village-content" id={id + "panel"} role={tabs.length > 1 ? "tabpanel" : undefined} aria-labelledby={tabs.length > 1 ? id + tab : undefined}>
        {groupLoad?.message && ["meta", "standings", "records", "equipment"].includes(tab) && <div className="temporary-ranking-controls">
          <span role="status">{groupLoad.message}</span>{groupLoad.retry && <button type="button" onClick={groupLoad.retry}>重新加载组员战报</button>}
        </div>}
        {tab === "meta" && report && <GroupReport report={report} reportRef={chart} battleViews={battles}/>}
        {records.keep("standings") && <div hidden={tab !== "standings"}><Standings rows={raw?.standings ?? []} battleViews={battles}
          attacks={raw?.attacks ?? report?.attacks} classifiedAttacks={report?.attacks}
          groupTag={raw?.groupTag} week={raw?.week} leagueTier={raw?.leagueTier} isSample={sample}
          showOwnResults={!groupLoad} requireFullDefenseRanks={!!groupLoad}
          focus={legacyFocus} onOpenLegend={onOpenLegend} onLookupPlayer={openProfile}
          onOpenRecords={groupLoad || raw?.groupBattles ? records.openRecords : undefined}/></div>}
        {tab === "records" && <GroupPlayer standings={raw?.standings ?? []} groupBattles={raw?.groupBattles}
          battleViews={battles} isSample={sample} focus={records.focus} onReturn={records.returnToList}
          onOpenProfile={openProfile} onLookupPlayer={lookupOpponent} missingRecords={groupLoad ? groupLoad.missingRecords : undefined}/>}
        {records.keep("equipment") && report && <div hidden={tab !== "equipment"}><EquipmentFilter attacks={raw?.attacks ?? []} classifiedAttacks={report.attacks}
          standings={raw?.standings ?? []} groupTag={raw?.groupTag} week={raw?.week} isSample={sample}
          personalOnly={personal} onOpenPlayer={(playerTag, equipment) => {
            if (raw?.groupBattles) records.openRecords(playerTag, "attacks", equipment);
            else { setLegacyFocus({ playerTag, equipment }); records.selectView("standings"); }
          }}/></div>}
        {tab === "attacks" && battles?.attacks?.length > 0 && <PlayerStrategyStats
          ranges={[{ key: "week", label: "本周", attacks: battles.attacks }]} />}
        {(tab === "attacks" || tab === "defenses") && <BattleLog key={tab} kind={tab} battleViews={battles}
          isSample={sample} accountName={name} standings={raw?.standings ?? []}
          onLookupPlayer={lookupOpponent}/>}
        {history && (visitedHistory || tab === "history") && <div hidden={tab !== "history"}>{history}</div>}
      </div>
    </>}
  </article>;
}
