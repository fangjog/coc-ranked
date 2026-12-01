import { useState } from "react";

export default function HistoryCsvButton({ view, query, disabled, label = "导出 CSV" }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    setBusy(true); setError("");
    try { await window.cocApp.exportLegendSampleCsv(view, query); }
    catch (e) { setError(e.message || "导出历史统计失败。"); }
    finally { setBusy(false); }
  }
  return <>
    <button type="button" disabled={busy || disabled} onClick={save} title="导出当前筛选的全部结果">
      {busy ? "正在导出…" : label}
    </button>
    {error && <span className="feedback error" role="alert">{error}</span>}
  </>;
}
