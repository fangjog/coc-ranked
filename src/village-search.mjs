export function searchText(value) {
  return (value ?? "").trim().normalize("NFKC").toUpperCase();
}

// A bare nickname can also look like a tag (e.g. LULU). Resolve known names first.
export function directPlayerTag(text) {
  const term = searchText(text).replace(/^#\s*/, "#");
  if (/^#[A-Z0-9]{2,20}$/.test(term)) return term;
  return /^[0289PYLQGRJCUV]{2,20}$/.test(term) ? "#" + term : null;
}

export function matchingVillages(term, accounts, history, board, archive) {
  const query = searchText(term);
  const tagOnly = query.startsWith("#");
  const fragment = tagOnly ? query.slice(1).trim() : query;
  if (!fragment) return [];
  const matches = new Map();
  const savedTags = new Set(accounts.map(account => account.tag));

  function add(playerTag, playerName, rank) {
    const name = tagOnly ? "" : searchText(playerName);
    const tag = searchText(playerTag);
    const tagText = tag.slice(1);
    if (!tag.startsWith("#") || (!name.includes(fragment) && !tagText.includes(fragment))) return;
    let order = 3;
    if (tagText === fragment) order = 0;
    else if (name === query) order = 1;
    else if (name.startsWith(query) || tagText.startsWith(fragment)) order = 2;
    if ((matches.get(tag)?.order ?? Infinity) > order) {
      matches.set(tag, { playerTag: tag, playerName: playerName || tag, saved: savedTags.has(tag), order, rank });
    }
  }
  for (const account of accounts) add(account.tag, account.name);
  for (const row of history) add(row.playerTag, row.playerName);
  for (const row of board) add(row.playerTag, row.playerName, row.rank);
  for (const row of archive) add(row.playerTag, row.playerName);
  return [...matches.values()].sort((a, b) => a.order - b.order);
}
