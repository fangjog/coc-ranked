import { useId, useState } from "react";
import ArmyLineup, { ArmyAttribution, hasLineup } from "./ArmyLineup.jsx";
import { CompactSort, compareRows, SortHeader, StandingSummary, Trophy } from "./Standings.jsx";
import { formatDuration, formatTime } from "./battle-time.mjs";
import { DEFENSE_TOP_N, defenseRanks } from "../insights.mjs";

const formatNumber = new Intl.NumberFormat("zh-CN");

export const battleDirections = { attacks: "进攻", defenses: "防守" };
const dailyLimit = 8;

export function BattleDirections({ battles, kind, setKind, logId, daily = false, standing }) {
  return (
    <div className="metric-control legend-player-directions" role="group" aria-label="对战方向">
      {Object.entries(battleDirections).map(([direction, label]) => {
        const count = battles[direction]?.length ?? 0;
        const groupCount = standing?.[direction === "attacks" ? "attackCount" : "defenseCount"];
        const total = daily ? `${count === 0 ? "已查到 " : ""}${count}/${dailyLimit}`
          : standing ? `榜单 ${Number.isFinite(groupCount) ? `${formatNumber.format(groupCount)} 场` : "—"} · 明细 ${formatNumber.format(count)} 场`
            : `已收录 ${count} 场`;
        return (
          <button key={direction} type="button" aria-pressed={kind === direction} aria-controls={logId}
            onClick={() => setKind(direction)}>
            {label} <span>{total}</span>
          </button>
        );
      })}
    </div>
  );
}

function battleTrophy(row, lost) {
  if (Number.isFinite(row.trophyDelta)) return row.trophyDelta;
  if (!Number.isFinite(row.trophies)) return null;
  return lost && row.trophies !== 0 ? -Math.abs(row.trophies) : row.trophies;
}

