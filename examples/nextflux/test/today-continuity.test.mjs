import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { atom } from "nanostores";
import { aiJobs, stopAiJob, watchAiJobs } from "../src/toolbox/ai-jobs.js";
import { runtimeClosing, runtimeForeground } from "../src/toolbox/foreground.js";
import { emptyMerge, mergeCandidates, projectToday, validMerge } from "../src/toolbox/today/projection.mjs";
import { resumePlan, scopeKey } from "../src/toolbox/today/continuity.mjs";
import { loadTodayCache, saveTodayCache } from "../src/toolbox/today/storage.mjs";

// Exercise the real owner, stage protocol, job registry, projection and native
// cache queue. Only the surrounding account, worker and network are synthetic.
const modules = {
  "../i18n/index.js": "export default { language: 'zh-CN', t: key => key };",
  "../api/openai.js": "export const streamChat = (...args) => globalThis.day.stream(...args);",
  "./settingsStore.js": "export const { settingsState, updateSettings } = globalThis.day;",
  "./authStore.js": "export const { authState } = globalThis.day;",
  "./feedsStore.js": "export const { feeds, unreadCounts } = globalThis.day;",
  "./syncStore.js": "export const { isOnline, lastSync, syncCommitted, runAccountOperation } = globalThis.day;",
  "./articlesStore.js": "export const getAcknowledgedArticleState = id => globalThis.day.ack.get(id);",
  "../db/storage.js": `export const openArticleQuery = async options => ({ queryId: 1, total: globalThis.day.rows.length });
    export const readArticleQueryPage = async () => ({ items: globalThis.day.rows, revision: 1 });
    export const closeArticleQuery = async () => {};`,
};
register("data:text/javascript," + encodeURIComponent(`
  const modules = ${JSON.stringify(modules)};
  export async function resolve(specifier, context, next) {
    if (context.parentURL?.includes("/stores/today") && specifier in modules) {
      return { url: "data:text/javascript," + encodeURIComponent(modules[specifier]), shortCircuit: true };
    }
    return next(specifier, context);
  }`));

const day = globalThis.day = {
  settingsState: atom({}), authState: atom({}), isOnline: atom(true), lastSync: atom(null), syncCommitted: atom(null),
  feeds: atom([]), unreadCounts: atom({}), ack: new Map(), rows: [],
  updateSettings: async patch => day.settingsState.set({ ...day.settingsState.get(), ...patch }),
  runAccountOperation: task => task(() => {}),
};
const values = new Map();
const storage = {
  get: async key => structuredClone(values.get(key) ?? null),
  set: async (key, value) => values.set(key, structuredClone(value)),
  remove: async key => values.delete(key),
};
globalThis.window = { ToolBox: { storage } };
const { runMerge, cancelMerge, watchMerges, mergeResult, mergeState, mergeProgress, mergeScope } = await import("../src/stores/todayMerge.js");
const { todayAccount, todayDay, localDay, restoreMerge, watchToday } = await import("../src/stores/todayStore.js");
const row = id => ({ id, feedId: 1, titleText: `original ${id}`, bodyDigest: `hash-${id}`, previewText: `frozen ${id} ` + "文".repeat(300),
  url: `https://private.test/${id}`, status: "unread", starred: 0 });
const restore = () => restoreMerge(todayAccount(), localDay());
const jobs = [], calls = [];
watchAiJobs(kind => jobs.push({ kind, active: aiJobs.get().map(job => job.kind) }));

function setup(t, answer) {
  values.clear();
  day.rows = [1, 2, 3, 4, 5].map(row);
  day.ack.clear();
  day.authState.set({ userId: 7, serverUrl: "https://feed.test" });
  day.settingsState.set({ aiBaseUrl: "https://service.test/v1", aiModel: "test-model", aiApiKey: "test-secret", autoTodayMerge: true });
  day.feeds.set([{ id: 1 }]);
  todayDay.set(localDay());
  runtimeClosing.set(false);
  const stop = watchMerges();
  t.after(stop);
  jobs.length = calls.length = 0;
  day.stream = async (messages, { signal, onChunk }) => {
    const { articles } = JSON.parse(messages[1].content);
    calls.push(articles);
    const reply = await answer(calls.length, signal);
    onChunk(JSON.stringify(reply));
    return { finishReason: "stop" };
  };
  return stop;
}

