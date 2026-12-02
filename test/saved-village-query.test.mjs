import assert from "node:assert/strict";
import test from "node:test";
import { createSavedVillageQuery } from "../src/saved-village-query.mjs";

test("常用村庄每次打开取实时数据，只有同标签的在途查询会合并", async () => {
  const calls = [];
  let finish;
  const query = createSavedVillageQuery({
    collect({ playerTag }) {
      calls.push(playerTag);
      if (calls.length === 1) return new Promise(resolve => { finish = resolve; });
      return { fetchedAt: calls.length };
    },
    cachedReport() { assert.fail("实时查询成功时不读取周报缓存"); },
  });
  const first = query("#AAA", true);
  assert.equal(query("#AAA", true), first);
  assert.deepEqual(await query("#BBB", true), { payload: { fetchedAt: 2 } });
  finish({ fetchedAt: 1 });
  assert.deepEqual(await first, { payload: { fetchedAt: 1 } });
  assert.deepEqual(await query("#AAA", true), { payload: { fetchedAt: 3 } });
  assert.deepEqual(calls, ["#AAA", "#BBB", "#AAA"]);
});

test("断网与未设令牌只回退到所点村庄的本周缓存，并标出保存时间", async () => {
  const saved = { fetchedAt: "2026-12-01T05:30:00.000Z" };
  const calls = [];
  const query = createSavedVillageQuery({
    collect({ playerTag }) { calls.push(["api", playerTag]); throw new Error("无法连接服务器。"); },
    cachedReport(tag) { calls.push(["cache", tag]); return tag === "#AAA" ? saved : null; },
  });
  const fallback = await query("#AAA", true);
  assert.equal(fallback.payload, saved);
  assert.match(fallback.notice, /实时查询失败.*2026-12-01 13:30:00/);
  const offline = await query("#BBB", false);
  assert.equal(offline.payload, null);
  assert.match(offline.notice, /未设置.*暂无.*本周战报/);
  assert.deepEqual(calls, [["api", "#AAA"], ["cache", "#AAA"], ["cache", "#BBB"]]);
});
