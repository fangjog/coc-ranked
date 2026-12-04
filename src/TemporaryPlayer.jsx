import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import BattleLog, { BattleDirections, battleDirections as directions } from "./BattleLog.jsx";
import VillageReport from "./VillageReport.jsx";
import PlayerStrategyStats from "./PlayerStrategyStats.jsx";
import { formatTime } from "./battle-time.mjs";
import { weeklyStanding } from "./weekly-standing.mjs";
import { directPlayerTag, matchingVillages, searchText } from "./village-search.mjs";
import { ClanLink, ReportClan, usePlayerClans } from "./PlayerClan.jsx";
import { LeagueBadge, scoreText, Trophy } from "./Standings.jsx";
import "./temporary-player.css";

const dayResetOffset = 5 * 60 * 60 * 1000;
const legendOneTierId = 105000036;
const groupLoadMessages = {
  loading: "正在查询组员的攻防数据和阵容…",
  partial: "部分组员的战报暂未取全。",
  error: "组员战报加载失败。",
};

function tagWithoutPrefix(value) {
  return typeof value === "string" ? value.replace(/^\s*#\s*/, "") : "";
}

function normalizeTag(value) {
  const tag = tagWithoutPrefix(value).trim().toUpperCase();
  return /^[A-Z0-9]{2,20}$/.test(tag) ? `#${tag}` : "";
}

function legendDay(value) {
  const epoch = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(epoch) ? new Date(epoch - dayResetOffset).toISOString().slice(0, 10) : "";
}

function previousDay(day, offset) {
  return new Date(Date.parse(`${day}T00:00:00Z`) - offset * 86_400_000).toISOString().slice(0, 10);
}

function sumRecordedTrophies(rows, loss = false) {
  if (!rows.length) return null;
  let total = 0;
  for (const row of rows) {
    if (Number.isFinite(row.trophyDelta)) {
      total += row.trophyDelta;
    } else if (Number.isFinite(row.trophies)) {
      total += loss ? -Math.abs(row.trophies) : row.trophies;
    } else {
      return null;
    }
  }
  return total;
}

function isLegendReport(result) {
  return !result.groupReport && (result.period === "retained" || result.leagueTier?.id === legendOneTierId);
}

function PlayerProfile({ result, onOpenLegend, details }) {
  const { battleViews, profile, leagueTier, groupReport, weeklyLeaderboard, weeklyLeaderboardStatus } = result;
  const legend = isLegendReport(result);
  const board = details ?? weeklyLeaderboard;
  const hasWeeklyRanking = !legend && board?.rows?.length > 0;
  const weeklyRow = hasWeeklyRanking ? board.rows.find(({ playerTag }) => playerTag === battleViews.playerTag) : null;
  const rank = legend ? battleViews.currentLegendRank : groupReport ? battleViews.standing?.rank : weeklyRow?.rank;
  const hasRank = Number.isSafeInteger(rank) && rank > 0;
  const showRank = hasRank || !legend || battleViews.currentLegendRankStatus !== "outside-top-200";
  const trophies = legend ? battleViews.currentLegendTrophies : weeklyRow?.trophies ?? profile?.trophies;
  const trophyLabel = legend ? "当前传奇杯" : Number.isFinite(weeklyRow?.trophies) ? "本周总杯数" : "当前奖杯";
  const unavailable = !legend && !groupReport && !hasWeeklyRanking;
  return (
      <header className="legend-player-profile">
        <div>
          <h3>{battleViews.playerName || battleViews.playerTag}</h3>
          <p className="legend-player-profile-details">
            <span>{battleViews.playerTag}</span>
            {leagueTier ? <LeagueBadge tier={leagueTier} /> : <span>段位未返回</span>}
            {Number.isSafeInteger(profile?.townHallLevel) && profile.townHallLevel > 0 && <span>{profile.townHallLevel} 本</span>}
            <ReportClan playerTag={battleViews.playerTag} profile={profile} groupSnapshot={Boolean(groupReport)}/>
          </p>
        </div>
        <div className="legend-player-ranking">
          <dl>
            <div><dt>榜单</dt><dd>{legend ? "传奇 I 全球榜" : "周排位小组"}</dd></div>
            {showRank && <div>
              <dt>{legend ? "当前全球排名" : "本周小组排名"}</dt>
              <dd>{hasRank ? `第 ${scoreText(rank)} 名` : legend ? "暂未获取" : "—"}</dd>
            </div>}
            {!groupReport && <div><dt>{trophyLabel}</dt><dd>{scoreText(trophies)}</dd></div>}
          </dl>
          {legend && onOpenLegend && <button type="button" onClick={onOpenLegend}>查看全球榜</button>}
          {unavailable && <p className="legend-player-ranking-message">
            {weeklyLeaderboardStatus === "error" ? "暂时无法读取小组排名，可重新查询。" : "暂无可查询的本周小组排名。"}
          </p>}
        </div>
      </header>
  );
}

function LookupTime({ fetchedAt, label = "查询时间" }) {
  const time = formatTime(fetchedAt);
  return time === "—" ? null : <p>{label} <time dateTime={fetchedAt}>{time}</time></p>;
}

function HistoryCoverage({ recentCoverage, history, historySaved }) {
  return (
    <dl className="history-coverage" aria-label="战报覆盖范围">
      {Object.entries(directions).map(([kind, label]) => {
        const recent = recentCoverage?.[kind];
        return <div key={kind}>
          <dt>{label}</dt>
          <dd>{recent ? `本次返回 ${scoreText(recent.count)} 场` : "本次近期日志不可用"}
            {recent?.oldestAt && <> · 最早 <time dateTime={recent.oldestAt}>{formatTime(recent.oldestAt)}</time></>}
          </dd>
          <dd>{historySaved ? "本机已收录" : "本次可查看"} {scoreText(history[kind]?.length ?? 0)} 场</dd>
        </div>;
      })}
    </dl>
  );
}

function weeklyViews(board, details, origin) {
  const initial = board.battleViews;
  const standing = weeklyStanding(board, initial.playerTag, details, origin);
  const scoreChanged = details && ["attackCount", "defenseCount", "trophies"].some(key => standing?.[key] !== initial.standing?.[key]);
  const current = scoreChanged ? details.groupBattles?.[initial.playerTag] : null;
  return { ...initial, ...current, standing };
}

function PlayerHistory({ result, onLookupPlayer, details, origin }) {
  const { battleViews, history = battleViews, fetchedAt, weekStart, recentCoverage, historySaved } = result;
  const defaultMode = isLegendReport(result) ? "LEGEND" : "RANKED";
  const [mode, setMode] = useState(defaultMode);
  const [selectedRange, setSelectedRange] = useState("");
  const [kind, setKind] = useState(battleViews.attacks?.length || !battleViews.defenses?.length ? "attacks" : "defenses");
  const logId = useId();
  const today = legendDay(Date.now());
  const recentDays = [today, previousDay(today, 1), previousDay(today, 2)];
  const dateLabels = ["当前", "昨天", "前天"];
  const modes = new Set([defaultMode]);
  const days = new Set(recentDays);
  const archived = { attacks: [], defenses: [] };
  for (const direction of Object.keys(directions)) {
    for (const row of history[direction] ?? []) {
      const day = legendDay(row.battleTimestamp || row.timestamp);
      if (!day || day > today) continue;
      const rowMode = row.battleType || defaultMode;
      modes.add(rowMode);
      if (rowMode !== mode) continue;
      days.add(day);
      archived[direction].push({ row, day });
    }
  }
  const legend = mode === "LEGEND";
  const fallbackRange = legend ? today : "week";
  const range = selectedRange === "week" || selectedRange === "all" || days.has(selectedRange) ? selectedRange : fallbackRange;
  const singleDay = days.has(range);
  const weekly = result.weeklyLeaderboard;
  const weekBoard = mode === "RANKED" && weekly?.week === weekStart &&
    weekly?.battleViews?.playerTag === battleViews.playerTag ? weekly : null;
  const weekViews = weekBoard && weeklyViews(weekBoard, details, origin);
  const standing = range === "week" ? weekViews?.standing : null;
  const battles = standing ? weekViews : Object.fromEntries(Object.entries(archived).map(([direction, entries]) => [direction,
    entries.filter(({ day }) => range === "all" || (range === "week" ? day >= weekStart : day === range)).map(({ row }) => row),
  ]));
  const attackTrophies = sumRecordedTrophies(battles.attacks);
  const defenseTrophies = sumRecordedTrophies(battles.defenses, legend);
  const netTrophies = attackTrophies === null || defenseTrophies === null ? null : attackTrophies + defenseTrophies;
  const scope = standing ? "本周小组" : singleDay ? "当日" : "已收录";
  const strategyRanges = [
    { key: "recent", label: "本次近期", attacks: (result.recentAttacks ?? []).filter((row) => row.battleType === mode) },
    { key: "week", label: "本周", attacks: weekViews?.attacks ?? archived.attacks.filter(({ day }) => day >= weekStart).map(({ row }) => row) },
    { key: "all", label: "全部已收录", attacks: archived.attacks.map(({ row }) => row) },
  ];

  return (
    <>
      <PlayerStrategyStats ranges={strategyRanges} />
      <div className="legend-player-day-bar legend-player-week-bar query-card">
        <div className="history-controls">
          {modes.size > 1 && <label>对战类型
            <select value={mode} onChange={(event) => setMode(event.target.value)}>
              {[...modes].map((item) => <option key={item} value={item}>{item === "LEGEND" ? "传奇 I" : "周排位"}</option>)}
            </select>
          </label>}
          <label>联赛日
            <select value={range} onChange={(event) => setSelectedRange(event.target.value)}>
              {[...days].sort().reverse().map((date) => {
                const index = recentDays.indexOf(date);
                return <option key={date} value={date}>{date}{index >= 0 ? `（${dateLabels[index]}）` : ""}</option>;
              })}
              <option value="week">本周</option>
              <option value="all">全部已收录</option>
            </select>
          </label>
          <BattleDirections battles={battles} kind={kind} setKind={setKind} logId={logId} daily={legend && singleDay} standing={standing} />
        </div>
        <HistoryCoverage recentCoverage={recentCoverage} history={history} historySaved={historySaved} />
        <p>{standing ? `小组 ${weekBoard.groupTag} · ${weekBoard.week} 周 · 场次与得杯取自周榜，明细按已取得的对战显示。`
          : "北京时间 13:00 换日。日期和杯数按已收录的战报统计。"}</p>
        <LookupTime fetchedAt={fetchedAt} />
      </div>
      <dl className="battle-summary legend-player-week-cups" aria-label={`${scope}杯数`}>
        <div><dt>{scope}进攻得杯</dt><dd><Trophy value={standing ? standing.attackTrophies : attackTrophies} /></dd></div>
        <div><dt>{scope}{legend ? "防守扣杯" : "防守得杯"}</dt><dd><Trophy value={standing ? standing.defenseTrophies : defenseTrophies} /></dd></div>
        <div><dt>{scope}{standing ? "总杯数" : legend ? "净杯" : "得杯合计"}</dt><dd><Trophy value={standing ? standing.trophies : netTrophies} change={!standing} /></dd></div>
      </dl>
      <div id={logId}>
        {battles[kind].length ? <BattleLog key={`${mode}-${range}-${kind}`} kind={kind}
          battleViews={{ ...battleViews, ...battles, defenseTrophyMode: legend ? "lost" : "earned" }}
          isSample={false} periodLabel={singleDay ? "当日" : range === "week" ? "本周" : "历史"}
          showStanding={false} officialStanding={standing} recordedOnly={!standing} onLookupPlayer={onLookupPlayer} />
          : <div className="empty-card"><p>这段时间暂无已收录的{directions[kind]}记录。</p></div>}
      </div>
    </>
  );
}

function WeeklyPlayerReport({ result, origin, onLookupPlayer }) {
  const { weeklyLeaderboard: weekly, leagueTier } = result;
  const playerTag = result.battleViews.playerTag;
  const [details, setDetails] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState("loading");

  useEffect(() => {
    let active = true;
    async function load() {
      const { groupTag, seasonId, week } = weekly;
      try {
        const next = await window.cocApp.fetchTemporaryGroupDetails({ playerTag, groupTag, seasonId, week, force: attempt > 0 });
        if (!active) return;
        if (next?.groupTag !== groupTag || next.week !== week || next.seasonId !== seasonId ||
            !next.rows?.some(row => row.playerTag === playerTag) || !next.metaReport) throw new Error("本周小组战报不匹配");
        setDetails(next);
        setStatus(next.partial ? "partial" : "ready");
      } catch {
        if (active) setStatus("error");
      }
    }
    void Promise.resolve().then(() => { if (active) return load(); });
    return () => { active = false; };
  }, [weekly, playerTag, attempt]);

  const board = details ?? weekly;
  const battleViews = weeklyViews(weekly, details, origin);
  const raw = { groupTag: board.groupTag, week: board.week, leagueTier: board.leagueTier ?? leagueTier,
    standings: board.rows, groupBattles: details?.groupBattles, attacks: board.attacks, battleViews };
  const entry = { tag: playerTag, name: battleViews.playerName, payload: { raw, report: details?.metaReport } };
  function openProfile(tag) {
    onLookupPlayer(tag, undefined, { groupTag: board.groupTag, week: board.week, seasonId: board.seasonId,
      row: board.rows.find(player => player.playerTag === tag) });
  }
  return <VillageReport entry={entry} onLookupPlayer={onLookupPlayer} onMemberProfile={onLookupPlayer && openProfile}
    profile={<PlayerProfile result={result} details={details} />}
    history={<PlayerHistory result={result} details={details} origin={origin} onLookupPlayer={onLookupPlayer} />}
    groupLoad={{ message: groupLoadMessages[status], missingRecords: status === "loading" ? null : "暂未取得该组员的逐场明细。",
      retry: ["error", "partial"].includes(status) ? () => { setStatus("loading"); setAttempt(value => value + 1); } : null }} />;
}

function PlayerWeek({ result, onLookupPlayer }) {
  const { battleViews, fetchedAt, groupReport } = result;
  const { standing, attacks = [], defenses = [] } = battleViews;
  const [kind, setKind] = useState(attacks?.length || !defenses?.length ? "attacks" : "defenses");
  const logId = useId();
  const { week, groupTag } = groupReport;

  return (
    <>
      <PlayerProfile result={result} />
      <PlayerStrategyStats ranges={[{ key: "week", label: "本周小组", attacks }]} />
      <div className="legend-player-day-bar legend-player-week-bar query-card">
        <BattleDirections battles={battleViews} kind={kind} setKind={setKind} logId={logId} standing={standing} />
        {(week || groupTag) && <p>{[week && `${week} 周`, groupTag && `小组 ${groupTag}`].filter(Boolean).join(" · ")}</p>}
        <p>杯数和场次来自同一份小组排位榜。明细显示战报收录的对战。</p>
        <LookupTime fetchedAt={fetchedAt} label="小组战报时间" />
      </div>
      <dl className="battle-summary legend-player-week-cups" aria-label="小组排位杯数">
        <div><dt>小组进攻得杯</dt><dd><Trophy value={standing?.attackTrophies} /></dd></div>
        <div><dt>小组防守得杯</dt><dd><Trophy value={standing?.defenseTrophies} /></dd></div>
        <div><dt>小组总杯数</dt><dd><Trophy value={standing?.trophies} change={false} /></dd></div>
      </dl>
      <div id={logId}>
        {!battleViews[kind]?.length ? <div className="empty-card"><p>这份小组战报未收录该方向的对战明细。</p></div>
          : <BattleLog key={kind} kind={kind} battleViews={battleViews} isSample={false}
            periodLabel="小组" showStanding={false} officialStanding={standing} onLookupPlayer={onLookupPlayer} />}
      </div>
    </>
  );
}

export function useTemporaryPlayerLookup({ enabled, tokenRevision }) {
  const [tag, setTag] = useState("");
  const [request, setRequest] = useState(null);
  const [reply, setReply] = useState(null);
  const [validation, setValidation] = useState("");
  const [history, setHistory] = useState([]);
  const [historyRevision, setHistoryRevision] = useState(0);
  const requestEnabled = Boolean(request && (request.group || enabled));
  const revision = request?.group ? null : tokenRevision;
  const currentReply = requestEnabled && reply?.request === request && reply.revision === revision ? reply : null;
  const waiting = requestEnabled && !currentReply;

  useEffect(() => {
    const api = window.cocApp;
    if (typeof api?.getTemporaryQueryHistory !== "function") return;
    let active = true;

    async function loadHistory() {
      try {
        const entries = await api.getTemporaryQueryHistory();
        if (active && Array.isArray(entries)) setHistory(entries);
      } catch {
        // History is optional for opening a player's report.
      }
    }

    void loadHistory();
    return () => { active = false; };
  }, [historyRevision]);

  useEffect(() => {
    if (!requestEnabled) return;
    let active = true;

    async function lookup() {
      try {
        if (typeof window.cocApp?.fetchTemporaryPlayer !== "function") {
          throw new Error("请在桌面应用中查询村庄战报。");
        }
        const result = await window.cocApp.fetchTemporaryPlayer(request);
        const foundClan = request.resolveClan && result?.clan?.tag === request.playerTag;
        if (!foundClan && !result?.battleViews) throw new Error("本次查询未返回有效资料，请重试。");
        if (result?.battleViews && !request.group) setHistoryRevision((value) => value + 1);
        if (active) setReply({ request, revision, result });
      } catch (error) {
        const message = String(error?.message || "查询失败，请重试。")
          .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
        if (active) setReply({ request, revision, error: message });
      }
    }

    void Promise.resolve().then(() => { if (active) return lookup(); });
    return () => { active = false; };
  }, [requestEnabled, request, revision]);

  function editTag(value) {
    setTag(value);
    setValidation("");
    if ((waiting || currentReply?.error) && normalizeTag(value) !== request?.playerTag) {
      setRequest(null);
      setReply(null);
    }
  }

  function query(value, { group, resolveClan = false } = {}) {
    if (!enabled && !group) return false;
    const playerTag = normalizeTag(value);
    if (!playerTag) {
      setValidation("请输入有效的玩家标签，例如 2PP8QG。");
      return false;
    }
    setValidation("");
    setTag(playerTag);
    setReply(null);
    setRequest({ playerTag, group, resolveClan });
    return true;
  }

  function dismiss() {
    setRequest(null);
    setReply(null);
    setValidation("");
  }
  return { tag, editTag, query, dismiss, waiting, validation, history, error: currentReply?.error, result: currentReply?.result };
}

const searchPageSize = 10;
const noBoardRows = [];

export function TemporaryPlayerSearch({ lookup, accounts, boardRows = noBoardRows, disabled, onLookupPlayer, onLookupTag, onOpenClan, onSelectSaved, onManageVillages }) {
  const feedbackId = useId();
  const historyId = useId();
  const field = useRef(null);
  const input = useRef(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [filtering, setFiltering] = useState(false);
  const [page, setPage] = useState(0);
  const [archive, setArchive] = useState(null);
  const [submitted, setSubmitted] = useState(false);
  const { tag, editTag, waiting, validation, error, history = [] } = lookup;
  const message = validation || error;
  const live = accounts?.hasDeveloperToken ?? true;
  const query = filtering ? searchText(tag) : "";
  const direct = directPlayerTag(tag);
  const showHistory = historyOpen && !disabled && !waiting;
  const saved = accounts?.accounts ?? noBoardRows;
  const visibleHistory = expanded ? history : history.slice(0, 5);
  const visibleSaved = saved.filter(({ tag: key }) => !visibleHistory.some(({ playerTag }) => playerTag === key));
  const archiveRows = archive?.query === query ? archive.rows : noBoardRows;
  const searchArchive = globalThis.window?.cocApp?.searchArchivedPlayers;
  const loadingNames = Boolean(searchArchive && query && archive?.query !== query);
  const choices = useMemo(() => matchingVillages(query, saved, history, boardRows, archiveRows),
    [query, saved, history, boardRows, archiveRows]);
  const pages = Math.ceil(choices.length / searchPageSize);
  const currentPage = Math.min(page, Math.max(0, pages - 1));
  const visibleChoices = choices.slice(currentPage * searchPageSize, (currentPage + 1) * searchPageSize);
  const visibleTags = query ? visibleChoices.map(row => row.playerTag) :
    [...visibleHistory.map(row => row.playerTag), ...visibleSaved.map(account => account.tag)];
  const clans = usePlayerClans(showHistory ? visibleTags : []);
  const clanHints = useMemo(() => {
    const hints = new Map();
    for (const row of [...saved, ...history, ...boardRows]) {
      if (row.clanTag || row.clanName) hints.set(row.playerTag ?? row.tag, row);
    }
    return hints;
  }, [saved, history, boardRows]);

  function resultClan(tag) {
    return <ClanLink clan={clans[tag] ?? clanHints.get(tag)} showEmpty={Boolean(clans[tag])} beforeOpen={closeHistory}/>;
  }

  useEffect(() => {
    if (!showHistory || !query || !searchArchive) return;
    let active = true;
    const timer = setTimeout(async () => {
      let rows = [];
      let failed = false;
      try { rows = await searchArchive(query); } catch { failed = true; }
      if (active) setArchive({ query, rows, failed });
    }, 150);
    return () => { active = false; clearTimeout(timer); };
  }, [showHistory, query, searchArchive]);

  function closeHistory() {
    setHistoryOpen(false);
    setExpanded(false);
    setFiltering(false);
    setPage(0);
    setSubmitted(false);
    setArchive(null);
  }

  useEffect(() => {
    if (!showHistory) return;
    function dismissOutside(event) {
      if (!field.current?.contains(event.target)) closeHistory();
    }
    document.addEventListener("pointerdown", dismissOutside);
    return () => document.removeEventListener("pointerdown", dismissOutside);
  }, [showHistory]);

  function submit(value, savedTag, onLookup = onLookupPlayer) {
    closeHistory();
    if (disabled || waiting) return;
    if (savedTag && onSelectSaved) onSelectSaved(savedTag);
    else if (live) onLookup(value);
    else onManageVillages?.();
  }

  function openChoice(row) {
    submit(row.playerTag, row.saved ? row.playerTag : undefined);
  }

  function submitTag() {
    submit(direct, saved.find(account => account.tag === direct)?.tag, onLookupTag);
  }

  const resolveName = useEffectEvent(() => {
    const exactTag = choices.find(row => row.playerTag === normalizeTag(tag));
    if (exactTag) return direct ? submitTag() : openChoice(exactTag);
    const exactNames = choices.filter(row => searchText(row.playerName) === query);
    if (exactNames.length === 1) return openChoice(exactNames[0]);
    if (!choices.length && direct) submitTag();
  });
  useEffect(() => {
    if (!submitted || !showHistory || loadingNames || !query) return;
    setSubmitted(false);
    resolveName();
  }, [submitted, showHistory, loadingNames, query]);

  function submitInput() {
    if (direct && searchText(tag).startsWith("#")) return submitTag();
    setHistoryOpen(true);
    setFiltering(true);
    setSubmitted(Boolean(tag.trim()));
    input.current?.focus();
  }

  return (
    <form className="legend-player-search" role="search" aria-label="搜索玩家或部落" ref={field}
        onSubmit={(event) => { event.preventDefault(); submitInput(); }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) closeHistory();
        }}
        onKeyDown={(event) => {
          if (!showHistory || event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            input.current?.focus();
            closeHistory();
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            const choices = [input.current, ...field.current.querySelectorAll(".legend-query-history button:enabled")];
            const index = choices.indexOf(event.target);
            if (index < 0) return;
            event.preventDefault();
            choices[(index + (event.key === "ArrowDown" ? 1 : choices.length - 1)) % choices.length].focus();
          }
        }}>
          <label className="legend-tag-field">
            <input id="temporary-village-tag" ref={input} value={tag}
              onChange={(event) => { editTag(event.target.value); setFiltering(true); setExpanded(false); setSubmitted(false); setPage(0); setHistoryOpen(true); }}
              placeholder="玩家名 / 玩家或部落标签" aria-label="搜索玩家名称、玩家标签或部落标签" maxLength={64} disabled={disabled}
              onFocus={(event) => { setHistoryOpen(true); event.target.select(); }} onClick={() => setHistoryOpen(true)}
              autoComplete="off" spellCheck={false} aria-invalid={Boolean(validation)}
              aria-describedby={message ? feedbackId : undefined} aria-controls={showHistory ? historyId : undefined} />
          </label>
          <button className="village-submit" type="submit" aria-label="搜索玩家或部落" disabled={disabled || waiting}>
            <span className="village-search-icon" aria-hidden="true" /></button>
      {(showHistory || waiting || message) && <div className="lookup-popover">
        {waiting && <p className="lookup-status" role="status">正在查询…</p>}
        {message && <p id={feedbackId} className="lookup-status legend-lookup-error" role="alert">{message}</p>}
        {showHistory && <section className="legend-query-history" id={historyId} aria-label="搜索结果">
          {live && direct && <button type="button" className="lookup-settings"
            onClick={() => submit(direct, undefined, onOpenClan)}>查询部落 {direct}</button>}
          {!query && visibleHistory.length > 0 && <><p className="legend-query-history-heading">最近查询</p>
          <ul className="legend-query-history-list" id={`${historyId}-entries`}>
            {visibleHistory.map(({ playerTag, playerName }) => <li key={playerTag}>
              <button type="button" disabled={!live && !saved.some(a => a.tag === playerTag)}
                onClick={() => submit(playerTag, !live && playerTag)}>
                {playerName && playerName !== playerTag && <span className="legend-query-history-name" title={playerName}>{playerName}</span>}
                <span className="legend-query-history-tag">{playerTag}</span>
              </button>
              {resultClan(playerTag)}
            </li>)}
          </ul></>}
          {!query && history.length > 5 && <div className="legend-query-history-footer">
            <button type="button" className="text-button" aria-expanded={expanded} aria-controls={`${historyId}-entries`}
              onClick={() => setExpanded(!expanded)}>{expanded ? "收起" : "展开更多"}</button>
          </div>}
          {!query && visibleSaved.length > 0 && <><p className="legend-query-history-heading">常用村庄</p>
            <ul className="legend-query-history-list">{visibleSaved.map(a => <li key={a.tag}>
              <button type="button" onClick={() => submit(a.tag, a.tag)}>
                {a.name && a.name !== a.tag && <span className="legend-query-history-name">{a.name}</span>}
                <span className="legend-query-history-tag">{a.tag}</span>
              </button>
              {resultClan(a.tag)}
            </li>)}</ul></>}
          {visibleChoices.length > 0 && <>
            <ul className="legend-query-history-list" aria-label="匹配的玩家">{visibleChoices.map(row =>
              <li key={row.playerTag}><button type="button" disabled={!live && !row.saved} onClick={() => openChoice(row)}>
                <span className="legend-query-history-name" title={row.playerName}>{row.rank ? "#" + row.rank + " " : ""}{row.playerName}</span>
                <span className="legend-query-history-tag">{row.playerTag}</span>
              </button>{resultClan(row.playerTag)}</li>)}</ul>
            {pages > 1 && <div className="legend-query-history-footer">
              <button type="button" className="text-button" disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>上一页</button>
              <span>{currentPage + 1} / {pages}</span>
              <button type="button" className="text-button" disabled={currentPage + 1 === pages} onClick={() => setPage(currentPage + 1)}>下一页</button>
            </div>}</>}
          {!live && <button className="lookup-settings" type="button" onClick={() => { closeHistory(); onManageVillages?.(); }}>设置 API 令牌</button>}
          {live && !query && !visibleSaved.length && !visibleHistory.length && <p className="legend-query-history-empty">暂无查询记录</p>}
          {query && !visibleChoices.length && (loadingNames
            ? <p className="lookup-status" role="status">正在查找玩家…</p>
            : live && direct ? <button className="lookup-settings" type="button" onClick={() => submit(direct)}>查询玩家 {direct}</button>
              : <p className="legend-query-history-empty">{archive?.failed ? "暂时无法搜索归档" : "未找到已收录的玩家"}，可输入 #标签查询</p>)}
        </section>}
      </div>}
    </form>
  );
}

export function SavedPlayerHistory({ raw, fetchedAt, personalHistory, enabled, onLookupPlayer, onOpenLegend }) {
  const [live, setLive] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { battleViews, leagueTier } = raw;
  const tag = battleViews.playerTag;
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const response = await window.cocApp.fetchTemporaryPlayer({ playerTag: tag });
        if (response?.battleViews?.playerTag !== tag) throw new Error("玩家标签不匹配");
        if (active) { setLive(response); setFailed(false); }
      } catch { if (active) setFailed(true); }
    }
    if (enabled && !personalHistory) void Promise.resolve().then(() => { if (active) return load(); });
    return () => { active = false; };
  }, [tag, enabled, personalHistory, attempt]);
  const result = personalHistory ?? live ?? { battleViews, leagueTier, profile: raw.profile, fetchedAt, weekStart: raw.week,
    period: raw.period ?? (leagueTier?.id === legendOneTierId ? "retained" : "week"),
    weeklyLeaderboardStatus: raw.weeklyLeaderboardStatus, recentAttacks: battleViews.attacks,
    weeklyLeaderboard: raw.groupTag && { groupTag: raw.groupTag, seasonId: raw.seasonId, week: raw.week, rows: raw.standings, battleViews } };
  return <section className="legend-player" aria-label="个人战报">
    {raw.battleViews.personalOnly && <PlayerProfile result={result} onOpenLegend={onOpenLegend} />}
    {enabled && !personalHistory && !live && (failed ? <div className="temporary-ranking-controls" role="status">个人历史暂未更新，当前显示已保存的战报。
      <button type="button" onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>重试</button>
    </div> : <p role="status">正在读取个人历史…</p>)}
    <PlayerHistory result={result} onLookupPlayer={onLookupPlayer} />
  </section>;
}