test("manual job keeps frozen evidence through reading, star, view, foreground and sync; only unchanged originals receive results", async t => {
  let onPage = true;
  const selected = [1, 2, 3, 4, 5, 6, 7].map(row);
  selected[5].status = "read";
  setup(t, async (request, signal) => {
    if (request === 1) {
      onPage = false;
      Object.assign(selected[0], { status: "read", starred: 1, previewText: "not the approved evidence" });
      day.ack.set(1, { status: "read", starred: 1, revision: 2 });
      day.rows = [{ ...row(8), feedId: 2 }, row(1), row(2), row(3), { ...row(4), bodyDigest: "edited" }];
      day.feeds.set([{ id: 1, title: "updated" }, { id: 2, title: "new subscription" }]);
      day.lastSync.set(new Date());
      day.syncCommitted.set({ outcome: "committed", newEntryIds: [8] });
      runtimeForeground.set(false); runtimeForeground.set(true);
      await day.updateSettings({ fontSize: 17 });
      await runMerge();
      assert.equal(signal.aborted, false);
      return [[0, 4, 1, 2, 3, 5]];
    }
    return request === 2 ? [[0, 1, 2, 3, 4, 5]] : [[1, 2, 3, 4, 5]];
  });
  t.after(watchToday());
  const result = runMerge({ rows: selected, cache: { ...emptyMerge(), detached: [7] }, current: () => onPage });
  assert.deepEqual(aiJobs.get().map(j => j.kind), ["today"], "admit real work synchronously");
  await result;
  assert.deepEqual(calls[0].map(item => item.title), [1, 2, 3, 4, 5].map(id => row(id).titleText));
  assert.deepEqual(calls.slice(1).map(page => page.map(item => item.preview.length)), [Array(5).fill(80), Array(5).fill(300)]);
  assert.match(calls[2][1].preview, /^frozen 1/);
  assert.doesNotMatch(JSON.stringify(calls), /original [678]|not the approved|private\.test/);
  const saved = await restore();
  assert.deepEqual(saved.groups, [{ title: "original 1", members: [1, 2, 3] }]);
  assert.deepEqual(Object.keys(saved.fingerprints), ["1", "2", "3"]);
  assert.equal(saved.pending, undefined);
  assert.deepEqual(mergeResult.get().value, saved);
  assert.equal(mergeState.get().runStats.requests, 3);
  assert.equal(mergeProgress.get(), null);
  assert.deepEqual(jobs, [{ kind: undefined, active: ["today"] }, { kind: "today", active: [] }]);
  const latest = day.rows.map(r => r.id === 1 ? { ...r, status: "read", starred: 1 } : r);
  const folder = projectToday(latest, saved.groups, new Set(), "all").items[1];
  assert.equal(folder.members[0].status, "read");
  assert.equal(folder.members[0].starred, 1);
});

test("failed stages survive relaunch without automatic replay; explicit recovery trims read and changed IDs before 80/300 evidence", async t => {
  const stop = setup(t, request => {
    if (request === 1) return [[0, 1, 2, 3, 4, 5]];
    if (request === 2 || request === 4) throw new Error("provider private response");
    return request === 3 ? [[0, 1, 2, 3]] : [[1, 2, 3]];
  });
  await runMerge();
  assert.equal(mergeState.get().reason, "today.failed");
  assert.equal((await restore()).pending.stage.width, 80);
  assert.deepEqual(jobs.at(-1), { kind: null, active: [] });
  stop();
  t.after(watchMerges());
  day.rows = [row(6), { ...row(1), status: "read" }, row(2), { ...row(3), bodyDigest: "changed" }, row(4), row(5)];
  await runMerge();
  assert.equal(calls.length, 2);
  assert.equal(jobs.length, 2);
  const retry = async () => {
    const saved = await restore();
    const cache = validMerge(saved, day.rows);
    const candidates = mergeCandidates(day.rows, cache);
    const key = await scopeKey(mergeScope.get(), "zh-CN");
    assert.equal(resumePlan(saved.pending, candidates, "another provider"), null);
    const resume = resumePlan(saved.pending, candidates, key);
    assert.deepEqual(resume.stage.sent, [2, 4, 5]);
    await runMerge({ rows: resume.rows, cache, resume: { ...saved.pending, stage: resume.stage } });
  };
  await retry();
  assert.equal((await restore()).pending.stage.width, 300);
  assert.doesNotMatch(JSON.stringify([...values.values()]), /original|frozen|provider private|secret|service\.test|test-model|private\.test/);
  await retry();
  assert.deepEqual(calls.slice(2).map(batch => batch.map(item => item.preview.length)), [[80, 80, 80], [300, 300, 300], [300, 300, 300]]);
  assert.deepEqual((await restore()).groups, [{ title: "original 2", members: [2, 4, 5] }]);
  assert.equal((await restore()).pending, undefined);
});

