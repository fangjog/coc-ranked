import { listLegendSamples, queryLegendSamples, queryLegendSamplePlayers, queryLegendBandOverview, searchArchivedPlayers } from "../legend-sample-archive.mjs";
import { bandCsv, rosterCsv, strategyCsv } from "./legend-history-csv.mjs";
import { runLegendCollection } from "../legend-sample-collection.mjs";

function startCollection(directory, { token, credentialError }) {
  // Resolve IPC as soon as the worker acquires or joins the job. Collection
  // continues here while any window can read the durable progress record.
  return new Promise((resolve, reject) => {
    runLegendCollection({ directory, onStatus: resolve, getToken() {
      if (credentialError) throw new Error(credentialError);
      return token;
    } }).catch(reject);
  });
}
const operations = { dates: listLegendSamples, query: queryLegendSamples, players: queryLegendSamplePlayers, band:queryLegendBandOverview,
  searchPlayers: searchArchivedPlayers,
  rankBand: async directory => (await import("../legend-sample-rank-band.mjs")).readLatestRankBand(directory), rosterCsv, strategyCsv, bandCsv, startCollection };
process.parentPort.on("message", async ({ data: { id, operation, directory, input } }) => {
  try {
    const read = operation === "trend" ? (await import("../legend-sample-trend.mjs")).queryLegendSampleTrend : operations[operation];
    const value = await read(directory, input);
    process.parentPort.postMessage({ id, ok: true, value });
  } catch (error) {
    process.parentPort.postMessage({ id, ok: false, error: error?.message || "读取历史归档失败。" });
  }
});
