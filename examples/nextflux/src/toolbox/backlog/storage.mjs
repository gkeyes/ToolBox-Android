import { checkedResult, checkedPlan, checkedDecision, checkedStage, withReview } from "./engine.mjs";

const PART = 40 * 1024;
// Small ID-only entries can still be committed inline, and read 64 at a time.
// Larger ones use the same immutable, hashed chunks as the plan itself.
const INLINE = 4 * 1024;
const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");
const token = () => hex(crypto.getRandomValues(new Uint8Array(12)));
export async function digest(text) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}
const requireValid = ok => { if (!ok) throw new Error("Invalid unread merge journal"); };
let tail = Promise.resolve();
function serial(work) {
  const next = tail.then(work);
  tail = next.catch(() => {});
  return next;
}
export const flushBacklog = () => tail;
const prefixFor = async account => {
  requireValid(typeof account === "string" && account.length > 0);
  return `nextflux.backlog.v1.${await digest(account)}.`;
};

async function remove(storage, keys) {
  for (let offset = 0; offset < keys.length; offset += 128) {
    await storage.apply({ remove: keys.slice(offset, offset + 128) });
  }
}

export function forgetBacklog(storage, account) {
  if (!account) return Promise.resolve();
  return serial(async () => {
    const prefix = await prefixFor(account);
    const keys = (await storage.keys()).filter(key => key.startsWith(prefix));
    // Invalidate the pointer before disposing chunks, including orphaned writes.
    await remove(storage, keys.sort((a, b) => Number(b.endsWith(".root")) - Number(a.endsWith(".root"))));
  });
}

