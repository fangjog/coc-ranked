import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { scoreText, SortHeader, Trophy } from "./Standings.jsx";
import { formatTime } from "./battle-time.mjs";
import DailyTrophyReadings from "./DailyTrophyReadings.jsx";
import LegendSampleTrend from "./LegendSampleTrend.jsx";
import HistoryCsvButton from "./HistoryCsvButton.jsx";
import OverviewStrategyChart from "./OverviewStrategyChart.jsx";
import RankBandObservation from "./RankBandObservation.jsx";
import PlayerFilters, { emptyFilters, playerFilterCount } from "./PlayerFilters.jsx";
import "./ranked-overview.css";

const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const rate = (hits, scored) => scored > 0 ? percent.format(hits / scored) : "—";

function trophyBound(input) {
  const value = input.normalize("NFKC").trim();
  if (!value) return undefined;
  const cups = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(cups)) throw new Error("杯数须为非负整数。");
  return cups;
}

export function parseTrophyRange(lower, upper) {
  const minTrophies = trophyBound(lower);
  const maxTrophies = trophyBound(upper);
  if (minTrophies != null && maxTrophies != null && minTrophies > maxTrophies)
    throw new Error("最低杯数不能高于最高杯数。");
  return { minTrophies, maxTrophies };
}

function rangeText({ minTrophies, maxTrophies }) {
  if (minTrophies == null) return maxTrophies == null ? "全部杯段" : maxTrophies + " 杯及以下";
  if (maxTrophies == null) return minTrophies + " 杯及以上";
  return (minTrophies === maxTrophies ? minTrophies : minTrophies + "–" + maxTrophies) + " 杯";
}

function useArchiveBand(query, revision, visible = true) {
  const [response, setResponse] = useState(null);
  useEffect(() => {
    if (!visible) return;
    let active = true;
    window.cocApp.queryLegendBandOverview(query).then(data => {
      if (active) setResponse({ query, revision, data });
    }).catch(e => {
      if (active) setResponse({ query, revision, error: e.message || "读取杯段数据失败。" });
    });
    return () => { active = false; };
  }, [query, revision, visible]);
  return response;
}

function Directions({ value, onChange, personal = false }) {
  return <div className="metric-control" role="group" aria-label={personal ? "个人攻防明细" : "流派统计视角"}>
    {[["attack", personal ? "进攻记录" : "进攻"], ["defense", personal ? "防守记录" : "防守"]].map(([key, label]) =>
      <button type="button" key={key} aria-pressed={key === value}
        title={personal ? undefined : key === "attack" ? "这批玩家进攻时使用的流派" : "对手进攻这批玩家时使用的流派"}
        onClick={() => onChange(key)}>{label}</button>)}
  </div>;
}

function ArchivePlayer({ row, date, from, to, historyPeriod, minTrophies, maxTrophies, playerFilters, strategy, initialDirection, revision, onLookupPlayer }) {
  const [direction, setDirection] = useState(initialDirection);
  const selectedStrategy = direction === initialDirection ? strategy : undefined;
  const query = useMemo(() => ({ date, from, to, historyPeriod, direction, minTrophies, maxTrophies, playerFilters, strategy: selectedStrategy, playerTag: row.tag, page: 1, pageSize: 25 }),
    [date, from, to, historyPeriod, minTrophies, maxTrophies, playerFilters, selectedStrategy, direction, row.tag]);
  const response = useArchiveBand(query, revision);
  const ready = response?.query === query && response.revision === revision;
  const defenses = direction === "defense";
  const records = response?.data?.battlesRows || [];
  return <section className="archive-player-report" aria-label={row.name + "的归档战报"}>
    <div className="band-heading">
      <h4>{row.name || row.tag} · {selectedStrategy || "归档战报"}</h4><Directions personal value={direction} onChange={setDirection}/>
      {onLookupPlayer && <button type="button" onClick={() => onLookupPlayer(row.tag)}>打开村庄 ↗</button>}
    </div>
    <LegendSampleTrend player={{ tag: row.tag, date: historyPeriod ? to : date }} revision={revision}/>
    {!ready ? <p role="status">正在读取攻防明细…</p> : response.error ? <p role="alert">{response.error}</p> :
      records.length ? <table className="legend-table history-table"><thead><tr>
        {["对战时间", defenses ? "进攻方" : "防守方", "进攻流派", "星数", "摧毁率", "杯数变化"].map(label => <th key={label} scope="col">{label}</th>)}
      </tr></thead><tbody>{records.map((b, index) => {
        const tag = defenses ? b.attackerTag : b.defenderTag;
        const name = (defenses ? b.attackerName : b.defenderName) || tag || "—";
        return <tr key={[b.timestamp,b.attackerTag,b.defenderTag,index].join("|")}>
          <td>{formatTime(b.timestamp)}</td><td>{tag && onLookupPlayer ? <button className="legend-player-button" type="button" onClick={() => onLookupPlayer(tag)}>{name}</button> : name}</td>
          <td>{b.strategy || "未识别"}</td><td>{scoreText(b.stars)}</td><td>{b.destruction == null ? "—" : b.destruction + "%"}</td><td><Trophy value={b.delta}/></td>
        </tr>;
      })}</tbody></table> : <p>该时段暂无已归档的{defenses ? "防守" : "进攻"}。</p>}
  </section>;
}

