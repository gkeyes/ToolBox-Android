import test, { beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { setImmediate as turn } from "node:timers/promises";
import { toast } from "sonner";

// Real sync store, API, Axios adapter and cache client. The only two I/O
// boundaries are an in-memory native network and a controllable test worker.
const loader = `
const root = ${JSON.stringify(new URL("../src/", import.meta.url).href)};
export function resolve(specifier, context, next) {
  let resolved;
  if (specifier.startsWith("@/")) resolved = new URL(specifier.slice(2), root);
  else if (context.parentURL?.startsWith(root) && specifier.startsWith(".")) resolved = new URL(specifier, context.parentURL);
  if (!resolved) return next(specifier, context);
  if (!resolved.pathname.split("/").at(-1).includes(".")) resolved.pathname += ".js";
  return next(resolved.href, context);
}`;
register("data:text/javascript," + encodeURIComponent(loader));
const gate = () => {
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  return { ready, release };
};
const since = "2026-01-01T00:00:00.000Z";
const row = (id, status = "read", content = "body") => ({
  id, status, content, feed: { id: 7 }, created_at: since, changed_at: since,
});
const json = body => ({ status: 200, headers: {}, body: JSON.stringify(body) });
const page = entries => json({ entries, total: entries.length });
let state;
async function request({ method, url }) {
  const { pathname, searchParams: params } = new URL(url);
  const kind = pathname !== "/v1/entries" ? pathname.split("/").at(-1)
    : params.get("direction") === "asc" ? "oldest"
      : params.getAll("status").length === 2 ? "recent" : params.get("status");
  const article = ["unread", "recent", "read"].includes(kind);
  state.calls.push({ kind, method, params });
  state.peak = Math.max(state.peak, ++state.active);
  if (article) state.peakArticle = Math.max(state.peakArticle, ++state.activeArticle);
  try {
    await turn();
    return await state.reply?.(kind, params) ?? (kind === "feeds" ? json([{ id: 7 }])
      : kind === "categories" ? json([]) : page([]));
  } finally {
    state.active--;
    if (article) state.activeArticle--;
  }
}
async function worker(method, args) {
  switch (method) {
    case "initialize": case "meta": return { lastSyncTime: state.previous };
    case "prepareSync": return ++state.started;
    case "applySyncBatch": {
      const rows = args[1];
      state.stagePeak = Math.max(state.stagePeak, ++state.staging);
      state.stages.push(rows.map(r => r.id));
      try { await state.stage?.(rows); } finally { state.staging--; }
      return;
    }
    case "prepareSyncCommit": return;
    case "commitSync": state.commits.push(args[1]); return;
    case "abortSync": state.aborts.push([state.staging, state.active]); return;
    case "selectMetadata": return [];
    case "counts": return { unread: {}, starred: {} };
    case "getCatalog": {
      state.catalogReads.push(args[0]);
      await state.catalogGate?.ready;
      return args[0] === "feeds" ? [{ id: 7 }] : [];
    }
    default: throw Error(`unexpected worker call ${method}`);
  }
}
globalThis.Worker = class extends EventTarget {
  async postMessage({ id, method, args }) {
    const data = { type: "cache:result", id, ok: true };
    try { data.value = await worker(method, args); }
    catch (error) { Object.assign(data, { ok: false, error: { code: error.code, message: error.message } }); }
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
};
globalThis.window = Object.assign(new EventTarget(), { ToolBox: { storage: {}, network: { request } } });
Object.defineProperty(globalThis.navigator, "onLine", { value: true, configurable: true });
mock.method(toast, "error", () => {});
const { sync, forceSync, syncCommitted, claimAutoSync, cancelAccountOperations } = await import("../src/stores/syncStore.js");
const { loadFeeds } = await import("../src/stores/feedsStore.js");
const { authState } = await import("../src/stores/authStore.js");
const { settingsState } = await import("../src/stores/settingsStore.js");
const { initializeArticleCache } = await import("../src/db/storage.js");
const { httpError } = await import("../src/toolbox/network.js");
const { createNetworkPriorityGate } = await import("../src/toolbox/foreground-gate.mjs");
const kinds = () => state.calls.map(call => call.kind);
const limit = n => settingsState.set({ ...settingsState.get(), recentCacheLimit: String(n), syncInterval: "0" });

beforeEach(async () => {
  await cancelAccountOperations();
  state = { calls: [], commits: [], aborts: [], stages: [], catalogReads: [], previous: null,
    active: 0, peak: 0, activeArticle: 0, peakArticle: 0, staging: 0, stagePeak: 0, started: 0 };
  authState.set({ ...authState.get(), userId: 7 });
  syncCommitted.set(null);
  limit(500);
  await initializeArticleCache({ userId: "7" });
});

for (const initial of [true, false]) test(`${initial ? "initial" : "incremental"}: reversed GETs retain exact phase order and conflicts`, async () => {
  if (!initial) {
    state.previous = since;
    await initializeArticleCache({ userId: "7" });
  }
  const read = gate(), recent = gate();
  state.reply = async kind => {
    if (kind === "unread") return page([row(9, "unread")]);
    if (kind === "read") { await read.ready; return page([row(8), row(7)]); }
    if (kind === "recent") {
      recent.release();
      return page([row(9), row(8), { ...row(7), changed_at: "2026-02-01T00:00:00Z" }, row(6)]);
    }
  };
  const running = forceSync();
  await recent.ready;
  await turn();
  assert.deepEqual(kinds(), ["unread", "read", "recent"]);
  assert.deepEqual(state.stages, [[9]], "early recent response cannot overtake the read phase");
  assert.equal(state.calls[1].params.get("starred"), initial ? "true" : null);
  assert.equal(state.calls[1].params.has("changed_after"), !initial);
  read.release();
  const result = await running;
  assert.equal(result.outcome, "committed");
  assert.equal(result.updatedCount, 4);
  assert.deepEqual(result.initialEntryIds, initial ? [9, 8, 7, 6] : []);
  assert.deepEqual(result.recentFeedHeads, { 7: 9 });
  assert.deepEqual(state.commits[0].recentEntryIds, [9, 8, 7, 6]);
  assert.deepEqual(state.stages, [[9], [8, 7], [7, 6]], "only strictly newer duplicates override");
  assert.equal(state.peakArticle, 2);
  assert.equal(state.peak, 3, "two catalogs and the oldest-read probe overlap only after articles");
  assert.equal(state.stagePeak, 1);
  assert.ok(state.calls.every(call => call.method === "GET"));
});

test("20,003 sparse IDs: one-page lookahead, one writer, no growing body backlog", async () => {
  limit(0);
  const count = 20003;
  let delivered = 0, stored = 0, peak = 0;
  const cursors = [];
  state.reply = (kind, params) => {
    if (kind !== "unread") return;
    cursors.push(params.get("before_entry_id"));
    const batch = Array.from({ length: Math.min(Number(params.get("limit")), count - delivered) },
      () => row(100000 - 3 * delivered++, "unread", "x".repeat(1024)));
    peak = Math.max(peak, delivered - stored);
    return page(batch);
  };
  state.stage = async rows => { await turn(); await turn(); stored += rows.length; };
  const running = sync();
  assert.equal(sync(), running, "repeated taps use the in-flight sync");
  const result = await running;
  assert.equal(state.stagePeak, 1);
  assert.equal(peak, 400, "a second full page arrives before the first is saved, never a third");
  assert.equal(stored, count);
  assert.equal(cursors.length, 101);
  assert.deepEqual(cursors, [null, ...state.stages.slice(0, -1).map(ids => String(ids.at(-1)))]);
  assert.deepEqual(result.initialEntryIds, Array.from({ length: count }, (_, i) => 100000 - 3 * i));
  assert.equal(kinds().includes("recent"), false);
});

for (const mode of ["background", "large"]) test(`${mode}: no speculative work while a page is being saved`, async () => {
  const blocked = gate(), started = gate();
  state.reply = (kind, params) => kind === "unread" && !params.has("before_entry_id")
    ? page(Array.from({ length: 200 }, (_, i) => row(900 - i, "unread", "x".repeat(mode === "large" ? 3000 : 10)))) : undefined;
  state.stage = () => { started.release(); return blocked.ready; };
  const running = sync(mode === "large" ? "foreground" : "background");
  await started.ready;
  await turn();
  assert.deepEqual(kinds(), ["unread"]);
  blocked.release();
  await running;
  assert.equal(state.peakArticle, 1);
  assert.deepEqual(kinds().slice(0, 4), ["unread", "unread", "read", "recent"]);
});

test("failed stage drains a speculative GET, discards it and never advances the checkpoint", async () => {
  const fetching = gate(), response = gate();
  state.reply = async (kind, params) => {
    if (kind !== "unread") return;
    if (!params.has("before_entry_id")) return page(Array.from({ length: 200 }, (_, i) => row(600 - i, "unread")));
    fetching.release();
    await response.ready;
    return page([row(400, "unread")]);
  };
  state.stage = async () => { await fetching.ready; throw Object.assign(Error("no room"), { code: "QUOTA_EXCEEDED" }); };
  const failure = assert.rejects(sync(), { code: "QUOTA_EXCEEDED" });
  await fetching.ready;
  await turn();
  assert.deepEqual(state.aborts, []);
  response.release();
  await failure;
  assert.deepEqual(state.aborts, [[0, 0]]);
  assert.deepEqual(kinds(), ["unread", "unread"]);
  assert.equal(state.stages.length, 1);
  assert.equal(state.commits.length, 0);
  assert.equal(syncCommitted.get(), null);
});

test("logout drains both GET lanes and prevents late staging", async () => {
  const started = gate(), response = gate();
  state.reply = async kind => {
    if (kind === "recent") started.release();
    if (["recent", "read"].includes(kind)) { await response.ready; return page([row(4)]); }
  };
  const failure = assert.rejects(sync(), { code: "ACCOUNT_CHANGED" });
  await started.ready;
  const drain = cancelAccountOperations();
  response.release();
  await Promise.all([failure, drain]);
  assert.deepEqual(state.aborts, [[0, 0]]);
  assert.deepEqual(state.stages, []);
  assert.equal(state.commits.length, 0);
  assert.deepEqual(kinds(), ["unread", "read", "recent"]);
});

test("a foreground retry queued behind a preempted sync cannot run under another account", async () => {
  const started = gate(), response = gate();
  state.reply = async () => { started.release(); await response.ready; return page([]); };
  const background = assert.rejects(sync("background"), { code: "ACCOUNT_CHANGED" });
  await started.ready;
  const queued = assert.rejects(sync(), { code: "ACCOUNT_CHANGED" });
  const drain = cancelAccountOperations();
  authState.set({ ...authState.get(), userId: 8 });
  response.release();
  await Promise.all([background, queued, drain]);
  assert.deepEqual(kinds(), ["unread"]);
  assert.equal(state.commits.length, 0);
});

for (const status of [429, 503]) test(`${status}: server cooldown stops sibling pagination and immediate refresh, no automatic replay`, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(since) });
  const blocked = gate(), sent = gate();
  state.reply = async kind => {
    if (kind === "read") {
      await blocked.ready;
      return page(Array.from({ length: 200 }, (_, i) => row(700 - i)));
    }
    if (kind === "recent") {
      sent.release();
      return { status, headers: { "ReTrY-aFtEr": "3", "X-Private": "not-for-logs" }, body: "not-for-logs" };
    }
  };
  const failure = assert.rejects(sync(), err => err.response?.status === status && err.retryAt === Date.now() + 3000 &&
    !JSON.stringify(err).includes("not-for-logs"));
  await sent.ready;
  await turn();
  assert.deepEqual(state.aborts, []);
  blocked.release();
  await failure;
  assert.deepEqual(state.aborts, [[0, 0]]);
  assert.deepEqual(state.stages, []);
  t.mock.timers.tick(2999);
  assert.equal(claimAutoSync({ background: true }), null, "a background tick is skipped, not queued");
  await assert.rejects(sync(), { code: "RATE_LIMITED" });
  assert.deepEqual(kinds(), ["unread", "read", "recent"]);
  assert.equal(state.started, 1);
  t.mock.timers.tick(1);
  state.reply = null;
  assert.equal((await sync()).outcome, "committed");
});