// The published snapshot remains addressable while a separate immutable plan
// is being executed. One small native transaction advances the cursor together
// with its decision. Never rewrite 20k fingerprints for each API response.
export function createBacklogJournal(storage, account) {
  let prefix, rootKey, root;
  const logParts = new Set();
  const docKeys = ref => ref ? Array.from({ length: ref.parts }, (_, i) => `${prefix}${ref.id}.${i}`) : [];
  const logKey = (ref, i) => `${prefix}${ref.id}.b${i}`;
  const logKeys = value => Array.from({ length: value.done }, (_, i) => logKey(value.plan, i));
  const empty = () => ({ key: rootKey, tx: "", plan: null, result: null, done: 0, enabled: false, auto: null });
  async function readMany(keys, step) {
    const output = [];
    for (let offset = 0; offset < keys.length; offset += step) {
      const page = keys.slice(offset, offset + step);
      const values = await storage.getMany(page);
      requireValid(Array.isArray(values) && values.length === page.length);
      output.push(...values);
    }
    return output;
  }
  async function read(ref) {
    if (ref === null) return null;
    requireValid(/^[a-f0-9]{24}$/.test(ref.id) && Number.isSafeInteger(ref.parts) && ref.parts > 0 && ref.parts <= 8192);
    const chunks = await readMany(docKeys(ref), 4);
    requireValid(chunks.every(s => typeof s === "string" && s.length <= PART + 1));
    const text = chunks.join("");
    requireValid(await digest(text) === ref.hash);
    return JSON.parse(text);
  }
  async function stage(value, text = JSON.stringify(value)) {
    const ref = { id: token(), hash: await digest(text), parts: 0 };
    let set = [];
    for (let offset = 0; offset < text.length;) {
      let end = Math.min(text.length, offset + PART);
      if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1])) end++;
      set.push({ key: `${prefix}${ref.id}.${ref.parts++}`, value: text.slice(offset, end) });
      offset = end;
      if (set.length >= 4 || offset === text.length) { await storage.apply({ set }); set = []; }
    }
    requireValid(ref.parts <= 8192);
    return ref;
  }
  async function compact(value) {
    const text = JSON.stringify(value);
    return text.length <= INLINE ? value : { ref: await stage(value, text) };
  }
  async function commit(patch, extra = [], signal) {
    if (signal?.aborted) throw signal.reason;
    const next = { ...root, ...patch, tx: token() };
    try { await storage.apply({ set: [...extra, { key: rootKey, value: next }] }); }
    catch (error) {
      // Lost acknowledgement is not grounds for replaying a paid batch.
      const actual = await storage.get(rootKey);
      if (actual?.tx !== next.tx) throw error;
    }
    const previous = root;
    root = next;
    let retired = [];
    if (previous.result !== next.result) retired.push(...docKeys(previous.result));
    if (previous.review !== next.review) retired.push(...docKeys(previous.review));
    if (previous.partial !== next.partial) retired.push(...docKeys(previous.partial?.ref));
    if (previous.plan !== next.plan) {
      retired = retired.concat(docKeys(previous.plan), logKeys(previous), [...logParts]);
      logParts.clear();
    }
    if (retired.length) await remove(storage, retired).catch(() => {});
  }
  return {
    load: () => serial(async () => {
      prefix = await prefixFor(account);
      rootKey = `${prefix}root`;
      const stored = await storage.get(rootKey);
      root = stored ?? empty();
      requireValid(root.key === rootKey && typeof root.enabled === "boolean" &&
        (root.auto === null || /^[a-f0-9]{64}$/.test(root.auto)) && Number.isSafeInteger(root.done) && root.done >= 0);
      const result = root.result === null ? null : checkedResult(await read(root.result));
      let plan = root.plan === null ? null : checkedPlan(await read(root.plan));
      if (root.review) plan = withReview(plan, await read(root.review));
      requireValid(root.done <= (plan?.batches.length ?? 0) && (!root.auto || result));
      requireValid(!root.review || root.done >= plan.reviewFrom);
      requireValid(!root.partial || root.done < plan.batches.length);
      const partial = root.partial ? checkedStage(root.partial.ref ? await read(root.partial.ref) : root.partial, plan.batches[root.done]) : null;
      const entries = await readMany(logKeys(root), 64);
      const decisions = [];
      logParts.clear();
      for (const [i, entry] of entries.entries()) {
        decisions.push(checkedDecision(entry?.ref ? await read(entry.ref) : entry, plan.batches[i]));
        for (const key of docKeys(entry.ref)) logParts.add(key);
      }
      if (stored) {
        const live = new Set([rootKey, ...docKeys(root.result), ...docKeys(root.plan), ...docKeys(root.review),
          ...docKeys(root.partial?.ref), ...logKeys(root), ...logParts]);
        const obsolete = (await storage.keys()).filter(key => key.startsWith(prefix) && !live.has(key));
        await remove(storage, obsolete).catch(() => {});
      }
      return { result, plan, decisions, partial, enabled: root.enabled, auto: root.auto };
    }),
    start: (plan, signal) => serial(async () => {
      requireValid(!root.plan);
      await commit({ plan: await stage(checkedPlan(plan)), done: 0, partial: null, review: null }, [], signal);
    }),
    checkpoint: (plan, index, value, signal) => serial(async () => {
      requireValid(root.plan && root.done === index);
      await commit({ partial: await compact(checkedStage(value, plan.batches[index])) }, [], signal);
    }),
    // Append a separate immutable title-review suffix. Keep the same plan ID
    // and cursor so no original decisions are copied, discarded or replayed.
    extend: (plan, batches, signal) => serial(async () => {
      requireValid(root.plan && !root.review && !root.partial && root.done === plan.batches.length);
      const extended = withReview(plan, batches);
      await commit({ review: await stage(batches) }, [], signal);
      return extended;
    }),
    append: (plan, index, value) => serial(async () => {
      requireValid(root.plan && root.done === index);
      const entry = { key: logKey(root.plan, index), value: await compact(checkedDecision(value, plan.batches[index])) };
      await commit({ done: index + 1, partial: null }, [entry]);
      for (const key of docKeys(entry.value.ref)) logParts.add(key);
    }),
    discard: () => serial(() => commit({ plan: null, done: 0, partial: null, review: null })),
    save: (result, enabled, finish, signal) => serial(async () => {
      const patch = { result: await stage(checkedResult(result)), enabled };
      if (finish) Object.assign(patch, { plan: null, done: 0, partial: null, review: null });
      await commit(patch, [], signal);
    }),
    settings: (enabled, auto) => serial(() => commit({ enabled, auto })),
  };
}
