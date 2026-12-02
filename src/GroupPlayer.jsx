import { useId, useLayoutEffect, useRef, useState } from "react";
import BattleLog, { BattleDirections } from "./BattleLog.jsx";
import { useReportBack } from "./ReportDialog.jsx";
import { attackEquipmentIds } from "../insights.mjs";
import "./temporary-player.css";

// Keep the originating list mounted during a member drill-down so its sort,
// equipment selection and scroll position are available on return.
export function useGroupRecordNavigation(view, setView, visible = true) {
  const [focus, setFocus] = useState(null);
  function selectView(next) {
    if (next === view) return;
    setFocus(null);
    setView(next);
  }
  function openRecords(playerTag, kind = "attacks", equipment = null) {
    const trigger = document.activeElement;
    const layer = trigger?.closest(".drill-layer");
    setFocus({ playerTag, kind, equipment, from: view, trigger, layer, scrollTop: layer?.scrollTop });
    setView("records");
  }
  function returnToList() {
    selectView(focus.from);
    requestAnimationFrame(() => {
      if (focus.trigger?.isConnected) focus.trigger.focus({ preventScroll: true });
      if (focus.layer?.isConnected) focus.layer.scrollTop = focus.scrollTop;
    });
  }
  function keep(viewId) {
    return view === viewId || (view === "records" && focus?.from === viewId);
  }
  const goBack = useReportBack(visible && view === "records" && focus?.from ? returnToList : null);
  return { focus, selectView, openRecords, returnToList: goBack, keep };
}

function initialPlayer(players, focus, selectedTag) {
  const tags = new Set(players.map((row) => row.playerTag));
  return [focus?.playerTag, selectedTag].find((tag) => tag && tags.has(tag)) ?? players[0]?.playerTag ?? "";
}

// Weekly attack and defense records for any member of the ranked group.
export default function GroupPlayer({ standings, groupBattles, battleViews, isSample, onLookupPlayer,
  onOpenProfile, onReturn, focus, missingRecords = "本次战报暂无该组员的逐场明细。" }) {
  const players = [...standings].sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity));
  const [playerTag, setPlayerTag] = useState(() => initialPlayer(players, focus, battleViews?.playerTag));
  const [kind, setKind] = useState(focus?.kind ?? "attacks");
  const selectId = useId();
  const logId = useId();
  const picker = useRef(null);
  useLayoutEffect(() => {
    if (focus) picker.current?.focus();
  }, [focus]);

  let empty = "";
  if (battleViews?.personalOnly) empty = "传奇 I 没有排位小组，本人的战绩可在进攻和防守页查看。";
  else if (!players.length) empty = isSample ? "示例未包含小组成员。" : "官方 API 本次未返回该小组的成员排名。";
  if (empty) return <section className="empty-card" aria-label="玩家记录"><p>{empty}</p></section>;

  const standing = players.find((row) => row.playerTag === playerTag) ?? players[0];
  const battles = groupBattles?.[standing.playerTag] ??
    (standing.playerTag === battleViews?.playerTag && Array.isArray(battleViews.attacks) ? battleViews : null);
  const equipment = focus?.playerTag === standing.playerTag && focus.equipment?.ids?.length ? focus.equipment : null;
  const rowBadge = equipment && kind === "attacks" ? (row) => {
    const gear = attackEquipmentIds(row.army);
    return equipment.ids.every((id) => gear.has(id)) ? `带${equipment.name}` : null;
  } : undefined;
  const views = {
    playerTag: standing.playerTag,
    playerName: standing.playerName || battles?.playerName,
    attacks: battles?.attacks ?? [],
    defenses: battles?.defenses ?? [],
    defenseTrophyMode: battleViews?.defenseTrophyMode,
    standing,
  };

  return (
    <section className="group-player" aria-label="玩家记录">
      <div className="legend-player-day-bar group-player-bar query-card">
        <label htmlFor={selectId}>
          查看玩家
          <select id={selectId} ref={picker} value={standing.playerTag} onChange={(event) => setPlayerTag(event.target.value)}>
            {players.map((row) => (
              <option key={row.playerTag} value={row.playerTag}>
                {[Number.isFinite(row.rank) && `第 ${row.rank} 名`, row.playerName, row.playerTag].filter(Boolean).join(" · ")
                  + (row.playerTag === battleViews?.playerTag ? "（本人）" : "")}
              </option>
            ))}
          </select>
        </label>
        {battles && <BattleDirections battles={views} kind={kind} setKind={setKind} logId={logId} standing={standing} />}
        {onOpenProfile && <button type="button" onClick={() => onOpenProfile(standing.playerTag)}>个人战报</button>}
        {focus?.from && onReturn && <button type="button" onClick={onReturn}>
          {focus.from === "equipment" ? "返回装备筛选" : "返回小组排名"}
        </button>}
      </div>
      <div id={logId}>
        {battles ? <BattleLog key={standing.playerTag + kind} kind={kind} battleViews={views} isSample={isSample}
          standings={standings} officialStanding={standing} onLookupPlayer={onLookupPlayer} rowBadge={rowBadge} />
          : missingRecords && <div className="empty-card">{missingRecords}</div>}
      </div>
    </section>
  );
}
