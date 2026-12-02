import { useCallback, useEffect, useRef, useState } from "react";

const count = new Intl.NumberFormat("zh-CN");

export function useLegendCollection(onArchiveChange) {
  const [status, setStatus] = useState(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const [startError, setStartError] = useState("");
  const current = useRef(null);
  const startingRequest = useRef(false);
  const generation = useRef(0);
  const running = status?.state === "running";
  const accept = useCallback(next => {
    const last = current.current;
    current.current = next;
    setStatus(next);
    setError("");
    if (next.state !== "idle") setStartError("");
    if (last && (next.state === "complete" || next.state === "error") &&
        (last.state !== next.state || last.runId !== next.runId || last.runDate !== next.runDate)) {
      onArchiveChange();
    }
  }, [onArchiveChange]);

  useEffect(() => {
    const api = window.cocApp;
    if (!api?.getLegendCollectionStatus) return;
    let active = true;
    let reading = false;
    async function refresh() {
      if (reading || startingRequest.current) return;
      const id = generation.current;
      reading = true;
      try {
        const next = await api.getLegendCollectionStatus();
        if (active && generation.current === id) accept(next);
      } catch (e) {
        if (active && generation.current === id) setError(e.message || "读取采集进度失败。");
      } finally { reading = false; }
    }
    void refresh();
    const timer = setInterval(refresh, running ? 1500 : 15000);
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [running, accept]);

  async function start() {
    if (startingRequest.current || current.current?.state === "running") return;
    generation.current++;
    startingRequest.current = true;
    setStarting(true);
    setError("");
    setStartError("");
    try {
      accept(await window.cocApp.startLegendCollection());
    } catch (e) {
      setStartError(e.message || "启动采集失败，请重试。");
    } finally {
      startingRequest.current = false;
      setStarting(false);
    }
  }
  return { status, starting, running, retry: Boolean(startError) || status?.state === "error", error: startError || error, start };
}

export function CollectionProgress({ status, starting, error }) {
  const state = starting ? "running" : status?.state;
  if (error || (!starting && state === "error")) return <p className="feedback error" role="alert">{error || status.message || "采集中断，可重新采集。"}</p>;
  if (state !== "running" && state !== "complete") return null;
  const day = status?.settledBattleDate;
  const heading = day ? day + " 联赛日" : "联赛日采集";
  const phase = starting ? "starting" : status.phase;
  const players = status?.players ?? 0;
  if (state === "complete") return <p className="collection-complete" role="status">
    {heading}已采集 · {count.format(players)} 名玩家
    {Number.isFinite(status.battles) && <> · {count.format(status.battles)} 场战斗</>}
  </p>;
  const boards = phase === "boards";
  const labels = { starting: "正在准备采集", boards: "正在读取排行榜", seeds: "正在采集榜单玩家", opponents: "正在补采对手战报", saving: "正在保存归档" };
  const max = boards ? status.totalBoards : status?.target;
  const value = boards ? status.boards : players;
  const determinate = (boards || phase === "seeds" || phase === "opponents") && max > 0 && Number.isFinite(value);
  return <div className="collection-progress">
    <div className="collection-progress-line"><strong>{heading}</strong><span role="status">{labels[phase] || "正在采集"}</span>
      {determinate && <span>{count.format(value)} / {count.format(max)} {boards ? "个榜单" : "名玩家"}</span>}</div>
    <progress aria-label={boards ? "榜单采集进度" : "战报采集进度"} max={determinate ? max : 1} value={determinate ? value : undefined}/>
  </div>;
}
