import { checkedGroups, validId } from "../today/groups.mjs";
import { fingerprint } from "../today/projection.mjs";
import { localHeadline } from "./protocol.mjs";
import { planCandidates } from "./candidates.mjs";

const requireValid = ok => { if (!ok) throw new Error("Invalid unread merge record"); };
const distinct = (ids, allowed = () => true) => Array.isArray(ids) && new Set(ids).size === ids.length &&
  ids.every(id => validId(id) && allowed(id));

function stamps(value) {
  requireValid(value && typeof value === "object" && !Array.isArray(value));
  for (const [key, stamp] of Object.entries(value)) {
    requireValid(validId(Number(key)) && key === String(Number(key)) && typeof stamp === "string" && /^[0-9a-f]{16}$/.test(stamp));
  }
  return value;
}

export function checkedResult({ fingerprints, groups, detached }) {
  stamps(fingerprints);
  requireValid(distinct(detached));
  const excluded = new Set(detached);
  return { fingerprints, detached, groups: checkedGroups(groups, id => !excluded.has(id) && Object.hasOwn(fingerprints, id)) };
}

export function checkedPlan({ fingerprints, batches, full, changed }) {
  stamps(fingerprints);
  requireValid(typeof full === "boolean" && Number.isSafeInteger(changed) && changed >= 0 &&
    changed <= Object.keys(fingerprints).length && Array.isArray(batches));
  const visits = new Map();
  for (const batch of batches) {
    requireValid(distinct(batch, id => Object.hasOwn(fingerprints, id)) && batch.length >= 2);
    for (const id of batch) {
      const count = (visits.get(id) || 0) + 1;
      requireValid(count <= 3);
      visits.set(id, count);
    }
  }
  return { fingerprints, batches, full, changed };
}

// A checkpoint records only compared IDs and positive decisions, not article
// text, model output, URLs, credentials or prompts. First member = headline.
export function checkedDecision({ sent, matches }, batch) {
  const allowed = new Set(batch);
  requireValid(distinct(sent, id => allowed.has(id)) && Array.isArray(matches));
  const available = new Set(sent);
  for (const ids of matches) requireValid(distinct(ids, id => available.delete(id)) && ids.length > 1);
  return { sent, matches };
}

// A pending stage contains IDs only. Confirmed groups and unresolved sets
// must form disjoint subsets of the *same* original request.
export function checkedStage({ sent, matches, pending, width, sizes }, batch) {
  requireValid((width === 80 || width === 300) && Array.isArray(matches) && Array.isArray(pending) && pending.length);
  checkedDecision({ sent, matches: [...matches, ...pending] }, batch);
  requireValid(Array.isArray(sizes) && sizes.length > 0 && sizes.every(n => validId(n) && n <= sent.length) &&
    sizes.reduce((a, b) => a + b, 0) === sent.length);
  const page = new Map();
  let cursor = 0;
  sizes.forEach((length, index) => {
    for (let i = 0; i < length; i++) page.set(sent[cursor++], index);
  });
  for (const ids of [...matches, ...pending]) requireValid(ids.every(id => page.get(id) === page.get(ids[0])));
  return { sent, matches, pending, width, sizes };
}

export function withReview(plan, batches) {
  requireValid(plan && plan.reviewFrom == null && Array.isArray(batches) && batches.length);
  const allowed = new Set(plan.batches.flat());
  const review = checkedPlan({ ...plan, batches });
  requireValid(review.batches.every(batch => batch.every(id => allowed.has(id))));
  return { ...plan, reviewFrom: plan.batches.length, batches: [...plan.batches, ...batches] };
}

export function decision(rows, groups) {
  const byId = new Map(rows.map(row => [row.id, row]));
  const matches = groups.map(({ members, title }) => {
    const selected = members.find(id => localHeadline(byId.get(id)) === title);
    requireValid(selected);
    return [selected, ...members.filter(id => id !== selected)];
  });
  return { sent: [...byId.keys()], matches };
}

const unchanged = (base, fp, id) => fp[id] && base?.fingerprints[id] === fp[id];
function retained(base, fp) {
  return (base?.groups || []).map(g => g.members.filter(id => unchanged(base, fp, id))).filter(ids => ids.length > 1);
}

export async function makePlan(rows, base, full, options = {}) {
  const fingerprints = {}, changed = new Set(), skip = new Set(base?.detached);
  for (const row of rows) {
    requireValid(validId(row.id) && !fingerprints[row.id] && row.status === "unread");
    fingerprints[row.id] = fingerprint(row);
    if (!skip.has(row.id) && (full || !unchanged(base, fingerprints, row.id))) changed.add(row.id);
  }
  // Keep the chosen representative of every surviving folder in the index.
  // A changed member leaves the folder and competes as an independent story.
  if (!full) for (const members of retained(base, fingerprints)) for (const id of members.slice(1)) skip.add(id);
  const candidates = rows.filter(row => !skip.has(row.id)).sort((a, b) => a.id - b.id);
  const batches = await planCandidates(candidates, { ...options, changed });
  return checkedPlan({ full, fingerprints, changed: changed.size, batches });
}

