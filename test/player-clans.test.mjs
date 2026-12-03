import assert from "node:assert/strict";
import test from "node:test";
import { createPlayerClanLookup } from "../collector.mjs";
import { openDatabase } from "../desktop/database.mjs";
import { createPlayerClans } from "../desktop/player-clans.mjs";

const first = { clanTag: "#HOME", clanName: "Home" };
const next = { clanTag: "#AWAY", clanName: "Away" };
const noClan = { clanTag: "", clanName: "" };
const player = "#PLAYER";

test("visible player rows reuse old reports and boards and refresh only the village profile", async t => {
  const database = openDatabase(":memory:");
  t.after(() => database.close());
  let when = Date.parse("2026-12-03T08:00:00Z");
  database.reports.save(player, { profile: { playerTag: player, ...first } }, new Date(when).toISOString());
  const pending = [];
  const calls = [];
  const directory = createPlayerClans(database, { now: () => when, makeLookup: () => async tag => {
    calls.push(tag);
    return { playerTag: tag, ...await pending.shift() };
  } });
  const board = { fetchedAt: new Date(when - 1000).toISOString(), rows: [
    { playerTag: player, ...next }, { playerTag: "#ROSTER", ...next }, { playerTag: "#SKIP", ...first },
  ] };
  assert.deepEqual(await directory.list([player, "#ROSTER", "invalid tag"], "token", [board]), {
    [player]: first, "#ROSTER": next,
  });
  assert.deepEqual(calls, []);
  assert.deepEqual(await directory.list(["#SKIP"], ""), {});

  when += 11 * 60_000;
  let finish;
  pending.push(new Promise(resolve => { finish = resolve; }));
  const a = directory.list([player, player], "token");
  const b = directory.list(["player"], "token");
  await Promise.resolve();
  assert.deepEqual(calls, [player]);
  // A fresh explicit report observed after the list's request must win, including leaving a clan.
  directory.remember({ playerTag: player, ...noClan }, ++when);
  finish(next);
  assert.deepEqual(await a, { [player]: noClan });
  assert.deepEqual(await b, await a);
  assert.deepEqual(await createPlayerClans(database).list([player], ""), { [player]: noClan });
});

test("the lightweight lookup validates the requested tag and never calls a battle endpoint", async t => {
  const database = openDatabase(":memory:");
  t.after(() => database.close());
  const paths = [];
  const directory = createPlayerClans(database, { makeLookup: token => createPlayerClanLookup(token, {
    requestIntervalMs: 0, fetchImpl: async address => {
      const path = decodeURIComponent(new URL(address).pathname);
      paths.push(path);
      switch (path) {
        case "/v1/players/#ONE": return Response.json({ tag: "#ONE", clan: { name: " Home ", tag: "#HOME" } });
        case "/v1/players/#TWO": return Response.json({ tag: "#TWO" });
        case "/v1/players/#WRONG": return Response.json({ tag: "#ONE" });
        default: return Response.json({}, { status: 404 });
      }
    },
  }) });
  const tags = ["#ONE", "#TWO", "#WRONG", "#MISSING"];
  assert.deepEqual(await directory.list(tags, "token"), { "#ONE": first, "#TWO": noClan });
  assert.deepEqual(paths.sort(), tags.map(tag => "/v1/players/" + tag).sort());
  assert.deepEqual(await directory.list(tags, "token"), { "#ONE": first, "#TWO": noClan });
  assert.equal(paths.length, 4);
});
