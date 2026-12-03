import assert from "node:assert/strict";
import test from "node:test";
import { fetchClan } from "../collector.mjs";

const input = { clanTag: " #c1an ", token: "test-token" };

test("clan lookup returns the requested profile and navigable members in clan rank order", async () => {
  const data = { tag: "#C1AN", name: " Test Clan ", description: "中文简介", clanLevel: 24,
    location: { name: "International" }, warLeague: { name: "Master League I" }, clanPoints: 0, members: 3,
    memberList: [
      { tag: "#P002", name: " Bravo ", role: "admin", clanRank: 2, trophies: 5340, townHallLevel: 18 },
      { tag: "#P003", name: "Bravo" },
      { tag: "#P001", name: "Ace", role: "leader", clanRank: 1, trophies: 0, townHallLevel: 19 },
      { tag: "#P001", name: "Duplicate" }, { tag: " / " }, null,
    ] };
  const result = await fetchClan(input, { fetchImpl: async (url, options) => {
    assert.equal(url, "https://api.clashofclans.com/v1/clans/%23C1AN");
    assert.equal(options.headers.Authorization, "Bearer test-token");
    return Response.json(data);
  } });
  assert.deepEqual(result, { tag: "#C1AN", name: "Test Clan", description: "中文简介", level: 24, members: 3,
    points: 0, location: "International", warLeague: "Master League I", memberList: [
      { tag: "#P001", name: "Ace", role: "leader", rank: 1, trophies: 0, townHallLevel: 19 },
      { tag: "#P002", name: "Bravo", role: "admin", rank: 2, trophies: 5340, townHallLevel: 18 },
      { tag: "#P003", name: "Bravo", role: "", rank: null, trophies: null, townHallLevel: null },
    ] });
});

test("invalid, missing and mismatched clans cannot open another clan's roster", async () => {
  await assert.rejects(fetchClan({ ...input, clanTag: "/bad/path" }, { fetchImpl: assert.fail }), { status: 400 });
  await assert.rejects(fetchClan(input, { fetchImpl: async () => new Response(null, { status: 404 }) }),
    { status: 404, message: /部落/ });
  await assert.rejects(fetchClan(input, { fetchImpl: async () => Response.json({ tag: "#OTHER", memberList: [] }) }), { status: 502 });
});
