import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, net, protocol, safeStorage, session, shell } from "electron";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { readdir, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getReport } from "../analytics.mjs";
import { fetchClan, fetchLegendLeaderboard, fetchLegendLocations, legendBoardLocation } from "../collector.mjs";
import { workbookBytes } from "../files.mjs";
import { freshLegendSnapshot, legendDayNumber } from "../insights.mjs";
import { cachedReport, collectData, collectGroupedPlayer, collectTemporaryPlayer, createTemporaryGroupService, developerPortal, getPublicIp, sampleReport } from "./service.mjs";
import { createAccountStore, importAccountsJson, validateDeveloperToken } from "./accounts.mjs";
import { openDatabase } from "./database.mjs";
import { createDefenseNoteStore } from "./defense-notes.mjs";
import { createReportSources } from "./report-sources.mjs";
import { createLegendMetricsService } from "./legend-metrics.mjs";
import { createLegendSnapshots } from "./legend-snapshots.mjs";
import { createLegendHistoryReader } from "./legend-history-reader.mjs";
import { createPlayerClans } from "./player-clans.mjs";
import { downloadLegendHistory } from "../legend-sample-github.mjs";
import { getLegendCollectionStatus } from "../legend-sample-collection.mjs";
import { createLaunchIntent, previewDirectories } from "./preview-launch.mjs";
import { readWorkbook, writeWorkbook } from "./legend-workbook-io.mjs";
import { importLegacyJson } from "./legacy-import.mjs";
import { createUpdater, releasePage } from "./updater.mjs";

const rendererUrl = "coc-app://local/";
const rendererDir = fileURLToPath(new URL("../dist/renderer/", import.meta.url));
const preload = fileURLToPath(new URL("./preload.cjs", import.meta.url));
const icon = fileURLToPath(new URL("./ranked.ico", import.meta.url));
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const useSavedProfile = !app.isPackaged && app.commandLine.hasSwitch("use-saved-profile");
const { savedProfile, previewSeparate, localProfile, lockDirectory, dataDirectory } = previewDirectories({
  appData: app.getPath("appData"), localAppData: process.env.LOCALAPPDATA,
  userDataOverride: app.commandLine.getSwitchValue("user-data-dir"), useSavedProfile,
});
const launchIntent = createLaunchIntent(app.commandLine.hasSwitch("legend-history"), rendererUrl);
mkdirSync(lockDirectory, { recursive: true });
app.setPath("userData", lockDirectory);

protocol.registerSchemesAsPrivileged([
  { scheme: "coc-app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

function rendererAsset(request) {
  try {
    const url = new URL(request.url);
    if (url.host !== "local" || request.method !== "GET") return new Response(null, { status: 404 });
    const requested = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1));
    const file = resolve(rendererDir, requested);
    const fromRoot = relative(rendererDir, file);
    if (!fromRoot || fromRoot === ".." || fromRoot.startsWith(".." + sep) || isAbsolute(fromRoot)) {
      return new Response(null, { status: 404 });
    }
    return net.fetch(pathToFileURL(file).href);
  } catch {
    return new Response(null, { status: 404 });
  }
}

async function saveFile(window, bytes, name, extension, type) {
  const result = await dialog.showSaveDialog(window, {
    defaultPath: resolve(app.getPath("downloads"), name),
    filters: [{ name: type, extensions: [extension] }],
  });
  if (result.canceled || !result.filePath) return false;
  await writeFile(result.filePath, bytes);
  return true;
}

function savedReportTag(value) {
  const tag = typeof value === "string" ? value.trim().toUpperCase().replace(/^#/, "") : "";
  return /^[A-Z0-9]{2,20}$/.test(tag) ? "#" + tag : "";
}

const windowChannels = new WeakMap();
function bind(window, channel, handler) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame
      || event.senderFrame.url !== rendererUrl) return { ok: false, error: "请从排位助手窗口操作。" };
    try {
      return { ok: true, value: await handler(...args) };
    } catch (error) {
      const message = error?.code ? "操作失败，请检查保存位置和网络连接。" : error?.message;
      return { ok: false, error: message || "操作失败。" };
    }
  });
  if (!windowChannels.has(window)) {
    const channels = new Set();
    windowChannels.set(window, channels);
    window.once("closed", () => { for (const name of channels) ipcMain.removeHandler(name); });
  }
  windowChannels.get(window).add(channel);
}