function ArchivedPlayerDialog({ onClose, ...props }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className="band-player-dialog" aria-label="玩家归档战报" onCancel={event => { event.preventDefault(); onClose(); }}>
    <button type="button" className="band-dialog-close" onClick={onClose}>关闭</button>
    <ArchivePlayer {...props}/>
  </dialog>;
}

const columns = [
  { key: "rank", label: "样本名次", ascendingFirst: true }, { key: "trophies", label: "杯数" },
  { key: "attacks", label: "进攻场次" }, { key: "attackRate", label: "三星率" },
  { key: "defenses", label: "防守场次" }, { key: "defenseRate", label: "对手三星率" },
];
const attackTrophiesColumn = { key: "attackTrophies", label: "进攻得杯", title: "所选时段全部已收录进攻的得杯合计，缺少得杯记录时显示 —" };
const dailyAttackColumn = { key: "averageDailyAttack", label: "日均进攻杯", title: "仅计有完整 8 场进攻杯数的联赛日" };
const dailyNetColumn = { key: "averageDailyNet", label: "日均净杯", title: "仅计进攻和防守各有完整 8 场杯数的联赛日" };
const signedCups = new Intl.NumberFormat("zh-CN", { signDisplay: "exceptZero", maximumFractionDigits: 1 });

function RosterPages({ data, history, pending, onPage, bottom = false }) {
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const offset = (data.page - 1) * data.pageSize;
  return <nav className={"roster-pages" + (bottom ? " roster-pages-bottom" : "")} aria-label={bottom ? "表底翻页" : "表头翻页"}>
    {history && data.total > 0 && <span className="roster-range">第 {scoreText(offset + 1)}–{scoreText(offset + data.rows.length)} 位，共 {scoreText(data.total)} 人</span>}
    <button type="button" disabled={pending || data.page <= 1} onClick={() => onPage(data.page - 1)}>上一页</button>
    <span>{data.page} / {pages} 页</span>
    <button type="button" disabled={pending || data.page >= pages} onClick={() => onPage(data.page + 1)}>下一页</button>
  </nav>;
}

function RosterRate({ stars, scored, showCounts, defense }) {
  return <td>{rate(stars, scored)}
    {showCounts && scored > 0 && <small title={defense ? "对手三星场数 / 防守有星数的场数" : "进攻三星场数 / 进攻有星数的场数"}>
      {scoreText(stars)} / {scoreText(scored)} 场</small>}</td>;
}

