import assert from "node:assert/strict";
import test from "node:test";
import { fetchClan } from "../collector.mjs";
import { collectTemporaryPlayer } from "../desktop/service.mjs";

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

function tagLookup(responses, resolveClan = true) {
  const paths = [];
  const result = collectTemporaryPlayer({ playerTag: " c1an ", token: input.token, resolveClan }, {
    requestIntervalMs: 0, fetchImpl: async url => {
      const path = decodeURIComponent(new URL(url).pathname);
      paths.push(path);
      const response = responses[path];
      assert.ok(response, path);
      return typeof response === "number" ? new Response(null, { status: response }) : Response.json(response);
    },
  });
  return { paths, result };
}

test("tag search opens the roster on a missing player profile and retains player-only links", async () => {
  const player = "/v1/players/#C1AN", clan = "/v1/clans/#C1AN";
  const responses = { [player]: 404, [clan]: { tag: "#C1AN", name: "Test Clan", memberList: [] } };
  const search = tagLookup(responses);
  const found = await search.result;
  assert.equal(found.clan.tag, "#C1AN");
  assert.equal(found.battleViews, undefined);
  assert.deepEqual(search.paths, [player, clan]);

  const playerOnly = tagLookup(responses, false);
  await assert.rejects(playerOnly.result, { status: 404 });
  assert.deepEqual(playerOnly.paths, [player]);

  const sameTag = tagLookup({ ...responses, [player]: { tag: "#C1AN", name: "Player" }, [player + "/battlelog"]: 404 });
  assert.equal((await sameTag.result).profile.playerName, "Player");
  assert.deepEqual(sameTag.paths, [player, player + "/battlelog"]);
});

test("tag search reports a combined miss only after two official 404s", async () => {
  const player = "/v1/players/#C1AN", clan = "/v1/clans/#C1AN";
  await assert.rejects(tagLookup({ [player]: 404, [clan]: 404 }).result,
    { status: 404, message: /未找到该标签对应的玩家或部落/ });
  const denied = tagLookup({ [player]: 403 });
  await assert.rejects(denied.result, { status: 403 });
  assert.deepEqual(denied.paths, [player]);
  await assert.rejects(tagLookup({ [player]: 404, [clan]: 403 }).result, { status: 403 });
});
