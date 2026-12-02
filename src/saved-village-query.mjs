import { formatTime } from "./battle-time.mjs";

export function createSavedVillageQuery(api) {
  const pending = new Map();

  async function load(tag, online) {
    let reason = "未设置开发者 API 令牌。";
    if (online) {
      try {
        const payload = await api.collect({ playerTag: tag, token: "" });
        return { payload };
      } catch (error) {
        reason = "实时查询失败。" + (error?.message || "");
      }
    }
    const payload = await api.cachedReport(tag);
    const source = payload ? "显示本机 " + formatTime(payload.fetchedAt) + " 保存的战报。" : "本机暂无该村庄的本周战报。";
    return { payload, notice: reason + source };
  }

  return (tag, online) => {
    const key = (online ? "api/" : "local/") + tag;
    if (!pending.has(key)) {
      const request = load(tag, online).finally(() => pending.delete(key));
      pending.set(key, request);
    }
    return pending.get(key);
  };
}
