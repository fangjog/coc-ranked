import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import ArmyLineup, { ArmyAttribution, ArmyTroopPreview } from "./ArmyLineup.jsx";
import { styleColors } from "./strategy-search.mjs";
import "./overview-strategy-chart.css";

const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const number = new Intl.NumberFormat("zh-CN");

function WinnersButton({ players, strategy, onOpen }) {
  return <>{percent.format(players[0].threeStarRate)}
    <button type="button" className="overview-winners-toggle" aria-haspopup="dialog"
      aria-label={`${strategy} · 查看 ${number.format(players.length)} 名最高三星率玩家`}
      onClick={() => onOpen(strategy)}>{number.format(players.length)} {players.length > 1 ? "人并列" : "人"} <span aria-hidden="true">›</span></button>
  </>;
}

function HighestRatePlayers({ players, strategy, onLookupPlayer, onArchivePlayer, onClose }) {
  const ref = useRef(null);
  const scroller = useRef(null);
  const titleId = useId();
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const pages = Math.ceil(players.length / pageSize);
  const current = Math.min(page, pages);
  const start = (current - 1) * pageSize;
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useLayoutEffect(() => { scroller.current.scrollTop = 0; }, [current]);
  return <dialog ref={ref} className="overview-leader-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="overview-leader-heading">
      <div><h4 id={titleId}>{strategy} · 最高三星率玩家</h4>
        <p><strong>{percent.format(players[0].threeStarRate)}</strong><span>{number.format(players.length)} 名玩家</span></p></div>
      <button type="button" className="overview-leader-close" aria-label="关闭名单" onClick={onClose}>×</button>
    </header>
    <div ref={scroller} className="overview-leader-scroll">
    <table><thead><tr><th scope="col">玩家</th><th scope="col">三星场次 / 有效进攻</th></tr></thead>
      <tbody>{players.slice(start, start + pageSize).map(player => <tr key={player.playerTag}>
        <th scope="row"><button className="legend-player-button" type="button" disabled={!onLookupPlayer && !onArchivePlayer}
          onClick={() => onLookupPlayer ? onLookupPlayer(player.playerTag) : onArchivePlayer?.(player, strategy, "attack")}>
          <span>{player.playerName || player.playerTag}</span>
          {player.playerName && player.playerName !== player.playerTag && <small>{player.playerTag}</small>}</button></th>
        <td>{number.format(player.threeStarCount)} / {number.format(player.scoredCount)}</td>
      </tr>)}</tbody>
    </table></div>
    {pages > 1 && <footer className="overview-leader-pages">
      <button type="button" disabled={current === 1} onClick={() => setPage(current - 1)}>上一页</button>
      <span aria-live="polite">{current} / {pages}</span>
      <button type="button" disabled={current === pages} onClick={() => setPage(current + 1)}>下一页</button>
    </footer>}
  </dialog>;
}

function StrategyDetails({ entry, total, id, onLookupPlayer, onArchivePlayer, onShowWinners, defense }) {
  const leader = entry.topPlayers[0];
  const winners = entry.highestRatePlayers;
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
        <div><dt>三星率</dt><dd>{percent.format(entry.threeStarRate)}
          <small>{number.format(entry.threeStarCount)} / {number.format(entry.scoredCount)} 场三星</small></dd></div>
        {!defense && (winners?.length > 0 ? <div className="overview-strategy-leader"><dt>最高三星率</dt><dd>
          <WinnersButton players={winners} strategy={entry.strategy} onOpen={onShowWinners}/>
        </dd></div> : leader && <div className="overview-strategy-leader"><dt>流派第一</dt><dd>
          <button className="legend-player-button" type="button" disabled={!onLookupPlayer && !onArchivePlayer}
            onClick={() => onLookupPlayer ? onLookupPlayer(leader.playerTag) : onArchivePlayer?.(leader, entry.strategy, "attack")}>{leader.playerName || leader.playerTag}</button>
          <small>{leader.threeStarCount} / {leader.scoredCount} 场三星</small></dd></div>)}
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

function AllStrategies({ rows, total, id, defense, onSelect, onShowWinners }) {
  const threeStars = rows.reduce((sum, row) => sum + row.threeStarCount, 0);
  return <section id={id} className="overview-strategy-details" aria-label="全部流派">
    <div className="overview-all-heading"><h4>全部流派</h4>
      <span>{number.format(rows.length)} 种流派 · {number.format(total)} 场有效进攻 · 三星率 {percent.format(threeStars / total)}</span>
    </div>
    <div className="overview-all-scroll"><table className="overview-all-table">
      <thead><tr><th scope="col">流派</th><th scope="col">{defense ? "遇到该流派的玩家" : "使用玩家"}</th><th scope="col">有效进攻</th>
        <th scope="col">出场率</th><th scope="col">三星率</th>{!defense && <th scope="col">最高三星率</th>}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.strategy}>
          <th scope="row"><button className="legend-player-button" type="button" onClick={() => onSelect(row.strategy)}>{row.strategy}</button></th>
          <td>{number.format(row.playerCount)}</td><td>{number.format(row.scoredCount)}</td>
          <td>{percent.format(row.scoredCount / total)}</td><td>{percent.format(row.threeStarRate)}</td>
          {!defense && <td>{row.highestRatePlayers?.length ? <WinnersButton players={row.highestRatePlayers}
            strategy={row.strategy} onOpen={onShowWinners}/> : "—"}</td>}
        </tr>)}</tbody>
    </table></div>
  </section>;
}

