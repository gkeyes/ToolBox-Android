import { atom, computed } from "nanostores";
import { openArticleQuery, readArticleQueryPage, closeArticleQuery } from "../db/storage.js";
import { selectSettings } from "../lib/selectSettings.mjs";
import i18n from "../i18n/index.js";
import { streamChat } from "../api/openai.js";
import { boardInputPolicy } from "../toolbox/ai-context.mjs";
import { mergeMeter } from "../toolbox/ai-usage.mjs";
import { AiServiceError, assertAiUrl } from "../toolbox/ai-network.js";
import { createAiSessionContext } from "../toolbox/ai-session.js";
import { beginAiJob } from "../toolbox/ai-jobs.js";
import { runtimeClosing } from "../toolbox/foreground.js";
import { MergeError } from "../toolbox/today/groups.mjs";
import { backlogLimits, Truncated } from "../toolbox/backlog/protocol.mjs";
import { progressiveMerge } from "../toolbox/backlog/progressive.mjs";
import { detachGroup, groupKey } from "../toolbox/today/projection.mjs";
import { assemble, decision, eligible, frozenRows, makePlan, reviewBatches } from "../toolbox/backlog/engine.mjs";
import { createBacklogJournal, digest, forgetBacklog } from "../toolbox/backlog/storage.mjs";
import { backlogProgress, backlogPublished } from "../toolbox/backlog/view.js";
import { authState } from "./authStore.js";
import { settingsState } from "./settingsStore.js";
import { isOnline, syncCommitted, lastSync } from "./syncStore.js";
import { getAcknowledgedArticleState } from "./articlesStore.js";
import { todayAccount, todaySettings, todayVisibility } from "./todayStore.js";

export { backlogPublished };
const provider = selectSettings(settingsState, ["aiApiKey", "aiBaseUrl", "aiModel", "aiContextWindow", "aiApiProtocol", "aiProfileUnavailable",
  "aiModelContext", "aiModelOutput", "aiOutputLimit", "aiReasoningEffort"]);
const state = atom({ phase: "loading" });
export const backlogState = computed([state, provider, isOnline], (status, config, online) => {
  let origin = "";
  try { origin = new URL(assertAiUrl(config.aiBaseUrl)).origin; } catch { /* configuration unavailable */ }
  const configured = !!origin && !config.aiProfileUnavailable && [config.aiApiKey, config.aiModel].every(s => typeof s === "string" && s.trim());
  return { ...status, online, configured, origin, provider: config.aiModel };
});
const approval = () => {
  const { aiBaseUrl, aiModel, aiContextWindow, aiApiProtocol, aiModelContext, aiModelOutput, aiOutputLimit, aiReasoningEffort } = provider.get();
  // Adaptive requests can cover more titles than a previously approved run.
  return digest(JSON.stringify([aiBaseUrl, aiModel, aiContextWindow, aiApiProtocol, aiModelContext, aiModelOutput, aiOutputLimit,
    aiReasoningEffort || "auto", !!todaySettings.get().showHiddenFeeds, "adaptive-titles-80-300"]));
};
const empty = () => ({ result: null, plan: null, decisions: [], enabled: false, auto: null });
function inputPolicy(config) {
  try { return boardInputPolicy(config); }
  catch (error) {
    if (error instanceof RangeError) throw new MergeError(error.message);
    throw error;
  }
}
const isCurrent = s => s === session && s.account === todayAccount();
const update = patch => state.set({ ...state.get(), ...patch });
let session, scheduled;

function show(s, phase, error) {
  if (!isCurrent(s)) return;
  const { result, plan, decisions, enabled, auto } = s;
  const groups = result?.groups ?? [];
  state.set({ phase: phase ?? (plan ? "paused" : result ? "done" : "idle"), error, enabled, auto: !!auto,
    lastMatches: decisions.at(-1)?.matches.length, lastOutput: s.lastOutput, pendingWidth: s.partial?.width,
    reviewFrom: plan?.reviewFrom, runStats: s.runStats ?? null,
    hasPlan: !!plan, hasResult: !!result, groups: groups.length,
    collapsed: groups.reduce((n, group) => n + group.members.length - 1, 0),
    total: Object.keys((plan ?? result)?.fingerprints ?? {}).length, changed: plan?.changed ?? 0,
    candidates: plan ? new Set(plan.batches.flat()).size : 0, completed: decisions.length, batches: plan?.batches.length ?? 0 });
  const published = backlogPublished.get();
  if (!enabled || !groups.length) backlogPublished.set(null);
  else if (published?.groups !== groups || published.account !== s.account) backlogPublished.set({ ...result, account: s.account });
}

