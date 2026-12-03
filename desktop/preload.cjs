const { contextBridge, ipcRenderer } = require("electron");

function invoke(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args).then((result) => {
    if (!result.ok) throw new Error(result.error);
    return result.value;
  });
}

contextBridge.exposeInMainWorld("cocApp", {
  setAppearance: (preference) => invoke("coc:appearance", preference),
  collect: (input) => invoke("coc:collect", input),
  fetchLegendLeaderboard: (input) => invoke("coc:legend-leaderboard", input),
  fetchLegendPlayerMetrics: (input) => invoke("coc:legend-player-metrics", input),
  fetchLegendLocations: () => invoke("coc:legend-locations"),
  listLegendSamples: (includeBattleDates = false) => invoke("coc:legend-sample-dates", includeBattleDates),
  startLegendCollection: () => invoke("coc:legend-collection-start"),
  getLegendCollectionStatus: () => invoke("coc:legend-collection-status"),
  legendStartView: () => invoke("coc:legend-start-view"),
  onOpenLegendHistory: callback => {
    const listener = () => callback();
    ipcRenderer.on("coc:open-legend-history", listener);
    return () => ipcRenderer.removeListener("coc:open-legend-history", listener);
  },
  queryLegendSamplePlayers: (input) => invoke("coc:legend-sample-players", input),
  searchArchivedPlayers: (query) => invoke("coc:search-archived-players", query),
  queryLegendBandOverview: (input) => invoke("coc:legend-band-overview", input),
  readLatestRankBand: () => invoke("coc:legend-rank-band"),
  queryLegendSampleTrend: (input) => invoke("coc:legend-sample-trend", input),
  queryLegendSamples: (input) => invoke("coc:legend-sample-query", input),
  exportLegendSampleCsv: (view, input) => invoke("coc:legend-sample-csv", view, input),
  syncLegendSamples: (latestOnly = false) => invoke("coc:legend-sample-sync", latestOnly === true),
  fetchTemporaryPlayer: (input) => invoke("coc:temporary-player", input),
  fetchClan: (clanTag) => invoke("coc:clan", clanTag),
  fetchTemporaryGroupDetails: (input) => invoke("coc:temporary-group-details", input),
  getTemporaryQueryHistory: () => invoke("coc:temporary-query-history"),
  getPlayerClans: tags => invoke("coc:player-clans", tags),
  cachedReport: (tag) => invoke("coc:cached-report", tag),
  listAccounts: () => invoke("coc:accounts"),
  saveAccount: (input) => invoke("coc:save-account", input),
  selectAccount: (tag) => invoke("coc:select-account", tag),
  removeAccount: (tag) => invoke("coc:remove-account", tag),
  saveDeveloperToken: (token) => invoke("coc:save-developer-token", token),
  getPublicIp: () => invoke("coc:public-ip"),
  copyPublicIp: (ip) => invoke("coc:copy-public-ip", ip),
  openDeveloperPortal: () => invoke("coc:open-developer-portal"),
  saveDefenseNote: (input) => invoke("coc:save-defense-note", input),
  sample: () => invoke("coc:sample"),
  downloadWorkbook: (input) => invoke("coc:workbook", input),
  saveImage: (bytes, name) => invoke("coc:image", bytes, name),
  getUpdateState: () => invoke("coc:update-state"),
  checkForUpdates: () => invoke("coc:update-check"),
  downloadUpdate: () => invoke("coc:update-download"),
  installUpdate: () => invoke("coc:update-install"),
  openReleasePage: () => invoke("coc:open-release-page"),
  onUpdateState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("coc:update-state-changed", listener);
    return () => ipcRenderer.removeListener("coc:update-state-changed", listener);
  },
});