// A run owns the unread membership at consent, not the reader's changing flags.
// Only the classifier sees this projection; never patch a cache or reader row.
export function frozenRows(rows, plan, scope) {
  const input = [];
  for (const row of rows) {
    if (!scope.has(row.id) || (row.status !== "read" && row.status !== "unread") ||
        plan.fingerprints[row.id] !== fingerprint(row)) continue;
    input.push(row.status === "read" ? { ...row, status: "unread" } : row);
  }
  return input;
}

export function eligible(rows, plan, base) {
  const detached = new Set(base?.detached);
  const input = rows.filter(row => row.status === "unread" && !detached.has(row.id) &&
    plan.fingerprints[row.id] === fingerprint(row));
  // A changed story may have disappeared while the task was paused. Don't
  // spend a request on the remaining old representatives alone.
  return plan.full || input.some(row => !unchanged(base, plan.fingerprints, row.id)) ? input : [];
}

// Re-index one title per confirmed story plus ungrouped candidates. Only
// schedule plausible links that did not have a chance to meet. This is also
// used after a provider forced a logical batch into several small requests.
export async function reviewBatches(plan, decisions, rows, base, { signal, limit, policy, language, local = false } = {}) {
  if (decisions.length < 2) return [];
  const result = assemble(plan, decisions, rows, base);
  const excluded = new Set(result.detached), owner = new Map(), seen = new Map();
  for (const group of result.groups) for (const id of group.members) owner.set(id, group.members[0]);
  const changed = new Set();
  decisions.forEach(({ sent }, index) => {
    for (const id of sent) {
      if (!result.fingerprints[id] || excluded.has(id)) continue;
      const lead = owner.get(id) ?? id;
      if (!seen.has(lead)) seen.set(lead, new Set());
      seen.get(lead).add(index);
      if (plan.full || !unchanged(base, plan.fingerprints, id)) changed.add(lead);
    }
  });
  const representatives = rows.filter(row => seen.has(row.id)).sort((a, b) => a.id - b.id);
  return planCandidates(local ? representatives : representatives.map(({ id, titleText, title }) => ({ id, titleText, title })), {
    changed, signal, limit, policy, language, review: true, allowPair(a, b) {
      let left = seen.get(a), right = seen.get(b);
      if (left.size > right.size) [left, right] = [right, left];
      for (const i of left) if (right.has(i)) return false;
      return true;
    },
  });
}

// Overlapping batches can bridge a large story, but A~B and B~C must not
// overrule a direct A != C decision. Each component carries the decision label
// for each batch where it occurred. Union by size keeps long chains bounded.
export function assemble(plan, decisions, rows, base) {
  requireValid(decisions.length === plan.batches.length);
  const byId = new Map(), fingerprints = {}, detached = new Set(base?.detached);
  for (const row of rows) {
    if (row.status !== "unread" || plan.fingerprints[row.id] !== fingerprint(row)) continue;
    fingerprints[row.id] = plan.fingerprints[row.id];
    if (!detached.has(row.id)) byId.set(row.id, row);
  }
  const owners = new Map();
  function unit(id) {
    if (!owners.has(id)) owners.set(id, { ids: [id], lead: id, labels: new Map(), old: false });
    return owners.get(id);
  }
  if (!plan.full) for (const ids of retained(base, fingerprints)) {
    const owner = { ids, lead: ids[0], labels: new Map(), old: true };
    for (const id of ids) owners.set(id, owner);
  }
  const proposals = [];
  decisions.forEach((raw, index) => {
    const { sent, matches } = checkedDecision(raw, plan.batches[index]);
    const labels = new Map();
    for (const ids of matches) {
      for (const id of ids) labels.set(id, ids[0]);
      const live = ids.filter(id => byId.has(id));
      if (live.length >= 2 && (plan.full || live.some(id => !unchanged(base, fingerprints, id)))) proposals.push(live);
    }
    for (const id of sent) if (byId.has(id)) unit(id).labels.set(index, labels.get(id) ?? id);
  });
  for (const proposal of proposals) {
    const parts = [...new Set(proposal.map(unit))].sort((a, b) => b.ids.length - a.ids.length);
    if (parts.length < 2 || parts.filter(p => p.old).length > 1) continue;
    const [first, ...rest] = parts;
    const extra = new Map();
    let conflict = false;
    for (const part of rest) for (const [batch, label] of part.labels) {
      const other = first.labels.get(batch) ?? extra.get(batch);
      if (other != null && other !== label) conflict = true;
      extra.set(batch, label);
    }
    if (conflict) continue;
    first.lead = parts.find(p => p.old)?.lead ?? proposal[0];
    for (const [batch, label] of extra) first.labels.set(batch, label);
    for (const part of rest) {
      first.old ||= part.old;
      for (const id of part.ids) { first.ids.push(id); owners.set(id, first); }
    }
  }
  const groups = [];
  for (const { ids, lead } of new Set(owners.values())) {
    if (ids.length < 2) continue;
    const representative = localHeadline(byId.get(lead)) ? lead : ids.find(id => localHeadline(byId.get(id)));
    if (representative) groups.push({ title: localHeadline(byId.get(representative)),
      members: [representative, ...ids.filter(id => id !== representative)] });
  }
  return checkedResult({ fingerprints, groups, detached: [...detached] });
}