function retire() {
  clearTimeout(scheduled);
  session?.owner?.abort();
  session = null;
  backlogProgress.set(null);
  backlogPublished.set(null);
  state.set({ phase: "loading" });
}

async function restore() {
  retire();
  const account = todayAccount();
  if (!account || runtimeClosing.get()) return;
  const s = session = { ...empty(), account, consentRevision: 0, journal: createBacklogJournal(window.ToolBox.storage, account) };
  try {
    const saved = await s.journal.load();
    if (saved.auto && (saved.auto !== await approval() || s.consentRevision)) saved.auto = null;
    if (!isCurrent(s)) return;
    Object.assign(s, saved);
    show(s);
    if (s.pendingSync) schedule();
  } catch {
    s.invalid = true;
    show(s, "failed", i18n.t("backlog.invalid"));
    if (isCurrent(s)) update({ invalid: true });
  }
}

function check(s) {
  if (!isCurrent(s) || !s.owner || s.owner.signal.aborted || runtimeClosing.get()) throw new DOMException("Paused", "AbortError");
}

// One operation owns a session until its writes settle. Pausing stops the
// network immediately but the cursor still follows any already committed log.
async function perform(work, { clearing = false, propagate = false } = {}) {
  const s = session;
  if (!s || !isCurrent(s) || s.owner || runtimeClosing.get() || state.get().phase === "loading" || (s.invalid && !clearing)) {
    if (propagate) throw new Error("Backlog busy");
    return;
  }
  const owner = s.owner = new AbortController();
  s.stale = false;
  update({ busy: true, error: null });
  let phase, error;
  try {
    phase = await work(s, owner.signal);
  } catch (failure) {
    if (owner.signal.aborted) {
      phase = "paused";
      if (s.stale) error = i18n.t("backlog.stale");
    } else {
      phase = "failed";
      error = failure instanceof Truncated ? i18n.t("backlog.truncated", { count: s.decisions.length + 1 }) :
        failure instanceof AiServiceError || failure instanceof MergeError ? failure.message : i18n.t("backlog.failed");
    }
    if (propagate) throw failure;
  } finally {
    if (s.meter) {
      s.runStats = s.meter.snapshot();
      s.meter = null;
    }
    if (s.finish) {
      let outcome = "cancelled";
      if (!owner.signal.aborted && isCurrent(s)) {
        if (phase === "failed") outcome = "error";
        else if (!s.plan && s.runStats) outcome = "done";
      }
      s.finish(outcome);
      s.finish = null;
    }
    s.owner = null;
    if (isCurrent(s)) {
      backlogProgress.set(null);
      show(s, phase, error);
      if (!phase && s.pendingSync) schedule();
    }
  }
}

export function pauseBacklog() {
  if (["indexing", "running"].includes(state.get().phase)) session?.owner?.abort();
}

// The initial scan, consent scope and final projection use All → Unread.
// Only an explicit subset of the consent scope can request read rows too.
async function snapshot(s, mode, ids, progress) {
  check(s);
  const prefs = todaySettings.get();
  const query = await openArticleQuery({ type: "all", filter: mode === "work" ? "all" : "unread", ids,
    pageSize: mode === "stamps" || mode === "scope" ? 1024 : 256,
    catalogScope: prefs.showHiddenFeeds ? "all" : "visible", field: prefs.sortField, direction: prefs.sortDirection,
    // A newly synced duplicate may displace a visible copy in the list, but
    // cannot replace it or invalidate its pending comparison in this run.
    hideDuplicates: mode !== "work" && prefs.hideDuplicateArticles !== false, duplicateMatch: prefs.duplicateMatch, backlog: mode });
  const rows = [];
  try {
    for (let page = 1; ; page++) {
      check(s);
      const { items, hasMore } = await readArticleQueryPage(query.queryId, page);
      check(s);
      rows.push(...items);
      progress?.(rows.length, query.total);
      if (!hasMore) break;
    }
  } finally { await closeArticleQuery(query.queryId); }
  check(s);
  if (mode === "articles" && ids) return rows.filter(row => {
    const ack = getAcknowledgedArticleState(row.id);
    return !ack || ack.revision <= query.revision || ack.status !== "read";
  });
  return rows;
}

