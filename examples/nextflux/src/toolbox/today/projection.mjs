import { localHeadline } from "../backlog/protocol.mjs";

// Only local change detection, not an identity or authentication token. Read
// and star flags deliberately do not invalidate a folder after opening a story.
export function fingerprint(row) {
  const text = JSON.stringify([row.feedId, row.titleText || row.title, row.bodyDigest || row.previewText]);
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193);
    b = Math.imul(b ^ text.charCodeAt(i), 0x5bd1e995);
  }
  return [a, b].map(n => (n >>> 0).toString(16).padStart(8, "0")).join("");
}

export const emptyMerge = () => ({ groups: [], detached: [], fingerprints: {} });
export const groupKey = group => `folder:${group.members.join(":")}`;

// A sync can remove an article, edit it in place, or change visibility. Never
// project the old title over a different story which happens to share its ID.
export function validMerge(saved, rows) {
  if (!saved) return emptyMerge();
  const fingerprints = {}, byId = new Map();
  for (const row of rows) {
    const previous = saved.fingerprints[row.id];
    if (previous && previous === fingerprint(row)) {
      fingerprints[row.id] = previous;
      byId.set(row.id, row);
    }
  }
  const groups = [];
  for (const group of saved.groups) {
    const members = group.members.filter(id => fingerprints[id]);
    if (members.length < 2) continue;
    let title = group.title;
    // Don't label the surviving originals with a deleted or edited headline.
    if (members[0] !== group.members[0]) {
      const lead = members.findIndex(id => localHeadline(byId.get(id)));
      if (lead < 0) continue;
      if (lead) [members[0], members[lead]] = [members[lead], members[0]];
      title = localHeadline(byId.get(members[0]));
    }
    groups.push({ title, members });
  }
  return { groups, fingerprints, detached: saved.detached };
}

export function mergeCandidates(rows, saved) {
  const detached = new Set(saved.detached);
  return rows.filter(row => row.status === "unread" && !detached.has(row.id));
}

// Refreshes never send previously read members. Preserve a mixed folder as a
// unit; add new stories only if the model agrees on *all* its unread members.
// Joining two partly read folders based on one representative is ambiguous.
export function refreshMerge(saved, inputs, results) {
  const fingerprints = { ...saved.fingerprints };
  const sent = new Set(inputs.map(row => row.id));
  for (const row of inputs) fingerprints[row.id] = fingerprint(row);
  const groups = saved.groups.filter(group => group.members.some(id => !sent.has(id)))
    .map(group => ({ ...group, members: [...group.members] }));
  const locked = new Map(groups.flatMap(group => group.members.map(id => [id, group])));
  for (const result of results) {
    const owners = new Set(result.members.map(id => locked.get(id)).filter(Boolean));
    if (!owners.size) { groups.push(result); continue; }
    const [owner] = owners;
    if (owners.size !== 1 || owner.members.some(id => sent.has(id) && !result.members.includes(id))) continue;
    owner.members.push(...result.members.filter(id => !locked.has(id)));
    // Track the source of a newly selected label even in a mixed folder.
    // validMerge must be able to remove it if that story changes in sync.
    if (owner.title !== result.title) {
      const lead = owner.members.indexOf(result.members[0]);
      if (lead > 0) owner.members.unshift(...owner.members.splice(lead, 1));
    }
    owner.title = result.title;
  }
  return { groups, fingerprints, detached: saved.detached };
}

export function detachGroup(saved, key) {
  const match = saved.groups.find(group => groupKey(group) === key);
  if (!match) return saved;
  return { ...saved, groups: saved.groups.filter(group => group !== match),
    detached: [...new Set([...saved.detached, ...match.members])] };
}

// The virtual list can contain a header. The reader and bulk actions must
// never receive that header as an article (or a hidden sibling as a range).
export function projectToday(rows, groups, expanded, filter, activeId, sessionIds) {
  const eligible = rows.filter(row => filter === "starred" ? row.starred === 1 :
    filter !== "unread" || row.status === "unread" || row.id === activeId || sessionIds?.has(row.id));
  const byId = new Map();
  for (const group of groups) {
    const key = groupKey(group);
    const folder = { key, title: group.title, members: [], expanded: expanded.has(key) };
    for (const id of group.members) byId.set(id, folder);
  }
  for (const row of eligible) byId.get(row.id)?.members.push(row);
  const items = [], reading = [], children = new Set();
  for (const row of eligible) {
    const folder = byId.get(row.id);
    if (!folder || folder.members.length < 2) {
      items.push(row);
      reading.push(row);
    } else if (row === folder.members[0]) {
      items.push(folder);
      if (folder.expanded) {
        items.push(...folder.members);
        reading.push(...folder.members);
        for (const member of folder.members) children.add(member.id);
      } else {
        // Pin the current representative until the reader changes pages. An
        // acknowledgement must not make Next skip backwards to a sibling.
        reading.push(folder.members.find(item => item.id === activeId) ??
          folder.members.find(item => item.status === "unread") ?? row);
      }
    }
  }
  return { items, reading, children };
}
