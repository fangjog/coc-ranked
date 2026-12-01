import { listLegendSamples, queryLegendSamples, queryLegendSamplePlayers, queryLegendBandOverview } from "../legend-sample-archive.mjs";
import { bandCsv, rosterCsv, strategyCsv } from "./legend-history-csv.mjs";

const operations = { dates: listLegendSamples, query: queryLegendSamples, players: queryLegendSamplePlayers, band:queryLegendBandOverview,
  rankBand: async directory => (await import("../legend-sample-rank-band.mjs")).readLatestRankBand(directory), rosterCsv, strategyCsv, bandCsv };
process.parentPort.on("message", async ({ data: { id, operation, directory, input } }) => {
  try {
    const read = operation === "trend" ? (await import("../legend-sample-trend.mjs")).queryLegendSampleTrend : operations[operation];
    const value = await read(directory, input);
    process.parentPort.postMessage({ id, ok: true, value });
  } catch (error) {
    process.parentPort.postMessage({ id, ok: false, error: error?.message || "读取历史归档失败。" });
  }
});