// If a commit landed between pages, re-read the same IDs locally. Never
// restart the paid operation or expand its membership to include new arrivals.
async function currentRows(s, mode, ids) {
  let rows, revision;
  do {
    revision = lastSync.get();
    rows = await snapshot(s, mode, ids);
  } while (revision !== lastSync.get());
  return rows;
}

async function scan(s, signal, full, automatic) {
  s.lastOutput = null;
  s.runStats = null;
  update({ phase: "indexing", total: 0, indexed: 0, lastOutput: null, runStats: null });
  if (automatic && !full && s.result) {
    const stamps = await snapshot(s, "stamps");
    const known = s.result.fingerprints;
    if (stamps.length === Object.keys(known).length && stamps.every(({ id, stamp }) => known[id] === stamp)) return;
  }
  const rows = await snapshot(s, "articles", undefined, (n, total) => update({ total, indexed: Math.floor(n / 2) }));
  const plan = await makePlan(rows, s.result, full, { signal, policy: inputPolicy(provider.get()), language: i18n.language,
    onProgress: (n, count) => { check(s); update({ total: rows.length, indexed: Math.floor(rows.length * (1 + n / (count || 1)) / 2) }); } });
  check(s);
  await s.journal.start(plan, signal);
  s.plan = plan;
  s.partial = null;
  s.decisions = [];
  check(s);
  if (!automatic || plan.batches.length > 8 || !s.auto) return "ready";
  show(s, "running");
  return execute(s, signal, true);
}

export const prepareBacklog = (full = false) => perform((s, signal) => {
  if (!s.plan) return scan(s, signal, full || !s.result, false);
});

async function classify(s, signal, config, input, budget, limits, loadWork) {
  const context = createAiSessionContext(config.aiBaseUrl);
  let request = 0;
  const review = s.plan.reviewFrom != null && s.decisions.length >= s.plan.reviewFrom;
  const concurrency = budget.remaining === Infinity ? 3 : 1;
  return progressiveMerge(input, { language: i18n.language, policy: budget.policy, signal, limits,
    review, resume: s.partial, concurrency,
    async saveStage(value) {
      check(s);
      await s.journal.checkpoint(s.plan, s.decisions.length, value, signal);
      s.partial = value;
      check(s);
      update({ pendingWidth: value.width });
    },
    beforeSend() {
      check(s);
    },
    stream: async (messages, { onChunk, previewTitle, previewOutput, size, review, retry, phase, ids }) => {
      const requestNumber = ++request;
      // A split or excerpt can follow a long stream. The first request uses
      // the just-loaded batch; revalidate subsequent subsets before disclosure.
      if (requestNumber > 1 && Array.isArray(ids) && (await loadWork(ids)).length !== ids.length) {
        s.stale = true;
        s.owner.abort();
      }
      check(s);
      if (provider.get() !== config) throw new MergeError(i18n.t("backlog.stale"));
      // A provider can force the compact merge parser to split a candidate
      // batch. Count actual requests, including reductions and review passes.
      if (budget.remaining-- <= 0) { s.owner.abort(); check(s); }
      const controller = new AbortController();
      const stop = () => controller.abort();
      signal.addEventListener("abort", stop, { once: true });
      const progress = { batch: s.decisions.length + 1, total: s.plan.batches.length, request: requestNumber,
        size, review, retry, phase, started: performance.now(), thought: 0, output: 0 };
      backlogProgress.set({ ...progress });
      let tick, idle;
      const resetIdle = () => { clearTimeout(idle); idle = setTimeout(stop, 90000); };
      const publish = () => {
        if (tick) return;
        resetIdle();
        tick = setTimeout(() => {
          tick = null;
          if (!isCurrent(s) || controller.signal.aborted || signal.aborted) return;
          const sample = previewOutput();
          backlogProgress.set({ ...progress, sample, title: sample ? previewTitle() : "" });
        }, 90);
      };
      // A slow but active reasoning stream can exceed the old 90s wall clock.
      resetIdle();
      try {
        budget.meter.start();
        const reply = await streamChat(messages, { signal: controller.signal, configuration: config,
          sessionContext: context,
          onThink(text) { progress.thought += text.length; publish(); },
          onChunk(text) { onChunk(text); progress.output += text.length; publish(); },
        });
        budget.meter.record(reply);
        if (controller.signal.aborted) throw new Error("Timeout");
        if (isCurrent(s) && !signal.aborted && (!reply.finishReason || reply.finishReason === "stop")) {
          // A gateway may deliver the whole answer before the first paint.
          const sample = previewOutput();
          backlogProgress.set({ ...progress, sample, title: sample ? previewTitle() : "", checking: true });
        }
        return reply;
      } catch (failure) {
        if (!signal.aborted && controller.signal.aborted) throw new MergeError(i18n.t("backlog.timedOut"));
        throw failure;
      } finally { clearTimeout(idle); clearTimeout(tick); signal.removeEventListener("abort", stop); }
    },
  });
}