export default function OverviewStrategyChart({ strategies, total, selectedStrategy, onOpenStrategies, onLookupPlayer, onSelectStrategy, onArchivePlayer, defense = false }) {
  const [metric, setMetric] = useState("usage");
  const [previewName, setPreviewName] = useState(null);
  const [winnersName, setWinnersName] = useState(null);
  const plot = useRef(null);
  const detailsId = useId();
  const byRate = metric === "rate";
  const rows = useMemo(() => byRate ? strategies.toSorted((a, b) =>
    b.threeStarRate - a.threeStarRate || b.scoredCount - a.scoredCount || a.strategy.localeCompare(b.strategy, "zh-CN"))
    : strategies, [byRate, strategies]);
  const controlled = selectedStrategy !== undefined;
  const selected = controlled ? rows.find(row => row.strategy === selectedStrategy) : rows.find(row => row.strategy === previewName) ?? rows[0];
  const winners = winnersName && rows.find(row => row.strategy === winnersName)?.highestRatePlayers;
  if (!rows.length || !total) return null;
  const rateLabel = "三星率";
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
        {controlled && selected && <button type="button" onClick={() => onSelectStrategy(null)}>显示全部流派</button>}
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
        <div className="overview-chart-columns" ref={plot} role="group" aria-label={`各流派${label}`}
          style={{ gridTemplateColumns: `repeat(${rows.length}, minmax(0, 1fr))`, minWidth: rows.length * 64 }}>
          <div className="overview-chart-grid" aria-hidden="true">
            {ticks.map(i => <i key={i} style={{ bottom: `${100 * i / divisions}%` }} />)}
          </div>
          {rows.map((entry, index) => {
            const active = entry === selected;
            const value = byRate ? entry.threeStarRate : entry.scoredCount / total;
            const preview = () => { if (!controlled) setPreviewName(entry.strategy); };
            return <button type="button" className="overview-strategy-column" key={entry.strategy}
              data-strategy={entry.strategy} aria-label={`${entry.strategy}，${label} ${percent.format(value)}`}
              aria-pressed={active} aria-controls={detailsId} tabIndex={active || (!selected && index === 0) ? 0 : -1}
              onPointerEnter={event => { if (event.pointerType !== "touch") preview(); }}
              onFocus={preview} onClick={() => { preview(); onSelectStrategy?.(controlled && active ? null : entry.strategy); }} onKeyDown={event => moveFocus(event, index)}
              style={{ "--strategy-color": styleColors(entry.strategy).pointColor }}>
              <span className="overview-strategy-bar" aria-hidden="true" style={{
                height: `${100 * value / (divisions * step)}%`, minHeight: value > 0 ? 2 : 0,
              }}><strong>{percent.format(value)}</strong></span>
              <span className="overview-strategy-label" aria-hidden="true">
                <ArmyTroopPreview army={entry.lineups?.[0]?.army} /><span>{entry.strategy}</span>
              </span>
              {controlled && <span className="overview-bar-hint" aria-hidden="true">
                {entry.strategy}<br/>出场率 {percent.format(entry.scoredCount / total)}<br/>三星率 {percent.format(entry.threeStarRate)}
              </span>}
            </button>;
          })}
        </div>
      </div>
    </div>
    {selected ? <StrategyDetails key={selected.strategy} entry={selected} total={total} id={detailsId} onLookupPlayer={onLookupPlayer}
      onArchivePlayer={onArchivePlayer} onShowWinners={setWinnersName} defense={defense}/> :
      <AllStrategies id={detailsId} rows={rows} total={total} defense={defense} onShowWinners={setWinnersName}
        onSelect={name => {
          onSelectStrategy(name);
          Array.from(plot.current.querySelectorAll("button[data-strategy]")).find(button => button.dataset.strategy === name)?.focus();
        }}/>}
    {!defense && winners?.length > 0 && <HighestRatePlayers key={winnersName} players={winners} strategy={winnersName}
      onLookupPlayer={onLookupPlayer} onArchivePlayer={onArchivePlayer} onClose={() => setWinnersName(null)}/>}
  </section>;
}
