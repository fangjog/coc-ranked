import { createPlayerClanLookup, normalizeTag } from "../collector.mjs";

const freshness = 10 * 60_000;

export function createPlayerClans(database, { now = Date.now, makeLookup = createPlayerClanLookup } = {}) {
  // Keep observed membership separate from the user's editable village settings.
  const save = database.db.prepare(`
    INSERT INTO meta(key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
    WHERE json_extract(excluded.value, '$.observedAt') > json_extract(meta.value, '$.observedAt')
  `);
  const oldProfile = database.db.prepare("SELECT data -> '$.profile' AS profile, fetched_at FROM reports WHERE player_tag = ?");
  let session;

  function remember(profile, observedAt) {
    const tag = normalizeTag(profile?.playerTag);
    if (!tag || typeof profile.clanTag !== "string" || typeof profile.clanName !== "string" || !Number.isFinite(observedAt)) return;
    const clan = { clanTag: profile.clanTag, clanName: profile.clanName, observedAt };
    save.run("player_clan:" + tag, JSON.stringify(clan));
  }

  function cached(tag) {
    const value = database.getMeta("player_clan:" + tag);
    if (value) return JSON.parse(value);
    // Only extract the old report's profile. Inflating the battle ledgers can cost megabytes per row.
    const row = oldProfile.get(tag);
    if (!row?.profile) return null;
    const profile = JSON.parse(row.profile);
    if (profile?.playerTag !== tag || typeof profile.clanTag !== "string" || typeof profile.clanName !== "string") return null;
    const observedAt = Date.parse(row.fetched_at);
    remember(profile, observedAt);
    return { clanName: profile.clanName, clanTag: profile.clanTag, observedAt };
  }

  function refresh(state, tag) {
    if (state.pending.has(tag)) return state.pending.get(tag);
    const lane = state.nextLane;
    state.nextLane = (lane + 1) % state.lanes.length;
    const task = state.lanes[lane].then(async () => {
      const at = now();
      if (state !== session || state.blockedUntil > at || state.retryAt.get(tag) > at) return;
      const last = cached(tag);
      if (last && at - last.observedAt < freshness) return;
      try {
        const profile = await state.lookup(tag);
        if (state === session) remember(profile, at);
        state.retryAt.delete(tag);
      } catch (error) {
        const retryAt = now() + 60_000;
        if (error.status === 403 || error.status === 429) state.blockedUntil = retryAt;
        else state.retryAt.set(tag, retryAt);
      }
    }).finally(() => state.pending.delete(tag));
    state.pending.set(tag, task);
    state.lanes[lane] = task.catch(() => {});
    return task;
  }

  async function list(input, token, boards = []) {
    const tags = new Set((Array.isArray(input) ? input.slice(0, 50) : []).map(normalizeTag).filter(Boolean));
    if (!tags.size) return {};
    for (const board of boards) {
      const at = Date.parse(board?.fetchedAt);
      if (!Number.isFinite(at)) continue;
      for (const row of board.rows) {
        if (tags.has(row.playerTag) && row.clanTag && at > (cached(row.playerTag)?.observedAt ?? -Infinity)) remember(row, at);
      }
    }
    if (token) {
      if (session?.token !== token) session = { token, lookup: makeLookup(token), pending: new Map(), retryAt: new Map(),
        blockedUntil: 0, nextLane: 0, lanes: Array.from({ length: 3 }, () => Promise.resolve()) };
      await Promise.all(Array.from(tags, tag => refresh(session, tag)));
    }
    const result = {};
    for (const tag of tags) {
      const last = cached(tag);
      if (last) result[tag] = { clanName: last.clanName, clanTag: last.clanTag };
    }
    return result;
  }

  return { list, remember, reset: () => { session = undefined; } };
}
