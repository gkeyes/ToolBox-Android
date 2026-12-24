import test from "node:test";
import assert from "node:assert/strict";
import { authState } from "../src/stores/authStore.js";
import {
  aiSummaries, clearAllSummaries, openArticleSummary, stopArticleSummary, forgetSummaries, flushSummaries,
} from "../src/stores/aiStore.js";
import { runtimeClosing } from "../src/toolbox/foreground.js";
import { aiJobs, stopAiJob, watchAiJobs } from "../src/toolbox/ai-jobs.js";
import { SUMMARY_LIFETIME, SUMMARY_LIMIT, summaryAccountKey, summarySourceKey,
  readSummaryCache, writeSummaryCache } from "../src/toolbox/summary-cache.mjs";

const auth = { serverUrl: "https://fixture.invalid", userId: 7, token: "not-a-persistent-secret" };
const article = { id: 42, feedId: 5, title: "私有标题", url: "https://fixture.invalid/source", content: "<p>私有文章正文</p>" };
const state = (id = 42) => aiSummaries.get()[id];

function fixture(t) {
  const values = new Map(), requests = [], completed = [], frames = new Map();
  const storage = {
    async get(key) { return structuredClone(values.get(key) ?? null); },
    async set(key, value) { values.set(key, structuredClone(value)); },
    async remove(key) { values.delete(key); },
  };
  globalThis.ToolBox = { storage };
  let sequence = 0;
  globalThis.requestAnimationFrame = fn => { frames.set(++sequence, fn); return sequence; };
  globalThis.cancelAnimationFrame = id => frames.delete(id);
  watchAiJobs(kind => { if (kind) completed.push(kind); });
  authState.set(auth);
  t.after(async () => {
    runtimeClosing.set(true);
    await flushSummaries();
    authState.set({});
    runtimeClosing.set(false);
    watchAiJobs(null);
    delete globalThis.ToolBox;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    assert.equal(aiJobs.get().length, 0, "a retired run must release its job");
  });

  function open(row = article, regenerate = false) {
    const callbacks = Promise.withResolvers();
    const accepted = openArticleSummary(row, (_article, handlers) => {
      requests.push(handlers);
      handlers.signal.addEventListener("abort", () => handlers.onError({ code: "CANCELLED" }));
      callbacks.resolve(handlers);
    }, { regenerate });
    assert.equal(accepted, true);
    return callbacks.promise;
  }

  // A replay would leave the fake stream open. Resolve at its boundary too,
  // then check that a cache hit did not produce any additional provider call.
  async function reopen(row = article) {
    const count = requests.length;
    const ready = Promise.withResolvers();
    const stop = aiSummaries.listen(items => { if (items[row.id]?.loading === false) ready.resolve(); });
    try { await Promise.race([ready.promise, open(row)]); }
    finally { stop(); }
    assert.equal(requests.length, count);
    return state(row.id);
  }
  return { values, storage, requests, completed, frames, open, reopen };
}

test("a run is reserved before async lookup, streams independently, and saves before releasing the host", async t => {
  const { open, reopen, storage, frames, values, requests, completed } = fixture(t);
  const first = open();
  void open({ ...article, starred: 1 });
  void open(article, true);
  const other = open({ ...article, id: 43 });
  const [a, b] = await Promise.all([first, other]);
  assert.equal(requests.length, 2);
  assert.deepEqual(aiJobs.get().map(job => job.kind), ["summary", "summary"]);
  assert.equal(openArticleSummary({ ...article, content: "changed" }, () => assert.fail()), false);
  a.onChunk("第一段。");
  const lateFrame = [...frames.values()][0];
  lateFrame();
  assert.equal(state().summary, "第一段。");
  a.onChunk("无绘制帧时续写。");
  b.onChunk("另一篇文章。");
  assert.equal(state(43).summary, "");
  const save = storage.set, writing = Promise.withResolvers(), ack = Promise.withResolvers();
  storage.set = async (...args) => { writing.resolve(); await ack.promise; await save(...args); };
  a.onDone();
  a.onDone();
  a.onError(new Error("late failure"));
  a.onChunk("late result");
  lateFrame();
  await writing.promise;
  assert.equal(state().summary, "第一段。无绘制帧时续写。");
  assert.equal(state().loading, false);
  assert.equal(aiJobs.get().length, 2);
  assert.deepEqual(completed, []);
  assert.equal(JSON.stringify([...values]).includes("第一段"), false);
  ack.resolve();
  b.onDone();
  await flushSummaries();
  assert.equal(aiJobs.get().length, 0);
  assert.deepEqual(completed, ["summary", "summary"]);
  assert.doesNotMatch(JSON.stringify([...values]), /私有|fixture\.invalid|persistent-secret|late/);
  assert.ok([...values.values()][0].items.every(item => Object.keys(item).sort().join() === "at,id,source,summary"));
  clearAllSummaries();
  assert.equal((await reopen({ ...article, status: "read" })).summary, "第一段。无绘制帧时续写。");
  assert.equal((await reopen({ ...article, id: 43 })).summary, "另一篇文章。");
  assert.equal((await reopen({ ...article, content: "另一版本" })).summary, null);
  assert.match(state().error, /文章内容已变化/);
  assert.equal((await reopen(article)).summary, "第一段。无绘制帧时续写。");
});