test("a stale global stop callback cannot cancel a new owner while the old stream drains", async t => {
  setup(t, async request => {
    if (request === 1) {
      const old = aiJobs.get()[0];
      cancelMerge();
      const next = runMerge({ rows: day.rows, cache: emptyMerge() });
      stopAiJob(old.id);
      await next;
      return [[1, 2]];
    }
    return [[3, 4]];
  });
  await runMerge({ rows: day.rows, cache: emptyMerge() });
  assert.deepEqual((await restore()).groups, [{ title: "original 3", members: [3, 4] }]);
  assert.equal(calls.length, 2);
  assert.equal(jobs.filter(event => event.kind === "today").length, 1);
  assert.deepEqual(aiJobs.get(), []);
});

for (const [reason, invalidate] of Object.entries({
  stop: () => stopAiJob(aiJobs.get()[0].id),
  account: () => day.authState.set({ userId: 8, serverUrl: "https://feed.test" }),
  provider: () => day.updateSettings({ aiApiKey: "new-secret" }),
  visibility: () => day.feeds.set([{ id: 1, hide_globally: true }]),
  duplicates: () => day.updateSettings({ hideDuplicateArticles: false }),
  day: () => todayDay.set(localDay() + 86400000),
  closing: () => runtimeClosing.set(true),
})) test(`${reason} aborts transport, prevents stale publication and does not signal completion`, async t => {
  let aborted;
  setup(t, async (_request, signal) => {
    await invalidate();
    aborted = signal.aborted;
    return [[1, 2]];
  });
  const account = todayAccount();
  await runMerge({ rows: day.rows.slice(0, 1), cache: emptyMerge() });
  assert.deepEqual(jobs, []);
  await runMerge({ rows: day.rows, cache: emptyMerge() });
  assert.equal(aborted, true);
  assert.equal(mergeResult.get(), null);
  assert.equal(mergeProgress.get(), null);
  assert.equal(calls.length, 1);
  assert.deepEqual(jobs.at(-1), { kind: null, active: [] });
  assert.deepEqual(await restoreMerge(account, localDay()), { ...emptyMerge(), pending: {} });
  if (reason === "stop") {
    await runMerge();
    assert.equal(calls.length, 1, "the first interrupted request is not automatically replayed");
  }
});

test("a malformed stage cannot replace the prior result, and stop during a native save rolls back before readers", async () => {
  const account = "reader", date = 1;
  const good = { groups: [{ title: "published", members: [1, 2] }], detached: [], fingerprints: { 1: "x", 2: "y" } };
  const bad = { stage: { sent: [1, 2], sizes: [2], pending: [[1, 2]], matches: [[1, 2]], width: 80 },
    scope: "a".repeat(64), fingerprints: { 1: "1".repeat(16), 2: "2".repeat(16) } };
  values.clear();
  await saveTodayCache(storage, account, date, good);
  await assert.rejects(saveTodayCache(storage, account, date, { ...good, pending: bad }));
  values.values().next().value.pending = bad;
  assert.deepEqual(await loadTodayCache(storage, account, date), { ...good, pending: {} });
  let live = true;
  const native = { ...storage, async set(key, value) { await storage.set(key, value); live = false; } };
  const save = saveTodayCache(native, account, date, emptyMerge(), () => live);
  const read = loadTodayCache(native, account, date);
  await save;
  assert.deepEqual(await read, { ...good, pending: {} });
});
