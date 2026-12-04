import { measuredValue } from "../legend-sample-player-filters.mjs";
export { matchesNetworkFilters, measuredValue, netBands, rateBands, valueBand } from "../legend-sample-player-filters.mjs";

export function playerRadius(player, sizeBy, netExtent) {
  if (sizeBy === "rank") return [9, 7.8, 6.6, 5.1, 3.8, 2.9][player.tier];
  const value = sizeBy === "sample" ? player.stats?.attackCount : measuredValue(player.stats, sizeBy);
  if (!Number.isFinite(value)) return 2.6;
  let fraction = value;
  if (sizeBy === "sample") fraction = value / 16;
  if (sizeBy === "net") {
    const [min, max] = netExtent;
    fraction = max > min ? (value - min) / (max - min) : .5;
  }
  return Math.sqrt(9 + 60 * Math.max(0, Math.min(1, fraction)));
}