export default function BattleLog({ kind, battleViews, isSample, accountName, periodLabel = "本周", showStanding = true,
  onLookupPlayer, dailyTrophies, standings, officialStanding, recordedOnly = false, rowBadge }) {
  const headingId = useId();
  const [sort, setSort] = useState({ key: "time", ascending: false });
  const offense = kind === "attacks";
  const mode = battleViews?.defenseTrophyMode;
  const lost = !offense && mode === "lost";
  const trophyLabel = offense ? "进攻得杯" : lost ? "防守扣杯" : mode === "mixed" ? "防守杯数变动" : "防守得杯";
  const label = offense ? "进攻" : "防守";
  const lineupLabel = offense ? "己方阵容" : "对手阵容";
  const rows = battleViews?.[kind] ?? [];
  const weekly = officialStanding ?? (showStanding && !battleViews?.personalOnly ? battleViews?.standing : null);
  const weeklyCount = weekly?.[offense ? "attackCount" : "defenseCount"];
  const ranks = offense && standings?.length && !battleViews?.personalOnly ? defenseRanks(standings, mode) : null;
  const columns = [
    { key: "opponent", label: offense ? "防守方" : "进攻方", ascendingFirst: true },
    { key: "time", label: "对战时间" },
    { key: "duration", label: "用时", ascendingFirst: true },
    { key: "stars", label: "星数" },
    { key: "destruction", label: "摧毁率" },
    { key: "trophy", label: trophyLabel },
    { key: "strategy", label: "流派", ascendingFirst: true, className: "battle-strategy-cell" },
  ];
  const battleRows = rows.map((row) => {
    const timestamp = row.battleTimestamp || row.timestamp;
    const showArmy = hasLineup(row.army);
    return {
      row, timestamp, showArmy,
      time: Date.parse(timestamp || ""),
      opponent: row.opponentName || row.opponentTag || "",
      duration: row.durationSeconds,
      stars: Number.isInteger(row.stars) && row.stars >= 0 && row.stars <= 3 ? row.stars : null,
      destruction: row.destruction,
      trophy: battleTrophy(row, lost),
      strategy: row.strategy || null,
    };
  });
  battleRows.sort((a, b) => compareRows(a, b, sort.key, sort.ascending) || compareRows(a, b, "time", false));
  const knownDestruction = rows.filter((row) => Number.isFinite(row.destruction));
  const threeStars = rows.reduce((count, row) => count + Number(row.stars === 3), 0);
  const knownStars = battleRows.filter((battle) => battle.stars !== null);
  const averageStars = knownStars.length
    ? (knownStars.reduce((sum, battle) => sum + battle.stars, 0) / knownStars.length).toFixed(2)
    : "—";
  const average = knownDestruction.length
    ? (knownDestruction.reduce((sum, row) => sum + row.destruction, 0) / knownDestruction.length).toFixed(1) + "%"
    : "—";
  const partialDurations = rows.some((row) => !Number.isFinite(row.durationSeconds));
  const hasDuration = rows.some((row) => Number.isFinite(row.durationSeconds));

  return (
    <section className="battle-log" aria-labelledby={headingId}>
      <header className="report-header">
        <h2 id={headingId}>{periodLabel}{label}记录</h2>
        {battleViews?.playerTag && <p>{[accountName || battleViews.playerName, battleViews.playerTag, "时间为北京时间"].filter(Boolean).join(" · ")}</p>}
      </header>
      {showStanding && <StandingSummary battleViews={battleViews} standing={battleViews?.standing} showPlayer={false} />}
      {dailyTrophies && <dl className="battle-summary" aria-label="当日杯数">
        <div><dt>当日进攻得杯</dt><dd><Trophy value={dailyTrophies.attack} /></dd></div>
        <div><dt>当日防守扣杯</dt><dd><Trophy value={dailyTrophies.defense} /></dd></div>
        <div><dt>当日净杯</dt><dd><Trophy value={dailyTrophies.net} /></dd></div>
      </dl>}
      {rows.length === 0 ? (
        <div className="empty-card">
          <p>{isSample ? `示例没有${label}记录。` : `官方 API 本次未返回该村庄${periodLabel}的${label}记录。`}</p>
        </div>
      ) : (
        <>
          <dl className="battle-summary battle-log-stats">
            <div><dt>{weekly ? "本周小组" : recordedOnly ? "已收录" : ""}{label}场次</dt><dd>{weekly ? (Number.isFinite(weeklyCount) ? formatNumber.format(weeklyCount) : "—") : formatNumber.format(rows.length)}</dd>
              {weekly && <small>已取得 {rows.length} 场明细</small>}</div>
            <div><dt>{weekly ? "明细" : ""}{offense ? "三星场次" : "被三星场次"}</dt><dd>{formatNumber.format(threeStars)}</dd></div>
            <div><dt>{weekly ? "明细" : ""}{offense ? "平均进攻星数" : "平均被打星数"}</dt><dd>{averageStars}</dd></div>
            <div><dt>{weekly ? "明细" : ""}{offense ? "平均摧毁率" : "对手平均摧毁率"}</dt><dd>{average}</dd></div>
          </dl>
          <div className="battle-mobile-sort"><CompactSort columns={columns} sort={sort} onSort={setSort} /></div>
          <div className="battle-card">
            <table className="battle-table personal-battle-table">
              <colgroup>
                <col className="battle-player-column" /><col className="battle-time-column" />
                <col className="battle-duration-column" /><col className="battle-result-column" span={2} />
                <col className="battle-trophy-column" /><col className="battle-strategy-column" /><col />
              </colgroup>
              <thead><tr>
                {columns.map((column) => <SortHeader key={column.key} column={column} sort={sort} onSort={setSort} />)}
                <th scope="col" className="battle-army-cell">{lineupLabel}</th>
              </tr></thead>
              <tbody>
                {battleRows.map(({ row, timestamp, showArmy, opponent: name, stars, trophy, strategy }, index) => {
                  const opponent = name || "未知玩家";
                  const defenseRank = ranks?.get(row.opponentTag);
                  const topDefense = Number.isInteger(defenseRank) && defenseRank <= DEFENSE_TOP_N;
                  const canLookup = row.opponentTag && typeof onLookupPlayer === "function";
                  const badge = rowBadge?.(row);
                  const rowClass = [topDefense && "defense-top-hit", badge && "army-history-focus"].filter(Boolean).join(" ");
                  return (
                    <tr key={row.id || index} className={rowClass || undefined}>
                      <th scope="row"><span className="battle-field-label">{columns[0].label}</span>
                        {canLookup ? (
                          <button className="battle-opponent-name battle-opponent-lookup" type="button" title={opponent}
                            aria-label={`查询村庄 ${[row.opponentName, row.opponentTag].filter(Boolean).join(" ")}`}
                            onClick={() => onLookupPlayer(row.opponentTag)}>{opponent}</button>
                        ) : <span className="battle-opponent-name" title={opponent}>{opponent}</span>}
                        {row.opponentTag && row.opponentName && <small>{row.opponentTag}</small>}
                        {offense && row.recoveredFromDefense && <span className="battle-source-note" title="进攻方日志缺少这场，取自被打玩家的防守记录">取自对方防守记录</span>}
                        {defenseRank && <span className="defense-rank-badge" title="按本周小组防守得杯计算">组内防守第 {defenseRank} 名</span>}
                      </th>
                      <td><span className="battle-field-label">对战时间</span><time dateTime={timestamp || undefined}>{formatTime(timestamp)}</time></td>
                      <td><span className="battle-field-label">用时</span>{formatDuration(row.durationSeconds)}</td>
                      <td><span className="battle-field-label">星数</span>{stars !== null ? (
                        <span className="stars" aria-label={`${stars} 星`}>
                          <span aria-hidden="true">{"★".repeat(stars)}</span><span className="star-empty" aria-hidden="true">{"☆".repeat(3 - stars)}</span>
                        </span>
                      ) : "—"}</td>
                      <td><span className="battle-field-label">摧毁率</span>{Number.isFinite(row.destruction) ? row.destruction + "%" : "—"}</td>
                      <td><span className="battle-field-label">{trophyLabel}</span><Trophy value={trophy} /></td>
                      <td className="battle-strategy-cell"><span className="battle-field-label">流派</span>{strategy || "—"}</td>
                      <td className="battle-army-cell"><span className="battle-field-label">{lineupLabel}</span>
                        {badge && <span className="gear-badge">{badge}</span>}
                        {showArmy ? <ArmyLineup army={row.army} label={[strategy, lineupLabel].filter(Boolean).join(" · ")} />
                          : <span className="missing-lineup">{row.armyShareCode ? "阵容待解析" : "暂无阵容"}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {rows.some((row) => hasLineup(row.army)) && <ArmyAttribution />}
          {rows.some((row) => row.strategy) && <p className="battle-note">流派根据公开阵容推断，实际打法可能不同。</p>}
          {partialDurations && <p className="battle-note">{hasDuration ? "部分对战的用时未由官方 API 提供。" : "本次战绩没有附单场用时。"}</p>}
        </>
      )}
    </section>
  );
}