test("explicit stop retains pending text only in memory; late callbacks cannot corrupt a replacement", async t => {
  const { open, reopen, frames, values, completed } = fixture(t);
  const old = await open();
  old.onChunk("部分摘要");
  const delayed = [...frames.values()][0];
  stopArticleSummary(42);
  stopArticleSummary(42);
  assert.equal(old.signal.aborted, true);
  assert.equal(frames.size, 0);
  assert.equal(state().loading, false);
  assert.equal(state().summary, "部分摘要");
  assert.equal(state().error, null);
  assert.equal((await reopen()).interrupted, true);
  assert.doesNotMatch(JSON.stringify([...values]), /部分摘要/);
  clearAllSummaries();
  assert.equal((await reopen()).interrupted, true);
  assert.equal(state().summary, null);
  const next = await open(article, true);
  next.onChunk("完整正文");
  delayed();
  old.onChunk("过期文本");
  old.onDone();
  old.onError(new Error("late error"));
  assert.equal(state().loading, true);
  next.onDone();
  await flushSummaries();
  assert.equal(state().summary, "完整正文");
  assert.deepEqual(completed, ["summary"]);
  const empty = await open(article, true);
  stopAiJob(aiJobs.get()[0].id);
  assert.equal(empty.signal.aborted, true);
  assert.equal(state().error, null);
  assert.equal(state().summary, "");
  assert.equal((await reopen()).interrupted, true);
});

test("runtime close preserves an interruption marker, never partial output or a paid replay", async t => {
  const { open, reopen, values, completed } = fixture(t);
  const run = await open();
  run.onChunk("尚未完成");
  await flushSummaries();
  assert.equal(run.signal.aborted, false, "ordinary flush leaves live requests alone");
  runtimeClosing.set(true);
  await flushSummaries();
  assert.equal(run.signal.aborted, true);
  assert.ok(!openArticleSummary(article, () => assert.fail(), { regenerate: true }));
  clearAllSummaries();
  runtimeClosing.set(false);
  run.onDone();
  assert.equal((await reopen()).interrupted, true);
  assert.doesNotMatch(JSON.stringify([...values]), /尚未完成/);
  assert.deepEqual(completed, []);
});

test("a stop during registration or the durable replay guard sends no request and releases the job", async t => {
  const { reopen, open, storage, requests, values } = fixture(t);
  watchAiJobs(() => {
    const job = aiJobs.get()[0];
    if (job) stopAiJob(job.id);
  });
  assert.equal((await reopen()).interrupted, true);
  assert.equal(aiJobs.get().length, 0);
  assert.equal(values.size, 0);
  watchAiJobs(null);
  const write = storage.set, started = Promise.withResolvers(), ack = Promise.withResolvers();
  storage.set = async (...args) => { started.resolve(); await ack.promise; await write(...args); };
  void open(article, true);
  await started.promise;
  assert.equal(aiJobs.get().length, 1);
  stopArticleSummary(42);
  ack.resolve();
  await flushSummaries();
  assert.equal(requests.length, 0);
  assert.equal(state().interrupted, true);
  assert.equal(aiJobs.get().length, 0);
});

