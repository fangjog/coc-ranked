import { useEffect, useRef, useState } from "react";
import { netBands, rateBands } from "./network-metrics.mjs";
import { matchesStyleName } from "./strategy-search.mjs";

export const emptyFilters = { styles: [], rate: "", net: "", attack: 0, sample: 0, perStyle: false };
const rateOptions = [...rateBands, { id: "at75", label: "至少 75%" }, { id: "perfect", label: "100%" }];
const netOptions = [...netBands, { id: "positive", label: "正净杯（>0）" }, { id: "at40", label: "至少 +40" }];
const attackOptions = [240, 280, 300, 320].map(id => ({ id, label: `至少 +${id}` }));

function StylePicker({ styles, selected, onToggle }) {
  const menu = useRef(null);
  const [query, setQuery] = useState("");
  useEffect(() => {
    const dismiss = event => {
      if (menu.current?.open && !menu.current.contains(event.target)) menu.current.open = false;
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, []);
  const names = [...new Set([...styles, ...selected])].filter(name => matchesStyleName(name, query));
  return <details ref={menu} className="network-style-picker" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
  }} onKeyDown={event => {
    if (event.key === "Escape") { menu.current.open = false; menu.current.querySelector("summary").focus(); }
  }}>
    <summary aria-label="筛选流派，可多选">流派 <b>{selected.length ? selected.join(" ∩ ") : "全部"}</b></summary>
    <div className="network-style-options" role="group" aria-label="同时用过的流派">
      <input type="search" aria-label="搜索流派" placeholder="搜流派，如龙、蓝胖" value={query} onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing && names.length) {
            event.preventDefault(); onToggle(names[0]);
          }
        }} />
      <strong>同时用过</strong>
      {names.map(name => <label key={name}><input type="checkbox" checked={selected.includes(name)} onChange={() => onToggle(name)} />{name}</label>)}
      {!names.length && <span>{query ? "没有匹配的流派" : "暂无已识别流派"}</span>}
    </div>
  </details>;
}

function MetricFilter({ label, value, options, onChange, title }) {
  return <label className="network-filter" title={title}>{label}
    <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      <option value="">不限</option>{options.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
    </select>
  </label>;
}

const samples = [{ id: 4, label: "至少 4 场" }, { id: 8, label: "至少 8 场" }, { id: 16, label: "至少 16 场" }];

export function playerFilterCount(filters, single = false) {
  return (single ? 0 : filters.styles.length) + [filters.rate, filters.net, filters.attack, filters.sample].filter(Boolean).length;
}

export default function PlayerFilters({ styles, filters, onChange, onReset, count, single = false, periodLabel }) {
  const canUseStyleRates = !single && filters.styles.length > 0 && Boolean(filters.rate);
  const useStyleRates = canUseStyleRates && filters.perStyle;
  function toggleStyle(name) {
    onChange("styles", filters.styles.includes(name)
      ? filters.styles.filter(style => style !== name) : [...filters.styles, name]);
  }
  return <div className="network-filters" role="group" aria-label="玩家交集筛选">
    {!single && <StylePicker styles={styles} selected={filters.styles} onToggle={toggleStyle} />}
    <MetricFilter label={single ? "该流派三星率" : "三星率"} title={periodLabel + "，玩家的三星进攻占有星数记录的进攻比例"} value={filters.rate} options={rateOptions}
      onChange={value => onChange("rate", value)} />
    <MetricFilter label="日均净杯" title="仅计进攻和防守各有完整 8 场杯数的联赛日" value={filters.net} options={netOptions}
      onChange={value => onChange("net", value)} />
    <MetricFilter label="日均进攻杯" title="仅计有完整 8 场进攻杯数的联赛日" value={filters.attack || ""} options={attackOptions}
      onChange={value => onChange("attack", Number(value))} />
    <MetricFilter label={single ? "该流派有效进攻" : useStyleRates ? "每流派有效进攻" : "有效进攻"} title={periodLabel + "有星数记录的进攻场次"} value={filters.sample || ""} options={samples}
      onChange={value => onChange("sample", Number(value))} />
    {canUseStyleRates && <label className="network-rate-scope" title="每个所选流派的三星率和有效进攻场数均须达标">
      <input type="checkbox" checked={filters.perStyle} onChange={event => onChange("perStyle", event.target.checked)} />按各流派计算
    </label>}
    {count > 0 && <button className="network-reset" type="button" onClick={onReset}>清除筛选</button>}
  </div>;
}
