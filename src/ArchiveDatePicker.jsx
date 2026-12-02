import { useId, useRef, useState } from "react";
import "./archive-date-picker.css";

const weekdays = ["一", "二", "三", "四", "五", "六", "日"];

function calendarDate(month, day, offset = 0) {
  const date = new Date(month + "-01T00:00:00Z");
  date.setUTCMonth(date.getUTCMonth() + offset, day);
  return date;
}

export default function ArchiveDatePicker({ label, value, days, min, max, onChange }) {
  const id = useId();
  const popup = useRef(null);
  const trigger = useRef(null);
  const initialMonth = (value || days.at(-1) || new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" })).slice(0, 7);
  const [month, setMonth] = useState(initialMonth);
  const offset = (calendarDate(month, 1).getUTCDay() + 6) % 7;
  const cellCount = 7 * Math.ceil((offset + calendarDate(month, 0, 1).getUTCDate()) / 7);
  const available = new Set(days);
  return <span className="archive-date-field">
    <span>{label}</span>
    <button type="button" ref={trigger} className="archive-date-trigger" popoverTarget={id} aria-haspopup="dialog"
      aria-label={label + (value ? " " + value : "")} onClick={() => setMonth(initialMonth)}>
      {value || "选择日期"} <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <rect x="2.5" y="4" width="15" height="13.5" rx="2"/><path d="M6.5 2v4M13.5 2v4M3 8.5h14"/>
      </svg>
    </button>
    <span ref={popup} id={id} popover="auto" role="dialog" aria-label={label + "日历"} className="archive-calendar">
      <span className="archive-calendar-month">
        <button type="button" aria-label="上个月" onClick={() => setMonth(calendarDate(month, 1, -1).toISOString().slice(0, 7))}>‹</button>
        <strong aria-live="polite">{month.slice(0, 4)} 年 {Number(month.slice(5))} 月</strong>
        <button type="button" aria-label="下个月" onClick={() => setMonth(calendarDate(month, 1, 1).toISOString().slice(0, 7))}>›</button>
      </span>
      <span className="archive-calendar-days">
        {weekdays.map(name => <span aria-hidden="true" key={name}>{name}</span>)}
        {Array.from({ length: cellCount }, (_, index) => {
          const date = calendarDate(month, index - offset + 1);
          const iso = date.toISOString().slice(0, 10);
          return <button type="button" key={iso} aria-label={iso} aria-pressed={value === iso}
            disabled={!available.has(iso) || (min && iso < min) || (max && iso > max)} onClick={() => {
              onChange(iso);
              popup.current.hidePopover();
              trigger.current.focus({ preventScroll: true });
            }}>{date.getUTCDate()}</button>;
        })}
      </span>
    </span>
  </span>;
}
