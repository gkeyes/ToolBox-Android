import { normalizeAiReasoningEffort } from "../ai-context.mjs";
import { checkedStage } from "../backlog/engine.mjs";
import { localHeadline } from "../backlog/protocol.mjs";
import { digest } from "../backlog/storage.mjs";
import { fingerprint } from "./projection.mjs";

// A checkpoint belongs to one comparison policy, not a view or route. Never
// include credentials (even hashed) in the local resume record.
export function scopeKey({ config, settings, visibility }, language) {
  const { aiBaseUrl, aiModel, aiApiProtocol, aiContextWindow, aiModelContext, aiModelOutput, aiOutputLimit, aiReasoningEffort } = config;
  return digest(JSON.stringify(["today-titles-80-300", aiBaseUrl, aiModel, aiApiProtocol, aiContextWindow,
    aiModelContext, aiModelOutput, aiOutputLimit, normalizeAiReasoningEffort(aiReasoningEffort), language, settings, visibility]));
}

// Only the running process holds these fields. Acknowledgements replace the
// reader's rows, never the title or evidence selected for this comparison.
export function freezeInput(rows) {
  return rows.map(({ id, feedId, status, titleText, title, bodyDigest, previewText, url, published_at }) =>
    ({ id, feedId, status, titleText, title, bodyDigest, previewText, url, published_at }));
}

// A new *explicit* consent is required after an interruption. Intersect with
// today's visible, unread, non-detached candidates; never restore old text or
// add arrivals to an already compared title page. Preserve its boundaries so
// cross-page review cannot override a negative decision within that page.
export function resumePlan(saved, candidates, scope) {
  if (!saved?.stage || saved.scope !== scope) return null;
  const { sent, matches, pending, sizes, width } = saved.stage;
  const current = new Map(candidates.filter(row => row.status === "unread" &&
    saved.fingerprints[row.id] === fingerprint(row)).map(row => [row.id, row]));
  const keep = id => current.has(id);
  const trim = groups => groups.flatMap(ids => {
    const members = ids.filter(keep);
    if (members.length < 2) return [];
    const lead = members.findIndex(id => localHeadline(current.get(id)));
    if (lead < 0) return [];
    if (lead) [members[0], members[lead]] = [members[lead], members[0]];
    return [members];
  });
  const unresolved = trim(pending);
  if (!unresolved.length) return null;
  let offset = 0;
  const pages = sizes.map(size => {
    const page = sent.slice(offset, offset + size);
    offset += size;
    return page.filter(keep).length;
  }).filter(Boolean);
  const ids = sent.filter(keep);
  const stage = checkedStage({ sent: ids, matches: trim(matches), pending: unresolved, sizes: pages, width }, ids);
  return { rows: ids.map(id => current.get(id)), stage };
}