test("cache lookup and provider use one source even if the reader edits the original row in place", async t => {
  const { reopen } = fixture(t);
  const row = { ...article };
  const sent = Promise.withResolvers();
  openArticleSummary(row, (snapshot, handlers) => sent.resolve({ snapshot, handlers }));
  row.content = "替换后的正文";
  const { snapshot, handlers } = await sent.promise;
  assert.equal(snapshot.content, article.content);
  handlers.onChunk("初始内容的摘要");
  handlers.onDone();
  await flushSummaries();
  clearAllSummaries();
  assert.equal((await reopen(article)).summary, "初始内容的摘要");
  assert.equal((await reopen(row)).summary, null);
});

test("logout revokes active and preflight callbacks and drains writes before clearing only the old account", async t => {
  const { open, reopen, values, storage, requests } = fixture(t);
  const old = await open();
  const other = await open({ ...article, id: 43 });
  const save = storage.set, writing = Promise.withResolvers(), ack = Promise.withResolvers();
  storage.set = async (...args) => { writing.resolve(); await ack.promise; await save(...args); };
  old.onChunk("旧账号完整结果");
  old.onDone();
  await writing.promise;
  void open({ ...article, id: 44 });
  authState.set({});
  assert.equal(other.signal.aborted, true);
  assert.deepEqual(aiSummaries.get(), {});
  const cleanup = forgetSummaries(auth);
  authState.set({ ...auth, userId: 8 });
  const another = open();
  ack.resolve();
  await cleanup;
  const newRun = await another;
  assert.equal(requests.length, 3);
  other.onChunk("旧账号晚到输出");
  other.onDone();
  newRun.onChunk("新账号结果");
  newRun.onDone();
  await flushSummaries();
  assert.equal(values.size, 1);
  assert.doesNotMatch(JSON.stringify([...values]), /旧账号/);
  assert.equal((await reopen()).summary, "新账号结果");
});

test("provider error, empty output and storage failure do not publish a completed summary", async t => {
  const { open, reopen, storage, values, completed } = fixture(t);
  const failed = await open();
  failed.onChunk("意外中断");
  failed.onError(new Error("Synthetic failure"));
  failed.onDone();
  assert.equal((await reopen()).error, "Synthetic failure");
  const empty = await open(article, true);
  empty.onDone();
  assert.match(state().error, /未返回摘要/);
  const unsaved = await open(article, true);
  storage.set = async () => { throw new Error("quota"); };
  unsaved.onChunk("仅内存");
  unsaved.onDone();
  await flushSummaries();
  assert.equal(state().unsaved, true);
  assert.equal(state().summary, "仅内存");
  assert.deepEqual(completed, []);
  assert.doesNotMatch(JSON.stringify([...values]), /仅内存|意外中断|Synthetic failure/);
  clearAllSummaries();
  assert.equal((await reopen()).interrupted, true);
  storage.get = async () => { throw new Error("unavailable"); };
  clearAllSummaries();
  assert.match((await reopen()).error, /未发送 AI 请求/);
});

test("summary cache bounds age, document bytes and entry count and binds the source and server", async t => {
  const { values } = fixture(t);
  const account = summaryAccountKey(auth);
  const source = await summarySourceKey(article);
  await writeSummaryCache(account, "42", source, "先前内容");
  for (const field of ["title", "url", "content", "feedId"]) {
    const changed = await summarySourceKey({ ...article, [field]: "changed" });
    assert.equal((await readSummaryCache(account, "42", changed)).hit, undefined);
  }
  const different = summaryAccountKey({ ...auth, serverUrl: "https://another.invalid" });
  assert.equal((await readSummaryCache(different, "42", source)).hit, undefined);
  const document = [...values.values()][0];
  document.items[0].at = Date.now() - SUMMARY_LIFETIME;
  assert.equal((await readSummaryCache(account, "42", source)).hit, undefined);
  assert.equal([...values.values()][0].items.length, 0);
  for (let id = 1; id <= SUMMARY_LIMIT + 2; id++) {
    await writeSummaryCache(account, String(id), await summarySourceKey({ ...article, id }), `summary ${id}`);
  }
  assert.equal([...values.values()][0].items.length, SUMMARY_LIMIT);
  assert.equal([...values.values()][0].items.at(-1).id, "3");
  await assert.rejects(writeSummaryCache(account, "42", source, "长".repeat(160 * 1024)));
  assert.equal([...values.values()][0].items.length, SUMMARY_LIMIT);
});
