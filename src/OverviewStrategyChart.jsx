import { useId, useMemo, useState } from "react";
import ArmyLineup, { ArmyAttribution, ArmyTroopPreview } from "./ArmyLineup.jsx";
import { styleColors } from "./strategy-search.mjs";
import "./overview-strategy-chart.css";

const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const number = new Intl.NumberFormat("zh-CN");

function StrategyDetails({ entry, total, id, onLookupPlayer, onArchivePlayer, defense }) {
  const leader = entry.topPlayers[0];
  const lineups = entry.lineups ?? [];
  return <section id={id} className="overview-strategy-details" aria-label="流派详情">
    <div className="overview-strategy-summary">
      <div className="overview-strategy-title">
        <h4><i style={{ background: styleColors(entry.strategy).pointColor }} />{entry.strategy}</h4>
        <small>{number.format(entry.playerCount)} 名玩家</small>
      </div>
      <dl>
        <div><dt>出场率</dt><dd>{percent.format(entry.scoredCount / total)}
          <small>{number.format(entry.scoredCount)} / {number.format(total)} 场</small></dd></div>
        <div><dt>{defense ? "被三星率" : "三星率"}</dt><dd>{percent.format(entry.threeStarRate)}
          <small>{number.format(entry.threeStarCount)} / {number.format(entry.scoredCount)} 场三星</small></dd></div>
        {leader && <div className="overview-strategy-leader"><dt>{defense ? "受袭玩家" : "流派第一"}</dt><dd>
          <button className="legend-player-button" type="button" disabled={!onLookupPlayer && !onArchivePlayer}
            onClick={() => onArchivePlayer ? onArchivePlayer(leader, entry.strategy, defense ? "defense" : "attack") : onLookupPlayer?.(leader.playerTag)}>{leader.playerName || leader.playerTag}</button>
          <small>{leader.threeStarCount} / {leader.scoredCount} 场{defense ? "被三星" : "三星"}</small></dd></div>}
      </dl>
    </div>
    {lineups.length ? <div className="overview-strategy-armies">
      <h5>实战配兵</h5>
      {lineups.map(sample => <div key={sample.playerTag + ":" + JSON.stringify(sample.army)} className="overview-strategy-army">
        <div className="overview-army-source">{sample.rank != null && <span>#{sample.rank}</span>}
          <button type="button" className="legend-player-button" disabled={!onLookupPlayer && !(onArchivePlayer && sample.rank != null)}
            onClick={() => onArchivePlayer && sample.rank != null ? onArchivePlayer(sample, entry.strategy, "attack") : onLookupPlayer?.(sample.playerTag)}>{sample.playerName || sample.playerTag}</button>
        </div>
        <ArmyLineup army={sample.army} label={`${entry.strategy} · ${sample.playerName || sample.playerTag}的配兵`} />
      </div>)}
      <ArmyAttribution />
    </div> : <p className="overview-army-empty">暂无已收录配兵</p>}
  </section>;
}

export default function OverviewStrategyChart({ strategies, total, onOpenStrategies, onLookupPlayer, onSelectStrategy, onArchivePlayer, defense = false }) {
  const [metric, setMetric] = useState("usage");
  const [selectedName, setSelectedName] = useState(null);
  const detailsId = useId();
  const byRate = metric === "rate";
  const rows = useMemo(() => byRate ? strategies.toSorted((a, b) =>
    b.threeStarRate - a.threeStarRate || b.scoredCount - a.scoredCount || a.strategy.localeCompare(b.strategy, "zh-CN"))
    : strategies, [byRate, strategies]);
  const selected = rows.find(row => row.strategy === selectedName) ?? rows[0];
  if (!selected || !total) return null;
  const rateLabel = defense ? "被三星率" : "三星率";
  const label = byRate ? rateLabel : "出场率";
  const max = byRate ? 1 : rows[0].scoredCount / total;
  const step = [.005, .01, .025, .05, .1, .2, .25].find(value => value * 5 >= max);
  const divisions = Math.max(1, Math.ceil(max / step - 1e-9));
  const ticks = Array.from({ length: divisions + 1 }, (_, i) => i);
  function moveFocus(event, index) {
    let next;
    switch (event.key) {
      case "ArrowRight": next = (index + 1) % rows.length; break;
      case "ArrowLeft": next = (index + rows.length - 1) % rows.length; break;
      case "Home": next = 0; break;
      case "End": next = rows.length - 1; break;
      default: return;
    }
    event.preventDefault();
    event.currentTarget.parentElement.querySelectorAll("button[data-strategy]")[next].focus();
  }
  return <section className="overview-strategy-chart" aria-label="流派统计">
    <header className="overview-chart-heading">
      <h3>流派统计</h3>
      <div className="overview-chart-actions">
        <div className="metric-control" role="group" aria-label="统计指标">
          <button type="button" aria-pressed={!byRate} onClick={() => setMetric("usage")}>出场率</button>
          <button type="button" aria-pressed={byRate} onClick={() => setMetric("rate")}>{rateLabel}</button>
        </div>
        {onOpenStrategies && <button type="button" onClick={onOpenStrategies}>流派排行 ↗</button>}
      </div>
    </header>
    <div className="overview-chart-plot">
      <div className="overview-chart-axis" aria-hidden="true">
        {ticks.map(i => <span key={i} style={{ bottom: `${100 * i / divisions}%` }}>{percent.format(i * step)}</span>)}
      </div>
      <div className="overview-chart-scroll">
        <div className="overview-chart-columns" role="group" aria-label={`各流派${label}`}
          style={{ gridTemplateColumns: `repeat(${rows.length}, minmax(0, 1fr))`, minWidth: rows.length * 64 }}>
          <div className="overview-chart-grid" aria-hidden="true">
            {ticks.map(i => <i key={i} style={{ bottom: `${100 * i / divisions}%` }} />)}
          </div>
          {rows.map((entry, index) => {
            const active = entry.strategy === selected.strategy;
            const value = byRate ? entry.threeStarRate : entry.scoredCount / total;
            const select = () => setSelectedName(entry.strategy);
            return <button type="button" className="overview-strategy-column" key={entry.strategy}
              data-strategy={entry.strategy} aria-label={`${entry.strategy}，${label} ${percent.format(value)}`}
              aria-pressed={active} aria-controls={detailsId} tabIndex={active ? 0 : -1}
              onPointerEnter={event => { if (event.pointerType !== "touch") select(); }}
              onFocus={select} onClick={() => { select(); onSelectStrategy?.(entry.strategy); }} onKeyDown={event => moveFocus(event, index)}
              style={{ "--strategy-color": styleColors(entry.strategy).pointColor }}>
              <span className="overview-strategy-bar" aria-hidden="true" style={{
                height: `${100 * value / (divisions * step)}%`, minHeight: value > 0 ? 2 : 0,
              }}><strong>{percent.format(value)}</strong></span>
              <span className="overview-strategy-label" aria-hidden="true">
                <ArmyTroopPreview army={entry.lineups?.[0]?.army} /><span>{entry.strategy}</span>
              </span>
            </button>;
          })}
        </div>
      </div>
    </div>
    <StrategyDetails entry={selected} total={total} id={detailsId} onLookupPlayer={onLookupPlayer} onArchivePlayer={onArchivePlayer} defense={defense} />
  </section>;
}