test("Retry-After supports HTTP dates; missing hints do not change ordinary gateway retries", t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(since) });
  const deadline = Date.now() + 20000;
  assert.equal(httpError(503, { "retry-after": [new Date(deadline).toUTCString()] }).retryAt, deadline);
  assert.equal(httpError(429, { "retry-after": "bad" }).retryAt, Date.now() + 5000);
  assert.equal(httpError(503).retryAt, undefined);
});

test("local feed and category reads start together", async () => {
  state.catalogGate = gate();
  const loading = loadFeeds();
  await turn();
  assert.deepEqual(state.catalogReads, ["feeds", "categories"]);
  state.catalogGate.release();
  await loading;
});

test("releasing the foreground during the async check never waits for the 50 ms fallback", async t => {
  const priority = createNetworkPriorityGate();
  const release = priority.beginForeground();
  const timer = t.mock.method(globalThis, "setTimeout");
  await priority.waitForForeground(async () => { release(); });
  assert.equal(timer.mock.callCount(), 0);
});

test("a new foreground owner during the async check still gets priority", async () => {
  const priority = createNetworkPriorityGate();
  let release, passed = false;
  const pending = priority.waitForForeground(async () => { release ??= priority.beginForeground(); })
    .then(() => { passed = true; });
  await turn();
  assert.equal(passed, false);
  release();
  await pending;
  assert.equal(passed, true);
});
