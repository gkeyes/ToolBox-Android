import { groupKey, validMerge } from "../today/projection.mjs";

// The cache may cover thousands of groups. Only look up siblings of a group
// whose first card has actually reached the ordinary query's loaded prefix.
export function indexBacklog(saved) {
  const detached = new Set(saved.detached);
  const index = new Map();
  for (const group of saved.groups) {
    for (const id of group.members) {
      if (detached.has(id)) continue;
      // Ambiguous ownership is never a reason to hide or bulk-mark a card.
      index.set(id, index.has(id) ? null : group);
    }
  }
  return index;
}

export function planBacklog(rows, index, checked) {
  const groups = new Set();
  for (const row of rows) {
    const group = index.get(row.id);
    if (group) groups.add(group);
  }
  const ids = [];
  for (const group of groups) {
    for (const id of group.members) {
      if (index.get(id) === group && !checked.has(id)) ids.push(id);
    }
  }
  return { groups: [...groups], ids };
}

// Use the same catalogue, global duplicate suppression and order as openQuery.
// selectMetadata(ids) alone would also return a suppressed copy. Keep worker
// replies bounded and never move the original query's pagination cursor.
export async function loadBacklogMembers(ids, settings, current, { open, read, close }) {
  if (!ids.length || !current()) return null;
  const { queryId } = await open({ type: "all", ids, filter: "all", pageSize: 128,
    field: settings.sortField, direction: settings.sortDirection,
    catalogScope: settings.showHiddenFeeds ? "all" : "visible",
    hideDuplicates: settings.hideDuplicateArticles !== false, duplicateMatch: settings.duplicateMatch });
  const members = new Map(ids.map(id => [id, null]));
  try {
    for (let page = 1; current(); page++) {
      const { items, revision, hasMore } = await read(queryId, page);
      for (const row of items) if (members.has(row.id)) members.set(row.id, { row, revision });
      if (!hasMore) return current() ? members : null;
    }
    return null;
  } finally {
    await close(queryId);
  }
}

// Freeze unread membership, not read/star flags. A sibling that later reaches
// the main query replaces its temporary metadata in place, never a second row.
export function projectBacklog({ rows, saved, groups, index, checked, session, acknowledged,
  expanded, original, settings, visibleFeeds }) {
  const prefix = new Map(rows.filter(row => visibleFeeds.has(row.feedId)).map(row => [row.id, row]));
  const eligible = new Map(), pending = new Set();
  const ready = [];
  for (const group of groups) {
    if (group.members.some(id => index.get(id) === group && !checked.has(id))) {
      for (const id of group.members) if (prefix.has(id)) pending.add(id);
      continue;
    }
    ready.push(group);
    for (const id of group.members) {
      const entry = checked.get(id);
      if (!entry || index.get(id) !== group) continue;
      let row = prefix.get(id) ?? entry.row;
      if (!visibleFeeds.has(row.feedId)) continue;
      const state = acknowledged(id);
      if (state && state.revision > entry.revision && !prefix.has(id)) {
        row = { ...row, status: state.status, starred: state.starred };
      }
      if (row.status === "unread" || (row.status === "read" && session.has(id))) eligible.set(id, row);
    }
  }
  const valid = validMerge({ ...saved, groups: ready }, eligible.values());
  const byId = new Map();
  const { sortField: field = "published_at", sortDirection = "desc" } = settings;
  const sign = sortDirection === "desc" ? -1 : 1;
  for (const group of valid.groups) {
    if (!group.members.some(id => prefix.has(id))) continue;
    const key = groupKey(group);
    const members = group.members.map(id => eligible.get(id)).sort((a, b) => {
      const left = a[field] ?? "", right = b[field] ?? "";
      return sign * (left < right ? -1 : left > right ? 1 : a.id - b.id);
    });
    // The saved label may quote a removed, hidden, edited or already-read
    // representative. A reduced group may only quote its own surviving rows.
    const intact = index.get(group.members[0]).members.length === members.length;
    const title = intact ? group.title : members[0].titleText || members[0].title;
    const folder = { key, title, members, expanded: expanded.has(key) };
    for (const id of group.members) byId.set(id, folder);
  }
  const items = [], reading = [], children = new Set(), emitted = new Set();
  let represented = byId.size;
  for (const row of prefix.values()) {
    const folder = byId.get(row.id);
    if (!folder || original) {
      items.push(row);
      // During verification, allow explicit card taps, but don't let a
      // hotkey, range action or scroll race the folder appearing.
      if (original || !pending.has(row.id)) reading.push(row);
      if (!folder) represented++;
      if (folder) emitted.add(folder);
    } else if (!emitted.has(folder)) {
      emitted.add(folder);
      items.push(folder);
      if (!folder.expanded) continue;
      for (const member of folder.members) {
        items.push(member);
        reading.push(member);
        children.add(member.id);
      }
    }
  }
  return { items, reading, children, grouped: byId, count: emitted.size, represented, pending };
}