function createWindow(database, storageWarnings) {
  const windowBackground = () => nativeTheme.shouldUseDarkColors ? "#0e161b" : "#f3f7f9";
  const window = new BrowserWindow({
    title: "coc查询工具",
    icon,
    width: 1280,
    height: 900,
    minWidth: 700,
    minHeight: 560,
    show: false,
    backgroundColor: windowBackground(),
    webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const updateBackground = () => window.setBackgroundColor(windowBackground());
  nativeTheme.on("updated", updateBackground);
  window.once("closed", () => nativeTheme.off("updated", updateBackground));
  bind(window, "coc:appearance", (preference) => {
    if (!["system", "light", "dark"].includes(preference)) throw new Error("外观选项无效。");
    if (nativeTheme.themeSource !== preference) nativeTheme.themeSource = preference;
  });
  const accountStore = createAccountStore(database, safeStorage);
  const playerClans = createPlayerClans(database);
  window.once("closed", playerClans.reset);
  const defenseNotes = createDefenseNoteStore(database.db);
  function newCacheGeneration() {
    const generation = randomUUID();
    database.setMeta("legend_cache_generation", generation);
    return generation;
  }
  const generation = database.getMeta("legend_cache_generation") || newCacheGeneration();
  const workbooks = createLegendSnapshots({
    directory: resolve(dataDirectory, "榜单缓存"),
    generation,
    read: readWorkbook, write: writeWorkbook,
  });
  const legendMetrics = createLegendMetricsService({ readHistory: database.playerHistory.readRecentLegend, onCollected: workbooks.record });
  const historyDirectory = resolve(dataDirectory, "legend-history");
  const history = createLegendHistoryReader(historyDirectory);
  bind(window, "coc:legend-start-view", async () => {
    if (launchIntent.wantsHistory()) return { page: "history", syncIfEmpty: true };
    try {
      const files = await readdir(historyDirectory);
      if (files.some(file => /^\d{4}-\d{2}-\d{2}(?:\.baseline)?\.ndjson\.gz$/.test(file))) return { page: "history" };
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    return { page: "overview" };
  });
  bind(window, "coc:legend-sample-dates", includeBattleDates => history.read("dates", { includeBattleDates: includeBattleDates === true }));
  bind(window, "coc:legend-collection-status", () => getLegendCollectionStatus(historyDirectory));
  bind(window, "coc:legend-collection-start", async () => {
    const status = await getLegendCollectionStatus(historyDirectory);
    if (status.state === "running" || status.state === "complete") return status;
    let token;
    try { token = accountStore.getDeveloperToken(); }
    catch (error) { return history.read("startCollection", { credentialError: error.message }); }
    return history.read("startCollection", { token });
  });
  bind(window, "coc:legend-sample-players", input => history.read("players", input));
  bind(window, "coc:search-archived-players", query => history.read("searchPlayers", query));
  bind(window, "coc:legend-band-overview", input => history.read("band", input));
  bind(window, "coc:legend-rank-band", () => history.read("rankBand"));
  bind(window, "coc:legend-sample-trend", input => history.read("trend", input));
  bind(window, "coc:legend-sample-query", input => history.read("query", input));
  bind(window, "coc:legend-sample-csv", async (view, input) => {
    const operations = new Map([["players","rosterCsv"],["strategies","strategyCsv"],["bandPlayers","bandCsv"]]);
    if (!operations.has(view)) throw new Error("请选择要导出的历史视图。");
    const file = await history.read(operations.get(view), input);
    return saveFile(window, file.text, file.name, "csv", "CSV 表格");
  });
  bind(window, "coc:legend-sample-sync", latestOnly => downloadLegendHistory(historyDirectory, { latestOnly: latestOnly === true }));
  window.once("closed", history.close);
  window.once("closed", legendMetrics.reset);
  let quitting = false, flushed = false;
  app.on("before-quit", event => {
    if (flushed || !workbooks.hasWork()) return;
    event.preventDefault();
    if (!quitting) {
      quitting = true;
      legendMetrics.reset();
      // A locked workbook must not keep an update installer waiting for the application.
      let timer;
      const deadline = new Promise(resolve => { timer = setTimeout(resolve, 8000); });
      void Promise.race([workbooks.flush(), deadline]).finally(() => {
        clearTimeout(timer);
        flushed = true;
        app.quit();
      });
    }
  });
  const temporaryGroups = createTemporaryGroupService({ snapshots: database.snapshots });
  window.once("closed", temporaryGroups.reset);
  let temporaryLookupId = 0;
  const legendBoards = new Map();
  let legendTokenRevision = 0;
  const reportSources = createReportSources(database.reports.load);
  bind(window, "coc:player-clans", tags => {
    let token;
    try { token = accountStore.getDeveloperToken(); } catch { /* Cached membership remains available offline. */ }
    return playerClans.list(tags, token, Array.from(legendBoards.values(), state => state.data).filter(Boolean));
  });
  async function savedDeveloperToken() {
    const token = await accountStore.getDeveloperToken();
    if (!token) throw new Error("请先保存 Supercell 开发者 API 令牌。");
    return token;
  }

  function loadLegendBoard(token, location = "global", force = false) {
    const key = legendBoardLocation(location);
    let state = legendBoards.get(key);
    if (state?.token !== token) {
      state = { token, data: null, pending: null };
      legendBoards.set(key, state);
    }
    if (state.pending) return state.pending;
    function stillCurrent() {
      if (window.isDestroyed() || legendBoards.get(key) !== state) {
        throw new Error("榜单查询已过期，请重新查询。");
      }
    }
    if (!force && state.data && freshLegendSnapshot(state.data.fetchedAt)) {
      return Promise.resolve({ ...state.data, cachedMetrics: workbooks.samples(state.data) });
    }
    state.pending = (async () => {
      const saved = await workbooks.restore(location);
      stillCurrent();
      if (!force && !state.data && saved) {
        const cachedMetrics = workbooks.samples(saved);
        legendMetrics.setRows(token, saved.rows, location, cachedMetrics);
        state.data = saved;
        return { ...saved, cachedMetrics, fromWorkbook: true, revalidate: !freshLegendSnapshot(saved.fetchedAt) };
      }
      const board = await fetchLegendLeaderboard({ token, location }, { checkCurrent: stillCurrent });
      stillCurrent();
      const cachedMetrics = workbooks.samples(board);
      legendMetrics.setRows(token, board.rows, location, cachedMetrics);
      workbooks.capture(board);
      state.data = board;
      return { ...board, cachedMetrics };
    })().finally(() => {
      state.pending = null;
      if (!state.data && legendBoards.get(key) === state) legendBoards.delete(key);
    });
    return state.pending;
  }
  const contents = window.webContents;
  const updates = createUpdater({ app, publish(state) {
    if (!contents.isDestroyed() && contents.mainFrame?.url === rendererUrl) {
      contents.send("coc:update-state-changed", state);
    }
  } });
  bind(window, "coc:update-state", updates.getUpdateState);
  bind(window, "coc:update-check", updates.checkForUpdates);
  bind(window, "coc:update-download", updates.downloadUpdate);
  bind(window, "coc:update-install", updates.installUpdate);
  bind(window, "coc:open-release-page", async () => {
    try {
      await shell.openExternal(releasePage);
      return true;
    } catch {
      return false;
    }
  });
  contents.once("did-finish-load", () => { void updates.checkForUpdates(); });
  async function withDefenseNotes(payload) {
    const raw = payload.raw;
    if (!raw.battleViews) return payload;
    return { ...payload, raw: { ...raw, battleViews: await defenseNotes.withNotes(raw.battleViews) } };
  }
  async function displayReport(payload, ownerTag, persisted) {
    reportSources.show(ownerTag, payload, persisted);
    return payload ? withDefenseNotes(payload) : null;
  }
  bind(window, "coc:accounts", async () => {
    const accounts = await accountStore.list();
    return storageWarnings.length ? { ...accounts, storageWarnings } : accounts;
  });
  bind(window, "coc:save-account", accountStore.saveAccount);
  bind(window, "coc:select-account", accountStore.selectAccount);
  bind(window, "coc:remove-account", accountStore.removeAccount);
  bind(window, "coc:save-developer-token", async (value) => {
    const saved = await accountStore.saveDeveloperToken(value);
    playerClans.reset();
    legendTokenRevision += 1;
    legendBoards.clear();
    const generation = newCacheGeneration();
    workbooks.reset(generation);
    legendMetrics.reset();
    temporaryGroups.reset();
    return saved;
  });
  bind(window, "coc:public-ip", () => getPublicIp());
  bind(window, "coc:copy-public-ip", (ip) => {
    if (typeof ip !== "string" || !isIP(ip)) throw new Error("无效的 IP 地址。");
    clipboard.writeText(ip);
  });
  bind(window, "coc:open-developer-portal", async () => {
    try {
      await shell.openExternal(developerPortal);
    } catch {
      throw new Error("无法打开浏览器，请手动访问上方显示的官方地址。");
    }
  });
  bind(window, "coc:save-defense-note", defenseNotes.save);
  bind(window, "coc:sample", () => displayReport(sampleReport()));
  bind(window, "coc:collect", async (input) => {
    const revision = legendTokenRevision;
    const token = validateDeveloperToken(input?.token) || await savedDeveloperToken();
    const profileRequestedAt = Date.now();
    const result = await collectData({ playerTag: input?.playerTag, token }, { snapshots: database.snapshots, playerHistory: database.playerHistory });
    if (revision !== legendTokenRevision) throw new Error("开发者令牌已更新，请重新打开村庄战报。");
    let fetchedAt = new Date().toISOString();
    const playerTag = savedReportTag(input?.playerTag);
    let persisted = false;
    try {
      if (playerTag) {
        fetchedAt = database.reports.save(playerTag, result.raw, fetchedAt);
        persisted = true;
        playerClans.remember(result.raw.profile, profileRequestedAt);
      }
    } catch (error) {
      console.warn(`Could not save the latest report: ${error?.message}`);
    }
    return displayReport({ ...result, fetchedAt }, playerTag, persisted);
  });
  bind(window, "coc:cached-report", async (tag) => {
    const playerTag = savedReportTag(tag);
    const saved = playerTag ? cachedReport(database.reports.load(playerTag), new Date(), database.playerHistory) : null;
    return displayReport(saved, playerTag);
  });
  bind(window, "coc:legend-leaderboard", async (input) => {
    const revision = legendTokenRevision;
    const token = await savedDeveloperToken();
    if (legendTokenRevision !== revision) throw new Error("开发者令牌已更新，请重新查询榜单。");
    return loadLegendBoard(token, input?.location, input?.force === true);
  });
  bind(window, "coc:legend-player-metrics", async (input) =>
    legendMetrics.fetchBatch(await savedDeveloperToken(), input?.playerTags, input?.location, input?.progressive === true));
  bind(window, "coc:legend-locations", async () => {
    const token = await savedDeveloperToken();
    const day = legendDayNumber(Date.now());
    let saved;
    try { saved = JSON.parse(database.getMeta("legend_region_list") ?? "null"); } catch {}
    if (saved?.day === day && Array.isArray(saved.locations) && saved.locations.length) return saved.locations;
    const locations = await fetchLegendLocations({ token });
    database.setMeta("legend_region_list", JSON.stringify({ day, locations }));
    return locations;
  });
  bind(window, "coc:clan", async clanTag => {
    const revision = legendTokenRevision;
    const clan = await fetchClan({ clanTag, token: await savedDeveloperToken() });
    if (revision !== legendTokenRevision) throw new Error("开发者令牌已更新，请重新打开部落资料。");
    return clan;
  });
  bind(window, "coc:temporary-query-history", database.temporaryQueries.list);
  bind(window, "coc:temporary-group-details", async (input) => {
    const revision = legendTokenRevision;
    const token = await savedDeveloperToken();
    if (revision !== legendTokenRevision) throw new Error("开发者令牌已更新，请重新查询村庄。");
    return temporaryGroups.fetch(input, token);
  });
  bind(window, "coc:temporary-player", async (input) => {
    const lookupId = ++temporaryLookupId;
    const group = input?.group;
    if (!group) {
      temporaryGroups.forget(savedReportTag(input?.playerTag));
      const revision = legendTokenRevision;
      const token = await savedDeveloperToken();
      const profileRequestedAt = Date.now();
      const result = await collectTemporaryPlayer({ token, playerTag: input?.playerTag, resolveClan: input?.resolveClan === true }, {
        playerHistory: database.playerHistory,
      });
      if (result.clan) {
        if (revision !== legendTokenRevision) throw new Error("开发者令牌已更新，请重新查询部落。");
        return result;
      }
      const { playerTag, playerName } = result.battleViews;
      if (lookupId === temporaryLookupId && revision === legendTokenRevision && !window.isDestroyed()) {
        temporaryGroups.remember(result);
      }
      try {
        database.temporaryQueries.record({ playerTag, playerName, lastQueriedAt: result.fetchedAt });
        playerClans.remember(result.profile, profileRequestedAt);
      } catch {
        console.warn("Could not save the temporary village query.");
      }
      return result;
    }
    const { raw, fetchedAt } = reportSources.resolve(group);
    return collectGroupedPlayer({ raw, fetchedAt, playerTag: input.playerTag, snapshots: database.snapshots });
  });
  bind(window, "coc:workbook", async (raw) => {
    const report = getReport(raw);
    const noted = raw.battleViews ? { ...raw, battleViews: await defenseNotes.withNotes(raw.battleViews) } : raw;
    const bytes = await workbookBytes(report, noted);
    const tag = report.groupTag.replace(/[^a-z0-9]/gi, "");
    const name = ["COC", tag, report.week].filter(Boolean).join("-") + ".xlsx";
    return saveFile(window, Buffer.from(bytes), name, "xlsx", "Excel 工作簿");
  });
  bind(window, "coc:image", (value, suppliedName) => {
    const bytes = value instanceof Uint8Array ? Buffer.from(value) : Buffer.alloc(0);
    if (bytes.length > 30 * 1024 * 1024 || !bytes.subarray(0, 8).equals(pngSignature)) {
      throw new Error("导出的图片格式无效或超出大小限制。");
    }
    const suggested = typeof suppliedName === "string" ? basename(suppliedName) : "";
    const name = /^[\w\u3400-\u9fff-]+\.png$/i.test(suggested) ? suggested : "COC-排位流派.png";
    return saveFile(window, bytes, name, "png", "PNG 图片");
  });
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.once("ready-to-show", () => window.show());
  window.loadURL(rendererUrl).catch(() => {
    dialog.showErrorBox("部落冲突排位助手", "无法打开程序界面。请重新解压或启动软件。");
    app.quit();
  });
  return window;
}

if (!app.requestSingleInstanceLock({ openLegendHistory: launchIntent.wantsHistory() })) {
  app.quit();
} else {
  if (localProfile !== lockDirectory) {
    mkdirSync(localProfile, { recursive: true });
    app.setPath("userData", localProfile);
  }
  if (previewSeparate) {
    const key = JSON.parse(readFileSync(resolve(savedProfile, "Local State"), "utf8")).os_crypt;
    const runtimeState = resolve(localProfile, "Local State");
    const state = existsSync(runtimeState) ? JSON.parse(readFileSync(runtimeState, "utf8")) : {};
    if (key && JSON.stringify(state.os_crypt) !== JSON.stringify(key)) {
      // The preview holds its runtime lock here, before Chromium starts.
      // Some Windows redirected profiles do not support a rename to Local State.
      writeFileSync(runtimeState, JSON.stringify({ ...state, os_crypt: key }));
    }
  }
  app.on("second-instance", (_event, _argv, _cwd, request) => {
    launchIntent.activate(BrowserWindow.getAllWindows()[0], request);
  });
  app.whenReady().then(() => {
    protocol.handle("coc-app", rendererAsset);
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    Menu.setApplicationMenu(null);
    const userData = dataDirectory;
    const databaseFile = resolve(userData, "coc-ranked.db");
    let database;
    const storageWarnings = [];
    try {
      database = openDatabase(databaseFile);
      const { from, to, backup } = database.migration;
      if (from !== to) console.info(`Database migrated v${from} -> v${to}${backup ? `, backup: ${backup}` : ""}`);
      storageWarnings.push(...(importLegacyJson(database, userData)?.warnings ?? []));
    } catch (error) {
      database?.close();
      dialog.showErrorBox("部落冲突排位助手", `无法打开本地数据库：${databaseFile}\n\n${error?.message ?? ""}`);
      app.quit();
      return;
    }
    try {
      storageWarnings.push(...(importAccountsJson(database, safeStorage, resolve(userData, "accounts.json"))?.warnings ?? []));
    } catch {
      storageWarnings.push("暂时无法导入旧版村庄和令牌。旧配置已保留，下次启动会重试。");
    }
    app.on("will-quit", () => database.close());
    createWindow(database, storageWarnings);
  });
  app.on("window-all-closed", () => app.quit());
}
