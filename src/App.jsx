import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import AccountPanel from "./AccountPanel.jsx";
import ClanReport from "./ClanReport.jsx";
import { ClanNavigation } from "./PlayerClan.jsx";
import LegendLeaderboard from "./LegendLeaderboard.jsx";
import LegendSampleHistory from "./LegendSampleHistory.jsx";
import ReportDialog from "./ReportDialog.jsx";
import TemporaryPlayer, { SavedPlayerHistory, TemporaryPlayerSearch, useTemporaryPlayerLookup } from "./TemporaryPlayer.jsx";
import UpdatePanel from "./UpdatePanel.jsx";
import VillageReport from "./VillageReport.jsx";
import { createSavedVillageQuery } from "./saved-village-query.mjs";
import { setThemePreference, themeLabels, useTheme } from "./theme.mjs";

function ThemeSelect() {
  const { preference } = useTheme();
  useEffect(() => {
    window.cocApp?.setAppearance?.(preference).catch(() => {});
  }, [preference]);
  return <label className="theme-select">
    <span>外观</span>
    <select value={preference} onChange={(event) => setThemePreference(event.target.value)}>
      {Object.entries(themeLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select>
  </label>;
}

const sections = { overview: "Top 200 总览", history: "万人杯段", villages: "常用村庄", global: "全球榜", regional: "地区榜" };
const emptyAccounts = { accounts: [], selectedTag: "", hasDeveloperToken: false };

function errorMessage(error, secrets = []) {
  const message = String(error?.message || "操作失败，请重试。").replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
  return secrets.filter(Boolean).reduce((text, secret) => text.replaceAll(secret, "[已隐藏]"), message);
}
function normalizeTag(input, label, optional = false) {
  const tag = input.trim().replace(/^#/, "").toUpperCase();
  if (optional && !tag) return "";
  if (!/^[A-Z0-9]{2,20}$/.test(tag)) throw new Error(`请输入有效的${label}，例如 #2PP8QG。`);
  return "#" + tag;
}
function Feedback({ busy, feedback }) {
  return <div className="app-feedback">
    {feedback?.error ? <div className="feedback error" role="alert">{feedback.message}</div>
      : <div className="feedback" role="status">{busy || feedback?.message}</div>}
  </div>;
}

export default function App() {
  const [page, setPage] = useState(null);
  const [syncHistoryIfEmpty, setSyncHistoryIfEmpty] = useState(false);
  const [historyLaunch, setHistoryLaunch] = useState(0);
  const [boardRows, setBoardRows] = useState([]);
  const [entries, setEntries] = useState([]);
  const [accounts, setAccounts] = useState(emptyAccounts);
  const [accountLoading, setAccountLoading] = useState(true);
  const [globalStanding, setGlobalStanding] = useState(null);
  const selectingAccount = useRef(null);
  const [tokenRevision, setTokenRevision] = useState(0);
  const querySaved = useMemo(() => createSavedVillageQuery(window.cocApp), [tokenRevision]);
  const [busy, setBusy] = useState("");
  const [feedback, setFeedback] = useState(null);
  const working = useRef(false);
  const nextId = useRef(0);
  const navigation = useRef(0);
  const pending = useRef(null);
  const top = entries.at(-1);
  const canLookup = accounts.hasDeveloperToken && !accountLoading;
  const lookup = useTemporaryPlayerLookup({ enabled: canLookup, tokenRevision });
  useEffect(() => {
    let active = true;
    async function openStartPage() {
      try {
        const start = await window.cocApp.legendStartView();
        if (active) {
          setSyncHistoryIfEmpty(Boolean(start.syncIfEmpty));
          setPage(current => current ?? start.page);
        }
      } catch { if (active) setPage(current => current ?? "overview"); }
    }
    void openStartPage();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const result = await window.cocApp.listAccounts();
        if (active) setAccounts(result);
      } catch (error) {
        if (active) setFeedback({ message: errorMessage(error), error: true });
      } finally { if (active) setAccountLoading(false); }
    }
    void init();
    return () => { active = false; };
  }, []);

  // The global leaderboard can locate a saved Legend I village outside its visible rows.
  const showGlobalStanding = page === "global" && !top;
  useEffect(() => {
    if (!showGlobalStanding || !accounts.selectedTag) return;
    let active = true;
    window.cocApp.cachedReport(accounts.selectedTag).then(report => {
      const battles = report?.raw?.battleViews;
      if (active) setGlobalStanding(battles?.personalOnly && battles.playerTag === accounts.selectedTag
        ? { tag: battles.playerTag, rank: battles.currentLegendRank, trophies: battles.currentLegendTrophies } : null);
    }).catch(() => { if (active) setGlobalStanding(null); });
    return () => { active = false; };
  }, [accounts.selectedTag, showGlobalStanding]);

  function startNavigation(keepLookup = false) {
    if (!keepLookup) lookup.dismiss();
    pending.current = null;
    navigation.current += 1;
    setFeedback(null);
    return navigation.current;
  }
  function newEntry(info) {
    return { ...info, id: ++nextId.current, parentId: top?.id, trigger: document.activeElement };
  }
  function choosePage(next) {
    startNavigation();
    setEntries([]);
    setPage(next);
  }
  const reopenHistory = useEffectEvent(() => {
    choosePage("history");
    setSyncHistoryIfEmpty(true);
    setHistoryLaunch(sequence => sequence + 1);
  });
  useEffect(() => window.cocApp?.onOpenLegendHistory?.(reopenHistory), []);
  function back(withinLayer) {
    startNavigation();
    if (withinLayer) withinLayer();
    else setEntries(list => list.slice(0, -1));
  }
  function closeDialog() {
    startNavigation();
    setEntries([]);
  }
  async function loadClan(entry) {
    try {
      const result = await window.cocApp.fetchClan(entry.tag);
      setEntries(list => list.map(frame => frame.id === entry.id ? { ...frame, result, name: result.name, loading: false, error: "" } : frame));
    } catch (error) {
      setEntries(list => list.map(frame => frame.id === entry.id ? { ...frame, loading: false, error: errorMessage(error) } : frame));
    }
  }
  function openClan(tag, name) {
    startNavigation();
    const entry = newEntry({ kind: "clan", tag, name, loading: true });
    setEntries(list => [...list, entry]);
    void loadClan(entry);
  }
  function retryClan(entry) {
    setEntries(list => list.map(frame => frame.id === entry.id ? { ...frame, loading: true, error: "" } : frame));
    void loadClan(entry);
  }
  function queueLookup(item, options) {
    if (lookup.query(item.tag, options)) {
      startNavigation(true);
      pending.current = item;
    }
  }
  function openPlayer(tag, group, origin) {
    const source = group && entries.findLast(entry => entry.kind === "saved" && entry.tag === group.reportOwnerTag &&
      entry.payload?.fetchedAt === group.fetchedAt && entry.payload.raw?.groupTag === group.groupTag &&
      entry.payload.raw?.week === group.week && entry.payload.raw?.seasonId === group.seasonId)?.payload;
    queueLookup(newEntry({ tag, kind: "player", origin, source: source && { ...source, group } }), { group });
  }
  function searchTag(tag) {
    queueLookup(newEntry({ tag, kind: "player" }), { resolveClan: true });
  }
  useEffect(() => {
    const item = pending.current;
    if (!item || (!lookup.result && !lookup.error)) return;
    pending.current = null;
    if (lookup.error) return;
    const result = lookup.result;
    const entry = result.clan
      ? { ...item, kind: "clan", result: result.clan, name: result.clan.name }
      : { ...item, result, name: result.battleViews.playerName };
    setEntries(list => [...list, entry]);
  }, [lookup.result, lookup.error]);

  async function run(message, action, success, secrets = []) {
    if (working.current) return false;
    working.current = true;
    setBusy(message);
    setFeedback(null);
    try {
      const result = await action();
      if (success && result !== false && result !== null) setFeedback({ message: success });
      return true;
    } catch (error) {
      setFeedback({ message: errorMessage(error, secrets), error: true });
      return false;
    } finally {
      working.current = false;
      setBusy("");
    }
  }

  function applyAccounts(result) {
    selectingAccount.current = null;
    setAccounts(current => ({ ...result, storageWarnings: current.storageWarnings }));
  }
  async function openSaved(tag) {
    if (working.current || !tag) return;
    startNavigation();
    const item = newEntry({ kind: "saved", tag, name: accounts.accounts.find(a => a.tag === tag)?.name,
      loading: canLookup ? "正在查询最新战报…" : "正在读取本周已保存的战报…" });
    setEntries(list => {
      const prior = list.at(-1);
      return prior?.kind === "saved" && prior.tag === tag
        ? [...list.slice(0, -1), { ...item, parentId: prior.parentId, trigger: prior.trigger }]
        : [...list, item];
    });
    try {
      if (tag !== accounts.selectedTag || selectingAccount.current) {
        const selection = window.cocApp.selectAccount(tag);
        selectingAccount.current = selection;
        try {
          const result = await selection;
          if (selectingAccount.current === selection) applyAccounts(result);
        } finally {
          if (selectingAccount.current === selection) selectingAccount.current = null;
        }
      }
      const { payload, notice } = await querySaved(tag, canLookup);
      setEntries(list => list.map(frame => {
        // Group-member drilldowns use the last issued capture for this owner, including on Back.
        const priorCapture = frame.id < item.id && frame.kind === "saved" && frame.tag === tag && !frame.loading;
        if (frame.id === item.id || (priorCapture && payload && !notice)) return { ...frame, payload, notice, loading: false };
        return frame;
      }));
    } catch (error) {
      setEntries(list => list.map(frame => frame.id === item.id
        ? { ...frame, notice: errorMessage(error), loading: false } : frame));
    }
  }
  function openSample() {
    const revision = startNavigation();
    const entry = newEntry({ kind: "sample", name: "示例村庄" });
    void run("正在加载示例…", async () => {
      const payload = await window.cocApp.sample();
      if (revision === navigation.current) setEntries(list => [...list, { ...entry, payload }]);
    });
  }
  function saveAccount({ tag, name, clanTag, gameToken, clearGameToken }) {
    const short = gameToken.trim();
    return run("正在保存村庄…", async () => {
      const result = await window.cocApp.saveAccount({ tag: normalizeTag(tag, "村庄标签"), name: name.trim(),
        clanTag: normalizeTag(clanTag, "部落标签", true), ...(short && { gameToken: short }), ...(clearGameToken && { clearGameToken: true }) });
      applyAccounts(result);
    }, "已保存村庄。", [short]);
  }
  function removeAccount(tag) {
    return run("正在移除村庄…", async () => { applyAccounts(await window.cocApp.removeAccount(tag)); }, "已移除村庄。");
  }
  function saveDeveloperToken(input) {
    const token = input.trim();
    return run("正在保存开发者令牌…", async () => {
      if (token && !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw new Error("请输入从 Supercell 开发者后台获取的完整 JWT 令牌。");
      applyAccounts(await window.cocApp.saveDeveloperToken(token));
      setTokenRevision(revision => revision + 1);
    }, token ? "已保存开发者 API 令牌。" : "已清除开发者 API 令牌。", [token]);
  }

  const search = <TemporaryPlayerSearch lookup={lookup} accounts={accounts} boardRows={boardRows} disabled={accountLoading || !!busy}
    onLookupPlayer={openPlayer} onLookupTag={searchTag} onOpenClan={openClan} onSelectSaved={openSaved}
    onManageVillages={() => choosePage("villages")} />;
  const status = <Feedback busy={busy} feedback={feedback}/>;
  const selectedStanding = globalStanding?.tag === accounts.selectedTag ? globalStanding : null;
  return <ClanNavigation.Provider value={{ openClan: canLookup ? openClan : undefined, tokenRevision }}><main className="page workspace">
    <header className="workspace-header">
      <h1>coc查询工具</h1>
      <nav className="workspace-nav" aria-label="主导航">
        {Object.entries(sections).map(([key, label]) => <button type="button" key={key} aria-current={page === key ? "page" : undefined}
          onClick={() => choosePage(key)}>{label}</button>)}
      </nav>
      <div className="workspace-tools">{!top && search}<ThemeSelect/></div>
    </header>
    {accounts.storageWarnings?.length > 0 && <div className="feedback error" role="alert">{accounts.storageWarnings.join(" ")}</div>}
    {!top && status}
    <div className="workspace-content">
      {page === "history" && <LegendSampleHistory key={historyLaunch} syncIfEmpty={syncHistoryIfEmpty} onLookupPlayer={canLookup ? openPlayer : undefined}/>}
      {page === "villages" && <AccountPanel accounts={accounts} busy={accountLoading || !!busy} visible={!top}
        onSelect={openSaved} onSaveAccount={saveAccount} onRemoveAccount={removeAccount} onSaveDeveloperToken={saveDeveloperToken}
        history={lookup.history} onLookupPlayer={openPlayer} onSample={openSample}/>}
      {["global","regional"].map(scope => {
        const visible = page === scope || (scope === "global" && page === "overview");
        return <div key={scope + tokenRevision} hidden={!visible}>
          <LegendLeaderboard scope={scope} active={visible && !top} overview={scope === "global" && page === "overview"}
            hasDeveloperToken={accounts.hasDeveloperToken} accountLoading={accountLoading} selectedTag={accounts.selectedTag}
            selectedStanding={selectedStanding} onBoardRows={visible ? setBoardRows : undefined} onLookupPlayer={openPlayer} onOpenGlobal={() => choosePage("global")}
            onOpenVillages={() => choosePage("villages")}/>
        </div>;
      })}
    </div>
    <footer className="workspace-footer"><UpdatePanel busy={!!busy}/></footer>
    <ReportDialog entries={entries} onBack={back} onClose={closeDialog} search={top && search} feedback={top && status}>
      {entry => entry.kind === "clan" ? <ClanReport entry={entry} onRetry={() => retryClan(entry)} onLookupPlayer={canLookup ? openPlayer : undefined}/> :
        entry.kind === "player" ? <TemporaryPlayer lookup={{ result: entry.result }} origin={entry.origin} source={entry.source}
        onLookupPlayer={canLookup ? openPlayer : undefined} onSnapshotPlayer={openPlayer}
        onOpenLegend={canLookup ? () => choosePage("global") : undefined}/> :
        <VillageReport entry={entry} busy={!!busy} run={run} onManage={canLookup ? undefined : () => choosePage("villages")} onOpenLegend={() => choosePage("global")}
          onLookupPlayer={canLookup ? openPlayer : undefined} onSnapshotPlayer={openPlayer}
          history={entry.kind === "saved" && entry.payload?.raw?.battleViews && <SavedPlayerHistory
            key={entry.payload.fetchedAt} raw={entry.payload.raw} fetchedAt={entry.payload.fetchedAt} personalHistory={entry.payload.personalHistory}
            enabled={canLookup && !entry.notice} onLookupPlayer={canLookup ? openPlayer : undefined} onOpenLegend={canLookup ? () => choosePage("global") : undefined} />}/>}
    </ReportDialog>
  </main></ClanNavigation.Provider>;
}
