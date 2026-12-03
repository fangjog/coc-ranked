import { createContext, useContext, useLayoutEffect, useRef } from "react";

const LayerBack = createContext(null);

export function useReportBack(handler) {
  const layer = useContext(LayerBack);
  useLayoutEffect(() => {
    if (!handler || !layer) return;
    layer.handlers.set(layer.id, handler);
    return () => layer.handlers.delete(layer.id);
  }, [handler, layer]);
  return handler && layer ? () => layer.onBack(handler) : handler;
}

export default function ReportDialog({ entries, onBack, onClose, search, feedback, children }) {
  const dialog = useRef(null);
  const back = useRef(null);
  const previous = useRef(null);
  const handlers = useRef(new Map());
  const open = entries.length > 0;
  const top = entries.at(-1);

  useLayoutEffect(() => {
    if (open && !dialog.current.open) dialog.current.showModal();
    if (!open && dialog.current.open) dialog.current.close();
  }, [open]);
  useLayoutEffect(() => {
    const prior = previous.current;
    previous.current = top;
    if (!top) return;
    const target = prior?.parentId === top.id && prior.trigger?.isConnected ? prior.trigger : back.current;
    target?.focus({ preventScroll: true });
  }, [top?.id]);

  function backFromTop() {
    onBack(handlers.current.get(top?.id));
  }
  return <dialog ref={dialog} className="report-dialog" aria-label={top?.kind === "clan" ? "部落资料" : "村庄战报"} onCancel={e => { e.preventDefault(); backFromTop(); }}>
    <header className="drill-header">
      <button type="button" ref={back} onClick={backFromTop} className="back-button">← 返回</button>
      <span className="drill-current">{top?.name || top?.tag}</span>
      {search}
      <button type="button" className="close-report" aria-label="关闭战报" onClick={onClose}>×</button>
    </header>
    {feedback}
    {entries.map(entry => <LayerBack.Provider key={entry.id} value={{ id: entry.id, handlers: handlers.current, onBack }}>
      <div className="drill-layer" hidden={entry.id !== top.id}>
        <div className="drill-content">{children(entry)}</div>
      </div>
    </LayerBack.Provider>)}
  </dialog>;
}
