import { createContext, useContext, useEffect, useState } from "react";
import "./player-clan.css";

export const ClanNavigation = createContext({});

export function usePlayerClans(playerTags) {
  const { tokenRevision } = useContext(ClanNavigation);
  const tagsKey = [...new Set(playerTags.filter(Boolean))].sort().join(",");
  const [clans, setClans] = useState({});
  useEffect(() => {
    if (!tagsKey || !window.cocApp?.getPlayerClans) return;
    let active = true;
    const timer = setTimeout(async () => {
      const tags = tagsKey.split(",");
      const found = {};
      for (let offset = 0; active && offset < tags.length; offset += 10) {
        try {
          const batch = await window.cocApp.getPlayerClans(tags.slice(offset, offset + 10));
          Object.assign(found, batch);
          if (active) setClans({ ...found });
        } catch { break; }
      }
    }, 180);
    return () => { active = false; clearTimeout(timer); };
  }, [tagsKey, tokenRevision]);
  return clans;
}

export function ClanLink({ clan, beforeOpen, showEmpty = false }) {
  const { openClan } = useContext(ClanNavigation);
  const tag = clan?.clanTag;
  const label = clan?.clanName || tag;
  if (!label) return showEmpty ? <span className="player-clan-empty">无部落</span> : null;
  const content = <><span className="player-clan-caption">部落</span> <span className="player-clan-name">{label}</span></>;
  if (!openClan || !tag) return <span className="player-clan" title={tag}>{content}</span>;
  return <button type="button" className="player-clan" title={tag} aria-label={`查看部落 ${label}`}
    onClick={() => { beforeOpen?.(); openClan(tag, label); }}>{content}</button>;
}

export function ReportClan({ playerTag, profile, groupSnapshot = false }) {
  const needsLookup = !profile || (profile.playerTag && profile.playerTag !== playerTag)
    || !Object.hasOwn(profile, "clanTag") || (groupSnapshot && !profile.clanTag && !profile.clanName);
  const clans = usePlayerClans(needsLookup ? [playerTag] : []);
  const fallback = profile?.playerTag && profile.playerTag !== playerTag ? null : profile;
  return <ClanLink clan={needsLookup ? clans[playerTag] ?? fallback : profile}/>;
}
