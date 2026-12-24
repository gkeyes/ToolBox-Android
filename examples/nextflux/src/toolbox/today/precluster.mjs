import { localHeadline } from "../backlog/protocol.mjs";

const TRACKING_PARAMS = new Set([
  "fbclid", "gclid", "dclid", "msclkid", "mc_cid", "mc_eid", "spm",
  "ref", "ref_src", "ref_url", "source", "from", "nsukey", "isappinstalled",
  "s", "share_id", "si", "yclid", "igshid",
]);

export function normalizeCanonicalUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return "";
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return "";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
  parsed.hash = "";
  const kept = [];
  for (const [key, value] of parsed.searchParams.entries()) {
    const lower = key.toLowerCase();
    if (lower.startsWith("utm_") || TRACKING_PARAMS.has(lower)) continue;
    kept.push([key, value]);
  }
  kept.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const path = parsed.pathname.replace(/\/+$/, "");
  if (!path && !kept.length) return "";
  const query = kept.length ? `?${new URLSearchParams(kept).toString()}` : "";
  return `${parsed.host.toLowerCase()}${path}${query}`;
}

export function normalizeCoreTitle(rawTitle) {
  if (typeof rawTitle !== "string") return "";
  let text = rawTitle.trim();
  // Strip common RSS syndication wrappers like "【来源】", "[来源]", "(转载)", " - 媒体名".
  text = text
    .replace(/^(?:【[^】]{1,24}】|\[[^\]]{1,24}\]|（[^）]{1,12}）|\([^)]{1,12}\)\s*)+/u, "")
    .replace(/(?:\s*(?:（转载）|\(转载\)|【转载】|\[转载\]|（转）|\(转\)))+$/iu, "")
    .replace(/\s+[\-|—–]\s+[^\s\-|—–]{1,24}$/u, "")
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]+/gu, "");
  // Guard against short generic titles ("早报", "简讯") colliding across unrelated posts.
  return Array.from(text).length >= 8 ? text : "";
}

function exactBodyKey(row) {
  if (typeof row?.bodyDigest !== "string" || !row.bodyDigest) return "";
  const preview = typeof row.previewText === "string" ? row.previewText.replace(/\s+/g, "") : "";
  return Array.from(preview).length >= 24 ? row.bodyDigest : "";
}

/**
 * Deterministically groups obvious exact duplicates (normalized canonical URL,
 * stripped core title, or identical non-trivial bodyDigest) before sending
 * representatives to the LLM, saving both tokens and wall time.
 */
export function preclusterRows(rows) {
  if (!Array.isArray(rows) || rows.length < 2) {
    return { representatives: Array.isArray(rows) ? [...rows] : [], exactClusters: [] };
  }
  const parent = rows.map((_, i) => i);
  const find = (i) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const unite = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (ra < rb) parent[rb] = ra;
    else parent[ra] = rb;
  };

  const urlSeen = new Map();
  const titleSeen = new Map();
  const digestSeen = new Map();
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const urlKey = normalizeCanonicalUrl(row?.url);
    if (urlKey) {
      if (urlSeen.has(urlKey)) unite(urlSeen.get(urlKey), i);
      else urlSeen.set(urlKey, i);
    }
    const titleKey = normalizeCoreTitle(localHeadline(row));
    if (titleKey) {
      if (titleSeen.has(titleKey)) unite(titleSeen.get(titleKey), i);
      else titleSeen.set(titleKey, i);
    }
    const digestKey = exactBodyKey(row);
    if (digestKey) {
      if (digestSeen.has(digestKey)) unite(digestSeen.get(digestKey), i);
      else digestSeen.set(digestKey, i);
    }
  }

  const buckets = new Map();
  for (let i = 0; i < rows.length; i += 1) {
    const root = find(i);
    if (!buckets.has(root)) buckets.set(root, []);
    buckets.get(root).push(rows[i]);
  }

  const representatives = [];
  const exactClusters = [];
  for (const members of buckets.values()) {
    const leadIndex = members.findIndex((row) => Boolean(localHeadline(row)));
    if (leadIndex > 0) {
      const [lead] = members.splice(leadIndex, 1);
      members.unshift(lead);
    }
    representatives.push(members[0]);
    if (members.length >= 2) {
      exactClusters.push(members.map((row) => row.id));
    }
  }
  return { representatives, exactClusters };
}

/**
 * Expands AI-merged representative groups by folding each representative's
 * exact pre-cluster members back in, and emits standalone exact clusters that
 * the AI did not merge with any other story.
 */
export function expandPreclusters(aiGroups, exactClusters, rowsById) {
  if (!exactClusters?.length) return aiGroups;
  const clusterByRep = new Map();
  for (const cluster of exactClusters) {
    if (Array.isArray(cluster) && cluster.length >= 2) {
      clusterByRep.set(cluster[0], cluster);
    }
  }
  const consumed = new Set();
  const expanded = [];
  for (const group of aiGroups) {
    const seen = new Set();
    const members = [];
    for (const id of group.members) {
      const cluster = clusterByRep.get(id);
      if (cluster) {
        consumed.add(id);
        for (const memberId of cluster) {
          if (!seen.has(memberId) && rowsById.has(memberId)) {
            seen.add(memberId);
            members.push(memberId);
          }
        }
      } else if (!seen.has(id) && rowsById.has(id)) {
        seen.add(id);
        members.push(id);
      }
    }
    if (members.length >= 2) {
      const lead = rowsById.get(members[0]);
      expanded.push({ title: group.title || localHeadline(lead), members });
    }
  }
  for (const cluster of exactClusters) {
    if (consumed.has(cluster[0])) continue;
    const members = cluster.filter((id) => rowsById.has(id));
    if (members.length < 2) continue;
    const leadIndex = members.findIndex((id) => Boolean(localHeadline(rowsById.get(id))));
    if (leadIndex < 0) continue;
    if (leadIndex > 0) [members[0], members[leadIndex]] = [members[leadIndex], members[0]];
    expanded.push({ title: localHeadline(rowsById.get(members[0])), members });
  }
  return expanded;
}