function BandRoster({ data, query, update, pending, revision, onLookupPlayer }) {
  const [expanded, setExpanded] = useState(null);
  const heading = useRef(null);
  const returnToHeading = useRef(false);
  const history = query.historyPeriod;
  function turnPage(page) {
    returnToHeading.current = Boolean(history);
    setExpanded(null);
    update({ page });
  }
  useLayoutEffect(() => {
    if (!returnToHeading.current || pending) return;
    returnToHeading.current = false;
    heading.current?.scrollIntoView({ block: "start", inline: "nearest" });
    heading.current?.focus({ preventScroll: true });
  }, [data.page, pending]);
  const sort = { key: query.sort, ascending: query.order === "asc" };
  const attackStrategy = data.strategy && data.direction === "attack";
  const defenseStrategy = data.strategy && data.direction === "defense";
  const sortHead = (column, label = column.label) => <SortHeader key={column.key} column={{ ...column, label }} sort={sort}
    onSort={({ key, ascending }) => update({ sort: key, order: ascending ? "asc" : "desc", page: 1 })}/>;
  const title = history ? "历史玩家" : "杯段玩家";
  const singleAttackDay = history && query.direction === "attack" && query.from === query.to;
  return <section className="band-roster" aria-label={title} aria-busy={pending}>
    <div className="band-heading"><h3 ref={heading} tabIndex={-1}>{title}{(!history || !data.total) && <small> {scoreText(data.total)} 人</small>}</h3>
      {singleAttackDay && <button type="button" className="roster-perfect" aria-pressed={Boolean(query.onlyPerfectDay)}
        title="查看当天 8 次进攻各得 40 杯的玩家" disabled={pending || (!query.onlyPerfectDay && !data.perfectDayPlayers)}
        onClick={() => { setExpanded(null); update({ onlyPerfectDay: !query.onlyPerfectDay, page: 1 }); }}>
        进攻 320 杯 · {scoreText(data.perfectDayPlayers)} 人</button>}
      {query.strategy && <button type="button" onClick={() => update({ strategy: undefined, page: 1 })} aria-label="清除流派筛选">{query.strategy} ×</button>}
      <div className="band-paging">{query.historyPeriod && <HistoryCsvButton view="strategies" query={query} label="导出流派 CSV" disabled={pending || !data.identifiedScored}/>}
        <HistoryCsvButton view="bandPlayers" query={query} label={query.historyPeriod ? "导出玩家 CSV" : undefined} disabled={pending || !data.total}/>
        <RosterPages data={data} history={history} pending={pending} onPage={turnPage}/></div>
    </div>
    {data.rows.length ? <div className="legend-table-card band-table-scroll"><table className={"legend-table band-table" + (query.historyPeriod ? " period-table" : "")}>
      <thead><tr>{history ? <th scope="col" className="roster-number">序号</th> : sortHead(columns[0])}<th scope="col">玩家</th>{!history && sortHead(columns[1])}<th scope="col">常用进攻流派</th>
        {sortHead(columns[2], attackStrategy ? "本流派进攻场次" : columns[2].label)}
        {history && sortHead(attackTrophiesColumn, attackStrategy ? "全部进攻得杯" : attackTrophiesColumn.label)}
        {sortHead(dailyAttackColumn)}{sortHead(dailyNetColumn)}
        {sortHead(columns[3], attackStrategy ? "本流派进攻三星率" : history ? "进攻三星率" : columns[3].label)}
        {sortHead(columns[4], defenseStrategy ? "对阵本流派场次" : columns[4].label)}
        {sortHead(columns[5], defenseStrategy ? "本流派对手三星率" : columns[5].label)}</tr></thead>
      <tbody>{data.rows.map((row, index) => <Fragment key={row.tag}><tr>
        <td className={history ? "roster-number" : undefined}>{scoreText(history ? (data.page - 1) * data.pageSize + index + 1 : row.sampleRank)}</td><th scope="row"><button type="button" className="legend-player-button" aria-expanded={expanded === row.tag}
          onClick={() => setExpanded(expanded === row.tag ? null : row.tag)}>{row.name || row.tag}</button>{row.name && row.name !== row.tag && <small>{row.tag}</small>}</th>
        {!query.historyPeriod && <td>{scoreText(row.trophies)}</td>}<td>{row.commonStrategy || "—"}</td>
        <td>{scoreText(attackStrategy ? row.strategyCount : row.attacks)}</td>
        {history && <td><Trophy value={row.attackTrophies}/></td>}
        <td title={`完整进攻 ${row.attackDays ?? 0} 天`}>{Number.isFinite(row.averageDailyAttack) ? signedCups.format(row.averageDailyAttack) : "—"}</td>
        <td title={`完整攻防 ${row.completedDays ?? 0} 天`}>{Number.isFinite(row.averageDailyNet) ? signedCups.format(row.averageDailyNet) : "—"}</td>
        <RosterRate stars={attackStrategy ? row.strategyThreeStars : row.threeStars} scored={attackStrategy ? row.strategyCount : row.attackScored}
          showCounts={history || attackStrategy}/>
        <td>{scoreText(defenseStrategy ? row.strategyCount : row.defenses)}</td>
        <RosterRate stars={defenseStrategy ? row.strategyThreeStars : row.defenseThreeStars} scored={defenseStrategy ? row.strategyCount : row.defenseScored}
          showCounts={history || defenseStrategy} defense/>
      </tr>{expanded === row.tag && <tr><td colSpan={10}>
        <ArchivePlayer row={row} date={data.date} from={data.from} to={data.to} historyPeriod={query.historyPeriod} initialDirection={query.direction} strategy={query.strategy}
          minTrophies={query.minTrophies} maxTrophies={query.maxTrophies} playerFilters={query.playerFilters} revision={revision} onLookupPlayer={onLookupPlayer}/>
      </td></tr>}</Fragment>)}</tbody></table></div> : <p className="history-coverage">这个范围没有符合条件的已采集玩家。</p>}
    {history && data.total > 0 && <RosterPages data={data} history={history} pending={pending} onPage={turnPage} bottom/>}
  </section>;
}

