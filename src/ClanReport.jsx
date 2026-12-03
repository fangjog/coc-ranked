import { scoreText } from "./Standings.jsx";
import "./clan-report.css";

const roles = new Map([["leader", "首领"], ["coLeader", "副首领"], ["admin", "长老"], ["member", "成员"]]);

export default function ClanReport({ entry, onLookupPlayer, onRetry }) {
  const { result: clan, error, loading } = entry;
  const members = clan?.memberList ?? [];
  return <article className="clan-report" aria-label="部落资料">
    <header className="village-heading"><div>
      <h2>{clan?.name || entry.name || "部落资料"}</h2>
      <div className="village-meta">{clan?.tag || entry.tag}</div>
    </div></header>
    {loading && <p className="feedback" role="status">正在查询部落资料…</p>}
    {error && <div className="clan-error"><p className="feedback error" role="alert">{error}</p>
      {onRetry && <button type="button" onClick={onRetry}>重新查询</button>}
    </div>}
    {clan && <>
      <section className="clan-overview" aria-label="部落概况">
        {clan.description && <p>{clan.description}</p>}
        <dl>
          <div><dt>部落等级</dt><dd>{scoreText(clan.level)}</dd></div>
          <div><dt>部落奖杯</dt><dd>{scoreText(clan.points)}</dd></div>
          <div><dt>成员人数</dt><dd>{scoreText(clan.members)}</dd></div>
          {clan.location && <div><dt>地区</dt><dd>{clan.location}</dd></div>}
          {clan.warLeague && <div><dt>部落战联赛</dt><dd>{clan.warLeague}</dd></div>}
        </dl>
      </section>
      <h3>部落成员</h3>
      {members.length ? <div className="legend-table-card"><table className="legend-table clan-members" aria-label="部落成员">
        <colgroup><col className="clan-rank-col"/><col/><col className="clan-role-col"/><col className="clan-town-col"/><col className="clan-cups-col"/></colgroup>
        <thead><tr><th scope="col">排名</th><th scope="col">玩家</th><th scope="col" className="clan-role">职位</th>
          <th scope="col">大本营</th><th scope="col">奖杯</th></tr></thead>
        <tbody>{members.map(member => <tr key={member.tag}>
          <td>{scoreText(member.rank)}</td>
          <th scope="row">
            {onLookupPlayer ? <button type="button" className="legend-player-button" onClick={() => onLookupPlayer(member.tag)}>
              {member.name || member.tag}</button> : (member.name || member.tag)}
            <small>{member.tag}</small>
            <small className="clan-role-inline">{roles.get(member.role)}</small>
          </th>
          <td className="clan-role">{roles.get(member.role) ?? "—"}</td>
          <td>{scoreText(member.townHallLevel)}</td><td>{scoreText(member.trophies)}</td>
        </tr>)}</tbody>
      </table></div> : <div className="empty-card"><p>暂无成员资料</p></div>}
    </>}
  </article>;
}