async function execute(s, signal, automatic = false, smaller = false) {
  if (!s.plan) return;
  const { decisions } = s;
  let plan = s.plan;
  const config = provider.get();
  s.runStats = null;
  s.meter = mergeMeter();
  update({ phase: "running", busy: true, runStats: null });
  if (plan.batches.length) s.finish = beginAiJob("bulk", () => {
    if (s.owner?.signal === signal && isCurrent(s)) pauseBacklog();
  });
  const policy = inputPolicy(config);
  const budget = { remaining: automatic ? 8 : Infinity, policy, meter: s.meter };
  const limits = backlogLimits();
  const start = decisions.length;
  // Re-establish consent on every explicit resume, including older journals.
  // Keep just IDs across batches; titles and excerpts are fetched on demand.
  const scope = new Set(await snapshot(s, "scope", Object.keys(plan.fingerprints).map(Number)));
  const loadWork = async ids => {
    const selected = ids ? ids.filter(id => scope.has(id)) : [...scope];
    if (!selected.length) return [];
    return frozenRows(await currentRows(s, "work", selected), plan, scope);
  };
  while (true) {
    check(s);
    if (decisions.length === plan.batches.length) {
      if (plan.reviewFrom != null || decisions.length < 2) break;
      const snapshotRows = await loadWork();
      const extra = await reviewBatches(plan, decisions, snapshotRows, s.result, { signal, policy, language: i18n.language, limit: limits.items });
      check(s);
      if (!extra.length) break;
      plan = s.plan = await s.journal.extend(plan, extra, signal);
      check(s);
      update({ batches: plan.batches.length, reviewFrom: plan.reviewFrom });
    }
    const batch = plan.batches[decisions.length];
    const rows = new Map((await loadWork(batch)).map(row => [row.id, row]));
    check(s);
    // Keep candidate pairs adjacent even when the visible list sorts by date.
    const ordered = batch.map(id => rows.get(id)).filter(Boolean);
    const input = eligible(ordered, plan, s.result);
    if (input.length > 1 && (!backlogState.get().configured || !isOnline.get())) {
      throw new MergeError(i18n.t(isOnline.get() ? "backlog.setup" : "backlog.offline"));
    }
    // No shared conversation between different batches.
    // Manual rescue is scoped to the failed batch only. It must not multiply
    // the cost of every remaining batch of a large saved plan.
    const currentLimits = smaller && decisions.length === start ? { items: 32 } : limits;
    const matches = input.length > 1 ? await classify(s, signal, config, input, budget, currentLimits, loadWork) : [];
    check(s);
    const entry = decision(input, matches);
    await s.journal.append(plan, decisions.length, entry);
    decisions.push(entry);
    s.partial = null;
    check(s);
    // Keep a single validated preview in memory for non-streaming gateways.
    // Never write the provider response into the account journal.
    const latest = backlogProgress.get();
    s.lastOutput = latest?.checking && latest.batch === decisions.length && latest.sample
      ? { batch: decisions.length, sample: latest.sample } : null;
    update({ completed: decisions.length, lastMatches: entry.matches.length, lastOutput: s.lastOutput, pendingWidth: null });
  }
  if (backlogProgress.get()) backlogProgress.set({ saving: true, batch: decisions.length, total: plan.batches.length });
  const current = await currentRows(s, "articles", [...scope]);
  const next = assemble(plan, decisions, current, s.result);
  check(s);
  const enabled = !s.result || s.enabled;
  await s.journal.save(next, enabled, true, signal);
  Object.assign(s, { result: next, enabled, plan: null, decisions: [] });
}

