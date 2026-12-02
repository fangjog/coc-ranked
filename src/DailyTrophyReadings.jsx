const signed = new Intl.NumberFormat("zh-CN", { signDisplay: "exceptZero", maximumFractionDigits: 1 });
const count = new Intl.NumberFormat("zh-CN");

function DailyTrophyReading({ side, average, days }) {
  const change = side === "进攻" ? "得杯" : "扣杯";
  return <dl className="daily-trophy-reading" title={`每位玩家在一个联赛日的 8 场${side}都有杯数记录，计为 1 人日。按这些人日的${change}总数取平均。`}>
    <dt>平均{side}杯</dt>
    <dd><strong>{Number.isFinite(average) ? signed.format(average) : "—"}</strong>
      <small>杯/日 · {count.format(days ?? 0)} 人日</small></dd>
  </dl>;
}

export default function DailyTrophyReadings({ stats }) {
  return <>
    <DailyTrophyReading side="进攻" average={stats.averageDailyAttack} days={stats.attackDays}/>
    <DailyTrophyReading side="防守" average={stats.averageDailyDefense} days={stats.defenseDays}/>
  </>;
}