export default function LegendBandOverview({ date, files, period, dateFilter, snapshotDayPicker, active = true,
  playerFilters, onPlayerFilters, revision, onLookupPlayer, onEmptyDay }) {
  const [lower, setLower] = useState("");
  const [upper, setUpper] = useState("");
  const [error, setError] = useState("");
  const [chartPlayer, setChartPlayer] = useState(null);
  const [filtersOpen, setFiltersOpen] = useState(true);
  const filterId = useId();
  const count = playerFilterCount(playerFilters);
  const [settings, setSettings] = useState({ date, playerFilters, direction: "attack", sort: period ? "attacks" : "rank", order: period ? "desc" : "asc", page: 1, pageSize: 50 });
  const query = useMemo(() => ({ ...settings,
    ...(settings.playerFilters !== playerFilters || settings.date !== date ? { strategy: undefined, onlyPerfectDay: false, page: 1 } : {}),
    playerFilters, ...(period ? { historyPeriod: true, from: period.from, to: period.to } : { date }) }), [settings, playerFilters, date, period]);
  const response = useArchiveBand(query, revision, active);
  const pending = response?.query !== query || response.revision !== revision;
  const sameCohort = response && response.query.date === date && response.query.from === query.from && response.query.to === query.to && response.query.direction === query.direction &&
    response.query.minTrophies === query.minTrophies && response.query.maxTrophies === query.maxTrophies;
  const data = sameCohort && response.query.playerFilters === playerFilters ? response.data : null;
  const styles = sameCohort ? response.data?.availableStyles ?? [] : [];
  useEffect(() => {
    if (active && !pending && !count && query.historyPeriod && query.from === query.to && !query.strategy && !query.onlyPerfectDay && data?.hasRecordedBattles === false)
      onEmptyDay?.(query.from);
  }, [active, count, pending, query, data, onEmptyDay]);
  const defense = query.direction === "defense";
  function update(patch) { setSettings({ ...query, ...patch }); }
  function applyRange(event) {
    event.preventDefault();
    try {
      const range = parseTrophyRange(lower, upper);
      setError("");
      update({ ...range, strategy: undefined, page: 1 });
    } catch (e) { setError(e.message); }
  }
  const chartRows = useMemo(() => (data?.strategies || []).filter(s => s.strategy && s.scoredCount > 0)
    .sort((a,b) => b.scoredCount - a.scoredCount), [data?.strategies]);
  const settledDay = data?.settledBattleDate;
  const caption = settledDay ? `已结算联赛日 ${settledDay} 13:00 至次日 13:00（北京时间）` :
    data?.from && data?.to ? "近期战报联赛日 " + (data.from === data.to ? data.from : data.from + " 至 " + data.to) : "暂无归档战报";
  return <div className="ranked-overview band-overview">
    <div className="band-tools">
      {snapshotDayPicker}
      {dateFilter || <form className="band-input" aria-label="杯数范围" onSubmit={applyRange}>
        <label>最低杯数<input inputMode="numeric" placeholder="不限" value={lower} onChange={e => setLower(e.target.value)}/></label>
        <label>最高杯数<input inputMode="numeric" placeholder="不限" value={upper} onChange={e => setUpper(e.target.value)}/></label>
        <button type="submit">确定</button>
      </form>}
      <button type="button" aria-expanded={filtersOpen} aria-controls={filterId} onClick={() => setFiltersOpen(open => !open)}>
        玩家筛选{count > 0 && ` · ${count}`} <span aria-hidden="true">{filtersOpen ? "▴" : "▾"}</span>
      </button>
      <Directions value={query.direction} onChange={direction => update({ direction, page: 1, strategy: undefined, onlyPerfectDay: undefined,
        ...(period && { sort: direction === "defense" ? "defenses" : "attacks", order: "desc" }) })}/>
    </div>
    {filtersOpen && <div id={filterId} className="band-player-filters">
      <PlayerFilters styles={styles} filters={playerFilters} count={count} periodLabel="所选时段"
        onChange={(key, value) => onPlayerFilters({ ...playerFilters, [key]: value })} onReset={() => onPlayerFilters({ ...emptyFilters })}/>
    </div>}
    {error && <p role="alert" className="feedback error">{error}</p>}
    {pending && <p role="status" className="history-coverage">{period ? "正在读取历史战报…" : "正在读取杯段数据…"}</p>}
    {!pending && response?.error && <p role="alert" className="feedback error">{response.error} <button type="button" onClick={() => update({})}>重试</button></p>}
    {data && <>
      <p className="history-coverage">{period
        ? "战报联赛日 " + (period.from === period.to ? period.from : period.from + " 至 " + period.to) + " · 北京时间 13:00 换日"
        : <>杯数采样 {data.observedAt ? formatTime(data.observedAt) : data.date}{data.basis === "baseline" && " · 结算后基准"} · {caption}</>}</p>
      <div className="band-readings">
        <dl><dt>{!period && rangeText(query) + " · "}{count ? "符合筛选" : "样本玩家"}</dt>
          <dd>{scoreText(data.cohortPlayers)} <small>{count ? "/ " + scoreText(data.basePlayers) + " " : !period && "/ " + scoreText(data.samplePlayers) + " "}人</small></dd></dl>
        <dl><dt>{defense ? "防守场次" : "进攻场次"}</dt><dd>{scoreText(data.battles)} <small>场</small></dd></dl>
        <dl><dt>使用流派</dt><dd>{chartRows[0]?.strategy || "—"} {chartRows[0] && <small>出场率 {rate(chartRows[0].scoredCount, data.identifiedScored)}</small>}</dd></dl>
        <dl><dt>三星率</dt><dd>{rate(data.threeStars, data.scored)} {data.scored > 0 && <small>{scoreText(data.threeStars)} / {scoreText(data.scored)} 场</small>}</dd></dl>
        <DailyTrophyReadings stats={data}/>
      </div>
      {chartRows.length ? <OverviewStrategyChart key={[date,query.minTrophies,query.maxTrophies,query.direction].join("/")}
        strategies={chartRows} total={data.identifiedScored} defense={defense}
        onLookupPlayer={onLookupPlayer} selectedStrategy={query.strategy ?? null}
        onSelectStrategy={strategy => update({ strategy: strategy || undefined, page: 1 })}
        onArchivePlayer={(player, strategy, direction) => setChartPlayer({ row: { tag: player.playerTag, name: player.playerName }, initialDirection: direction, strategy })}/> :
        <p className="empty-card">{count > 0 && !data.cohortPlayers ? "没有符合当前筛选条件的玩家。" :
          (period ? "所选日期" : "这个杯段") + "暂无已识别流派且有星数的" + (defense ? "对手进攻" : "进攻") + "记录。"}</p>}
      <BandRoster data={data} query={response.query} revision={revision} pending={pending} update={update} onLookupPlayer={onLookupPlayer}/>
      {chartPlayer && <ArchivedPlayerDialog {...chartPlayer} date={data.date} from={data.from} to={data.to} historyPeriod={query.historyPeriod} revision={revision}
        minTrophies={query.minTrophies} maxTrophies={query.maxTrophies} playerFilters={query.playerFilters}
        onClose={() => setChartPlayer(null)} onLookupPlayer={onLookupPlayer}/>}
    </>}
    {!period && <RankBandObservation files={files} revision={revision} onLookupPlayer={onLookupPlayer}/>}
  </div>;
}