export default function TemporaryPlayer({ lookup, onLookupPlayer, onOpenLegend, origin, source, onSnapshotPlayer }) {
  const { result, waiting, error } = lookup;
  if (!result) return !waiting && !error ? <div className="empty-card">暂无战报</div> : null;
  const tag = result.battleViews.playerTag;
  if (result.groupReport && source) {
    const { raw, report, fetchedAt } = source;
    const payload = { report, fetchedAt, raw: { ...raw, battleViews: result.battleViews } };
    return <VillageReport entry={{ tag, name: result.battleViews.playerName, payload }}
      initialTab="attacks" profile={<PlayerProfile result={result} />}
      onMemberProfile={onSnapshotPlayer && (member => onSnapshotPlayer(member, source.group))} onLookupPlayer={onLookupPlayer}
      history={onLookupPlayer && <SavedPlayerHistory raw={payload.raw} fetchedAt={fetchedAt} enabled onLookupPlayer={onLookupPlayer} />} />;
  }
  if (!isLegendReport(result) && result.weeklyLeaderboard?.rows?.length && !result.groupReport)
    return <WeeklyPlayerReport result={result} origin={origin} onLookupPlayer={onLookupPlayer} />;
  return <section className="legend-player" aria-label="村庄战报">
    {result.groupReport ? <PlayerWeek result={result} onLookupPlayer={onLookupPlayer} /> : <>
      <PlayerProfile result={result} onOpenLegend={onOpenLegend} />
      <PlayerHistory result={result} origin={origin} onLookupPlayer={onLookupPlayer} />
    </>}
  </section>;
}