export const runBacklog = () => perform(execute);
export const retrySmaller = () => perform((s, signal) => execute(s, signal, false, true));
export const discardBacklog = () => perform(async s => {
  await s.journal.discard();
  Object.assign(s, { plan: null, decisions: [], partial: null, pendingSync: false, lastOutput: null, runStats: null });
});
export const clearBacklog = () => perform(async s => {
  await forgetBacklog(window.ToolBox.storage, s.account);
  if (isCurrent(s)) await restore();
}, { clearing: true });

async function saveOptions(s, enabled, auto) {
  if (!s.result) return;
  check(s);
  const revision = s.consentRevision;
  await s.journal.settings(enabled, auto);
  if (revision !== s.consentRevision) {
    auto = null;
    if (isCurrent(s)) await s.journal.settings(enabled, null);
  }
  Object.assign(s, { enabled, auto });
}
export const setBacklogEnabled = value => perform(s => saveOptions(s, value === true, s.auto));
export const setBacklogAuto = value => perform(async s => {
  const revision = s.consentRevision;
  const key = value && backlogState.get().configured ? await approval() : null;
  if (revision === s.consentRevision) await saveOptions(s, s.enabled, key);
});

export const detachBacklog = key => perform(async (s, signal) => {
  if (!s.result) throw new Error("No published result");
  const ids = /^folder:\d+(?::\d+)+$/.test(key) ? key.slice(7).split(":").map(Number) : [];
  const match = s.result.groups.find(group => group.members.includes(ids[0]));
  const members = new Set(match?.members);
  if (!match || !ids.every(id => members.has(id))) throw new Error("Stale group");
  const next = detachGroup(s.result, groupKey(match));
  await s.journal.save(next, s.enabled, false, signal);
  s.result = next;
}, { propagate: true });

function schedule() {
  const s = session;
  if (!s || runtimeClosing.get()) return;
  if (s.owner || state.get().phase === "loading") { s.pendingSync = true; return; }
  s.pendingSync = false;
  if (!s.auto || !s.result || s.plan || state.get().phase !== "done") return;
  clearTimeout(scheduled);
  scheduled = setTimeout(async () => {
    if (!isCurrent(s) || s.owner || s.plan || !s.auto || !backlogState.get().configured || !isOnline.get()) return;
    const key = await approval().catch(() => null);
    if (!key || !isCurrent(s) || s.auto !== key || s.plan || s.owner || state.get().phase !== "done") return;
    void perform((current, signal) => scan(current, signal, false, true));
  }, 500);
}

export function watchBacklog() {
  const stale = () => {
    if (session?.owner) { session.stale = true; pauseBacklog(); }
  };
  const revoke = () => {
    stale();
    clearTimeout(scheduled);
    const s = session;
    if (s) s.consentRevision++;
    if (!s?.auto) return;
    s.auto = null;
    update({ auto: false });
    void s.journal.settings(s.enabled, null).catch(() => { if (isCurrent(s)) update({ error: i18n.t("backlog.failed") }); });
  };
  const stops = [authState.listen((next, previous) => {
    if (todayAccount(next) !== todayAccount(previous)) void restore();
  }), runtimeClosing.listen(closing => { if (closing) retire(); else void restore(); }),
    provider.listen(revoke), isOnline.listen(online => { if (!online) pauseBacklog(); }),
    todayVisibility.listen((next, old) => {
      // A new feed cannot enter the frozen plan. A removed/hidden one can
      // revoke access to an in-flight excerpt and must still stop the stream.
      const visible = new Set(next.split(","));
      if (old && old.split(",").some(id => !visible.has(id))) stale();
    }), todaySettings.listen((next, old) => {
      if (next.showHiddenFeeds !== old?.showHiddenFeeds) revoke(); else stale();
    }),
    syncCommitted.listen(event => { if (event?.outcome === "committed") schedule(); })];
  void restore();
  return () => { stops.forEach(stop => stop()); retire(); };
}
