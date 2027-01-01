import test from "node:test";
import assert from "node:assert/strict";
import { atom } from "nanostores";
import { createReadingEngine, getReadingWorkerStats } from "../src/reading/client.js";
import { createReadingPipeline } from "../src/reading/pipeline.mjs";
import {
  contentDigest,
  createReadingPrefetch,
  getReadingEngineStats,
  replayPrefetchedReading,
} from "../src/reading/prefetch.js";

function makeScheduler() {
  const frames = new Map();
  let next = 0;
  const scheduler = {
    frames,
    schedule(callback) { frames.set(++next, callback); return next; },
    unschedule(handle) { frames.delete(handle); },
    pump() {
      const first = frames.entries().next().value;
      if (!first) return false;
      const [handle, callback] = first;
      frames.delete(handle);
      callback();
      return true;
    },
    drain(limit = 2000) {
      let count = 0;
      while (scheduler.pump() && count < limit) count += 1;
      return count;
    },
  };
  return scheduler;
}

function makeEngineWorker() {
  const listeners = new Map();
  const worker = {
    listeners,
    posted: [],
    terminated: 0,
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
    postMessage(data) { worker.posted.push(data); },
    terminate() { worker.terminated += 1; },
    emit(payload) { listeners.get("message")?.({ data: payload }); },
    crash() { listeners.get("error")?.({ preventDefault() {} }); },
  };
  return worker;
}

function pipelineOperations(data) {
  const pipeline = createReadingPipeline(data);
  const operations = [];
  for (;;) {
    const batch = pipeline.parser.next();
    if (batch.operations.length) operations.push(...batch.operations);
    if (batch.done) break;
  }
  return { operations, metadata: { wordCount: pipeline.parser.analysis.wordCount, titleInBody: pipeline.parser.analysis.titleInBody } };
}

async function until(predicate, timeoutMs = 500) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("condition timed out");
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}


test("reading engine reuses one persistent worker and recycles it after idle", async () => {
  let created = 0, terminated = 0;
  const createWorker = () => {
    created += 1;
    const listeners = new Map();
    const worker = {
      addEventListener(type, fn) { listeners.set(type, fn); },
      removeEventListener(type) { listeners.delete(type); },
      postMessage(data) {
        if (data.type !== "reading:start") return;
        listeners.get("message")?.({
          data: {
            type: "reading:batch",
            id: data.id,
            operations: [{ type: "text", parent: 0, text: "a" }],
            done: true,
            metadata: { wordCount: 1 },
          },
        });
      },
      terminate() { terminated += 1; },
    };
    return worker;
  };
  const scheduler = makeScheduler();
  const engine = createReadingEngine({
    createWorker, idleMs: 20, persistent: true,
    schedule: scheduler.schedule, unschedule: scheduler.unschedule, now: () => 0,
  });
  const run = () => {
    let applied = 0, completed = 0, words = 0;
    engine.start({
      html: "x", baseUrl: "", title: "", immediateFirstBatch: true,
      apply() { applied += 1; },
      onMetadata(meta) { words = meta.wordCount; },
      onDone() { completed += 1; },
    });
    return { applied, completed: () => completed, words: () => words };
  };

  const first = run();
  assert.equal(first.completed(), 1);
  assert.equal(first.applied, 1);
  assert.equal(created, 1);
  assert.equal(terminated, 0);
  assert.equal(engine.stats().workerAlive, true);

  const second = run();
  assert.equal(second.completed(), 1);
  assert.equal(created, 1, "second article reuses the warm worker");
  assert.equal(engine.stats().workerReuses, 1);
  assert.equal(engine.stats().tasksCompleted, 2);

  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(terminated, 1, "idle worker is recycled");
  assert.equal(engine.stats().idleRecycles, 1);
  assert.equal(engine.stats().workerAlive, false);

  run();
  assert.equal(created, 2, "a later article respawns after idle recycle");
  engine.dispose();
  assert.ok(terminated >= 2);
});

test("a new article supersedes the old one, stale batches are ignored, crashes rebuild the worker", () => {
  const workers = [];
  const createWorker = () => {
    const worker = makeEngineWorker();
    workers.push(worker);
    return worker;
  };
  const scheduler = makeScheduler();
  const engine = createReadingEngine({
    createWorker, idleMs: 60000, persistent: true,
    schedule: scheduler.schedule, unschedule: scheduler.unschedule, now: () => 0,
  });

  const firstEvents = [], secondEvents = [];
  const first = engine.start({
    html: "a", apply: (op) => firstEvents.push(op.id), maxOperations: 2,
    onDone: () => firstEvents.push("done"), onError: (error) => firstEvents.push(error.message),
  });
  const worker = workers[0];
  assert.equal(worker.posted[0].type, "reading:start");
  assert.equal(worker.posted[0].id, first.id);

  const second = engine.start({
    html: "b", apply: (op) => secondEvents.push(op.id), maxOperations: 2,
    onDone: () => secondEvents.push("done"), onError: (error) => secondEvents.push(error.message),
  });
  assert.ok(worker.posted.some((message) => message.type === "reading:cancel" && message.id === first.id));
  assert.equal(worker.posted.filter((message) => message.type === "reading:start").length, 2);
  assert.equal(worker.posted.find((message) => message.type === "reading:start" && message.id === second.id).html, "b");

  worker.emit({ type: "reading:batch", id: first.id, operations: [{ id: "old" }], done: true });
  assert.deepEqual(firstEvents, []);
  assert.deepEqual(secondEvents, []);

  worker.emit({ type: "reading:batch", id: second.id, operations: [{ id: 1 }], done: true });
  scheduler.drain();
  assert.deepEqual(secondEvents, [1, "done"]);
  assert.equal(engine.stats().tasksCompleted, 1);
  assert.equal(engine.stats().tasksCancelled, 1);

  let failure = null;
  engine.start({ html: "c", apply() {}, onError: (error) => { failure = error; } });
  worker.crash();
  assert.ok(failure instanceof Error);
  assert.equal(engine.stats().workerCrashes, 1);
  assert.equal(worker.terminated, 1);
  assert.equal(engine.stats().workerAlive, false);

  const revived = engine.start({ html: "d", apply() {}, onDone() {} });
  assert.equal(workers.length, 2, "next article rebuilds the crashed worker");
  assert.equal(workers[1].posted.at(-1).id, revived.id);
  engine.dispose();
});

test("first foreground batch mounts 96 operations immediately and pipelines the next batch", () => {
  const worker = makeEngineWorker();
  const scheduler = makeScheduler();
  const engine = createReadingEngine({
    createWorker: () => worker, idleMs: 60000, persistent: true,
    schedule: scheduler.schedule, unschedule: scheduler.unschedule, now: () => 0,
  });
  const applied = [];
  let completed = 0;
  const task = engine.start({
    html: "x", immediateFirstBatch: true,
    apply: (op) => applied.push(op.id),
    onDone: () => { completed += 1; },
  });
  const firstBatch = Array.from({ length: 150 }, (_, id) => ({ id }));
  worker.emit({ type: "reading:batch", id: task.id, operations: firstBatch, done: false });
  assert.equal(applied.length, 96, "first foreground frame has its own 96-op budget");
  assert.deepEqual(worker.posted.map((message) => message.type), ["reading:start", "reading:next"],
    "the next worker batch is requested while the first batch is still mounting");

  scheduler.drain();
  assert.equal(applied.length, 150);
  assert.equal(worker.posted.filter((message) => message.type === "reading:next").length, 1,
    "only one batch is requested ahead of the mounted one");

  worker.emit({ type: "reading:batch", id: task.id, operations: [{ id: 150 }], done: true });
  scheduler.drain();
  assert.equal(applied.length, 151);
  assert.equal(completed, 1);
  engine.dispose();
});

test("paused first-screen preview stops prefetching until resumed", () => {
  const worker = makeEngineWorker();
  const scheduler = makeScheduler();
  const engine = createReadingEngine({
    createWorker: () => worker, idleMs: 60000, persistent: true,
    schedule: scheduler.schedule, unschedule: scheduler.unschedule, now: () => 0,
  });
  let paused = true;
  const applied = [];
  const task = engine.start({
    html: "x", immediateFirstBatch: true, shouldPause: () => paused,
    apply: (op) => applied.push(op.id),
  });
  worker.emit({ type: "reading:batch", id: task.id, operations: [{ id: 1 }, { id: 2 }], done: false });
  assert.deepEqual(applied, [], "paused first screen does not mount immediately");
  assert.deepEqual(worker.posted.map((message) => message.type), ["reading:start"]);
  scheduler.pump();
  assert.deepEqual(applied, [1, 2]);
  assert.deepEqual(worker.posted.map((message) => message.type), ["reading:start"],
    "a paused viewport never pulls the next batch");
  paused = false;
  task.resume();
  scheduler.pump();
  assert.deepEqual(worker.posted.map((message) => message.type), ["reading:start", "reading:next"]);
  engine.dispose();
});


function makePrefetchHarness({
  articles = {}, account = "https://news.example|u1", revision = 0, enabled = true,
  workerFactory, ...options
} = {}) {
  let created = 0;
  const workers = [];
  const createWorker = () => {
    created += 1;
    if (workerFactory) {
      const worker = workerFactory(created);
      workers.push(worker);
      return worker;
    }
    const listeners = new Map();
    const worker = {
      posted: [], terminated: 0, reply(data) { listeners.get("message")?.({ data }); },
      addEventListener(type, fn) { listeners.set(type, fn); },
      removeEventListener(type) { listeners.delete(type); },
      terminate() { worker.terminated += 1; },
      postMessage(data) {
        worker.posted.push(data);
        if (data.type !== "reading:collect") return;
        const count = Number(/ops:(\d+)/.exec(data.html)?.[1] ?? 0);
        const operations = Array.from({ length: count }, (_, index) => ({ type: "text", parent: 0, text: `op-${index}` }));
        queueMicrotask(() => worker.reply({
          type: "reading:collected", id: data.id, operations, metadata: { wordCount: count, titleInBody: false },
        }));
      },
    };
    workers.push(worker);
    return worker;
  };
  const state = { account, revision, enabled };
  const prefetch = createReadingPrefetch({
    readArticle: async (id) => articles[id] || null,
    getAccount: () => state.account,
    getRevision: async () => state.revision,
    isEnabled: () => state.enabled,
    createWorker,
    measureBytes: (entry) => entry.operations.length * 100,
    ...options,
  });
  return { prefetch, workers, state, created: () => created };
}

test("prefetch cache keys by account and article revision and evicts the least recently used", async () => {
  const { prefetch } = makePrefetchHarness({
    maxEntries: 2,
    articles: { 1: { id: 1, content: "ops:2", title: "One" }, 2: { id: 2, content: "ops:2", title: "Two" }, 3: { id: 3, content: "ops:2", title: "Three" } },
  });
  const first = await prefetch.prefetchArticleReading(1);
  assert.equal(first.key, "https://news.example|u1|1|0");
  assert.equal(first.contentRevision, 0);
  await prefetch.prefetchArticleReading(2);
  const hit = prefetch.getPrefetchedReading(1, { revision: 0 });
  assert.equal(hit?.articleId, 1, "reading an entry refreshes its recency");
  await prefetch.prefetchArticleReading(3);
  assert.equal(prefetch.getPrefetchedReading(2, { revision: 0 }), null);
  assert.ok(prefetch.getPrefetchedReading(1, { revision: 0 }));
  assert.ok(prefetch.getPrefetchedReading(3, { revision: 0 }));
  const stats = prefetch.stats();
  assert.equal(stats.entries, 2);
  assert.equal(stats.evictions, 1);
  assert.equal(stats.bytes, 400);
  assert.equal(stats.prefetched, 3);
  prefetch.dispose();
});

test("prefetch enforces the byte budget and never stores an oversized entry", async () => {
  const { prefetch } = makePrefetchHarness({
    maxEntries: 12, maxBytes: 500,
    articles: {
      1: { id: 1, content: "ops:2" }, 2: { id: 2, content: "ops:2" }, 3: { id: 3, content: "ops:2" }, 4: { id: 4, content: "ops:6" },
    },
  });
  await prefetch.prefetchArticleReading(1);
  await prefetch.prefetchArticleReading(2);
  assert.equal(prefetch.stats().bytes, 400);
  await prefetch.prefetchArticleReading(3);
  assert.equal(prefetch.stats().entries, 2);
  assert.equal(prefetch.stats().bytes, 400);
  assert.equal(prefetch.getPrefetchedReading(1, { revision: 0 }), null, "oldest entry was evicted by bytes");
  assert.ok(prefetch.getPrefetchedReading(2, { revision: 0 }));
  assert.ok(prefetch.getPrefetchedReading(3, { revision: 0 }));

  const oversized = await prefetch.prefetchArticleReading(4);
  assert.equal(oversized, null);
  assert.equal(prefetch.stats().oversizeSkips, 1);
  assert.equal(prefetch.stats().entries, 2, "existing entries stay when a new one is too large");
  prefetch.dispose();
});

test("account switch clears the cache immediately (poll and subscription paths)", async () => {
  const subscribers = [];
  const { prefetch, state } = makePrefetchHarness({
    articles: { 1: { id: 1, content: "ops:1" }, 2: { id: 2, content: "ops:1" } },
    subscribeAccount: (listener) => { subscribers.push(listener); return () => {}; },
  });
  await prefetch.prefetchArticleReading(1);
  assert.ok(prefetch.getPrefetchedReading(1, { revision: 0 }));
  state.account = "https://news.example|u2";
  for (const listener of subscribers) listener();
  assert.equal(prefetch.stats().entries, 0);
  assert.equal(prefetch.stats().accountClears, 1);
  assert.equal(prefetch.getPrefetchedReading(1, { revision: 0 }), null);

  await prefetch.prefetchArticleReading(2);
  assert.equal(prefetch.stats().entries, 1);
  state.account = "https://news.example|u3";
  assert.equal(prefetch.getPrefetchedReading(2, { revision: 0 }), null);
  assert.equal(prefetch.stats().entries, 0);
  assert.ok(prefetch.stats().accountClears >= 2);
  prefetch.dispose();
});

test("revision change, TTL, and content edits invalidate cached operations", async () => {
  let clock = 1000;
  const articles = { 1: { id: 1, content: "ops:2", title: "One" } };
  const { prefetch, state } = makePrefetchHarness({
    articles, ttlMs: 100, now: () => clock,
  });
  await prefetch.prefetchArticleReading(1);
  const again = await prefetch.prefetchArticleReading(1);
  assert.equal(again.articleId, 1);
  assert.equal(prefetch.stats().prefetchCacheHits, 1);
  assert.equal(prefetch.stats().prefetched, 1);
  assert.ok(prefetch.getPrefetchedReading(1, { revision: 0, html: "ops:2", title: "One" }));

  assert.equal(prefetch.getPrefetchedReading(1, { revision: 1 }), null, "a different revision is a miss");
  assert.equal(prefetch.stats().entries, 0);
  assert.equal(prefetch.stats().staleDiscards, 1);

  state.revision = 1;
  await prefetch.prefetchArticleReading(1);
  const updated = prefetch.getPrefetchedReading(1, { revision: 1, html: "ops:2", title: "One" });
  assert.equal(updated.contentRevision, 1);

  assert.equal(prefetch.getPrefetchedReading(1, { revision: 1, html: "ops:3", title: "One" }), null);
  assert.equal(prefetch.stats().entries, 0);
  assert.equal(prefetch.stats().staleDiscards, 2);

  await prefetch.prefetchArticleReading(1);
  assert.equal(prefetch.getPrefetchedReading(1, { revision: 1 }).operations.length, 2);
  clock += 150;
  assert.equal(prefetch.getPrefetchedReading(1, { revision: 1 }), null, "expired entries are dropped");
  assert.equal(prefetch.stats().entries, 0);
  prefetch.dispose();
});

test("prefetch worker is reused, recycled after idle, and rebuilt after a crash", async () => {
  const { prefetch, workers, created } = makePrefetchHarness({
    idleMs: 20,
    articles: { 1: { id: 1, content: "ops:1" }, 2: { id: 2, content: "ops:1" }, 3: { id: 3, content: "ops:1" } },
  });
  await prefetch.prefetchArticleReading(1);
  await prefetch.prefetchArticleReading(2);
  assert.equal(created(), 1, "same prefetch worker handles sequential articles");
  assert.equal(prefetch.stats().workerReuses, 1);
  assert.equal(workers[0].terminated, 0);

  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(workers[0].terminated, 1);
  assert.equal(prefetch.stats().idleRecycles, 1);
  assert.equal(prefetch.stats().workerAlive, false);

  await prefetch.prefetchArticleReading(3);
  assert.equal(created(), 2);
  assert.equal(prefetch.stats().entries, 3);
  prefetch.dispose();
});

test("prefetch worker errors reject the pending parse and the next request respawns it", async () => {
  let created = 0;
  const workers = [];
  const createWorker = () => {
    created += 1;
    const listeners = new Map();
    const worker = {
      posted: [], terminated: 0,
      addEventListener(type, fn) { listeners.set(type, fn); },
      removeEventListener(type) { listeners.delete(type); },
      terminate() { worker.terminated += 1; },
      fail() { listeners.get("error")?.({ preventDefault() {} }); },
      reply(data) { listeners.get("message")?.({ data }); },
      postMessage(data) {
        worker.posted.push(data);
        if (created === 2 && data.type === "reading:collect") {
          queueMicrotask(() => worker.reply({ type: "reading:collected", id: data.id + 999, operations: [], metadata: {} }));
          queueMicrotask(() => queueMicrotask(() => worker.reply({
            type: "reading:collected", id: data.id,
            operations: [{ type: "text", parent: 0, text: "ok" }], metadata: { wordCount: 1 },
          })));
        }
      },
    };
    workers.push(worker);
    return worker;
  };
  const prefetch = createReadingPrefetch({
    createWorker,
    readArticle: async (id) => ({ id, content: "ops:1", title: `Article ${id}` }),
    getAccount: () => "https://news.example|u1",
    getRevision: async () => 0,
    isEnabled: () => true,
  });
  const pending = prefetch.prefetchArticleReading(1);
  await until(() => workers[0]?.posted.length === 1);
  workers[0].fail();
  assert.equal(await pending, null);
  assert.equal(prefetch.stats().workerCrashes, 1);
  assert.equal(prefetch.stats().prefetchErrors, 1);
  assert.equal(workers[0].terminated, 1);
  assert.equal(prefetch.stats().workerAlive, false);

  const recovered = await prefetch.prefetchArticleReading(2);
  assert.equal(created, 2, "a crashed prefetch worker is rebuilt on demand");
  assert.equal(recovered.articleId, 2);
  assert.ok(prefetch.getPrefetchedReading(2, { revision: 0 }));
  assert.equal(prefetch.stats().workerCrashes, 1);
  prefetch.dispose();
});

test("prefetch ignores an in-flight result after revision, account, or invalidation changes", async () => {
  {
    const listeners = new Map();
    const worker = {
      posted: [], terminated: 0,
      addEventListener(type, fn) { listeners.set(type, fn); },
      removeEventListener(type) { listeners.delete(type); },
      postMessage(data) { worker.posted.push(data); },
      terminate() { worker.terminated += 1; },
      reply(data) { listeners.get("message")?.({ data }); },
    };
    let revision = 0, account = "https://s|u1";
    const prefetch = createReadingPrefetch({
      createWorker: () => worker,
      getAccount: () => account,
      getRevision: async () => revision,
      isEnabled: () => true,
    });
    const promise = prefetch.prefetchArticleReading({ id: 7, content: "ops:1", title: "T" });
    await until(() => worker.posted.length === 1);
    revision = 1;
    worker.reply({ type: "reading:collected", id: worker.posted[0].id, operations: [{ type: "text", parent: 0, text: "x" }], metadata: {} });
    assert.equal(await promise, null);
    assert.equal(prefetch.stats().entries, 0);
    assert.equal(prefetch.stats().staleDrops, 1);

    revision = 1;
    const second = prefetch.prefetchArticleReading({ id: 8, content: "ops:1", title: "T" });
    await until(() => worker.posted.length === 2);
    account = "https://s|u2";
    worker.reply({ type: "reading:collected", id: worker.posted[1].id, operations: [{ type: "text", parent: 0, text: "y" }], metadata: {} });
    assert.equal(await second, null);
    assert.equal(prefetch.stats().entries, 0);

    const third = prefetch.prefetchArticleReading({ id: 9, content: "ops:1", title: "T" });
    await until(() => worker.posted.length === 3);
    prefetch.invalidateReadingPrefetch(9);
    worker.reply({ type: "reading:collected", id: worker.posted[2].id, operations: [{ type: "text", parent: 0, text: "z" }], metadata: {} });
    assert.equal(await third, null);
    assert.equal(prefetch.stats().entries, 0);
    prefetch.dispose();
  }
});

test("foreground loss and extreme tier disable prefetch and release memory", async () => {
  const foreground = atom(true);
  const { prefetch, state } = makePrefetchHarness({
    foreground,
    articles: { 1: { id: 1, content: "ops:1" }, 2: { id: 2, content: "ops:1" } },
  });
  await prefetch.prefetchArticleReading(1);
  assert.equal(prefetch.stats().entries, 1);
  foreground.set(false);
  assert.equal(prefetch.stats().entries, 0, "backgrounding clears cached article operations");
  assert.equal(await prefetch.prefetchArticleReading(2), null);
  assert.equal(prefetch.stats().disabledSkips, 1);
  foreground.set(true);

  state.enabled = false;
  assert.equal(await prefetch.prefetchArticleReading(2), null);
  assert.equal(prefetch.getPrefetchedReading(1, { revision: 0 }), null);
  prefetch.dispose();
});

test("prefetch keeps the sanitizer guarantees for scripts, events, and javascript URLs", async () => {
  const workerFactory = () => {
    const listeners = new Map();
    const worker = {
      terminated: 0,
      addEventListener(type, fn) { listeners.set(type, fn); },
      removeEventListener(type) { listeners.delete(type); },
      terminate() { worker.terminated += 1; },
      postMessage(data) {
        if (data.type !== "reading:collect") return;
        queueMicrotask(() => {
          const collected = pipelineOperations(data);
          listeners.get("message")?.({
            data: { type: "reading:collected", id: data.id, operations: collected.operations, metadata: collected.metadata },
          });
        });
      },
    };
    return worker;
  };
  const html = `<article><h1>安全测试</h1><p>正文第一段。</p><script>alert("evil-script")</script>` +
    `<p onclick="alert('handler')">正文第二段。<a href="javascript:alert('url')">链接</a></p>` +
    `<img src="https://cdn.example/ok.png" onerror="alert('img')" alt="图"><style>body{display:none}</style></article>`;
  const { prefetch } = makePrefetchHarness({
    workerFactory,
    articles: { 5: { id: 5, content: html, title: "安全测试", url: "https://example.test/post" } },
  });
  const entry = await prefetch.prefetchArticleReading(5);
  assert.ok(entry);
  const dumped = JSON.stringify(entry.operations);
  for (const forbidden of ["evil-script", "alert(", "onclick", "onerror", "javascript:", "display:none"]) {
    assert.equal(dumped.includes(forbidden), false, `must not leak ${forbidden}`);
  }
  assert.ok(dumped.includes("正文第一段"));
  assert.ok(dumped.includes("正文第二段"));
  const direct = pipelineOperations({ html, baseUrl: "https://example.test/post", title: "安全测试" });
  assert.deepEqual(entry.operations, direct.operations, "collect path is byte-for-byte the live parser output");
  assert.equal(entry.htmlDigest, contentDigest(html));
  assert.equal(prefetch.getPrefetchedReading(5, { revision: 0, html }).articleId, 5);
  prefetch.dispose();
});


test("invalidation or account change during the final revision read cannot write back a stale entry", async () => {
  for (const mode of ["invalidate", "account"]) {
    let release;
    let revisionCalls = 0;
    const listeners = new Map();
    const worker = {
      posted: [], terminated: 0,
      addEventListener(type, fn) { listeners.set(type, fn); },
      removeEventListener(type) { listeners.delete(type); },
      terminate() { worker.terminated += 1; },
      postMessage(data) {
        worker.posted.push(data);
        if (data.type !== "reading:collect") return;
        queueMicrotask(() => listeners.get("message")?.({
          data: { type: "reading:collected", id: data.id, operations: [{ type: "text", parent: 0, text: "x" }], metadata: {} },
        }));
      },
    };
    let account = "https://news.example|u1";
    const prefetch = createReadingPrefetch({
      createWorker: () => worker,
      getAccount: () => account,
      getRevision: () => (++revisionCalls === 2 ? new Promise((resolve) => { release = resolve; }) : Promise.resolve(1)),
      isEnabled: () => true,
    });
    const record = prefetch.prefetchArticleReading({ id: 1, content: "<p>a</p>", title: "old" });
    await until(() => typeof release === "function");
    if (mode === "invalidate") prefetch.invalidateReadingPrefetch(1);
    else account = "https://news.example|u2";
    release(1);
    assert.equal(await record, null, `${mode}: a late revision read must not resurrect the entry`);
    assert.equal(prefetch.stats().entries, 0, `${mode}: cache stays empty`);
    assert.equal(prefetch.stats().prefetched, 0);
    assert.equal(prefetch.stats().staleDrops, 1);
    prefetch.dispose();
  }
});

test("prefetch cache hits require matching title, baseUrl, shownOriginal, and a fresh TTL", async () => {
  let clock = 1000;
  const articles = { 1: { id: 1, content: "ops:2", title: "Old", url: "https://news.example/old", shownOriginal: false } };
  const { prefetch } = makePrefetchHarness({ articles, ttlMs: 100, now: () => clock });
  const first = await prefetch.prefetchArticleReading(1);
  assert.equal(first.title, "Old");
  const same = await prefetch.prefetchArticleReading(articles[1]);
  assert.equal(same, first);
  assert.equal(prefetch.stats().prefetchCacheHits, 1);

  const retitled = await prefetch.prefetchArticleReading(articles[1], { title: "New" });
  assert.equal(retitled.title, "New");
  const hit = prefetch.getPrefetchedReading(1, { revision: 0, title: "New" });
  assert.equal(hit?.title, "New");
  assert.equal(prefetch.getPrefetchedReading(1, { revision: 0, title: "Old" }), null);
  assert.equal(prefetch.stats().prefetchCacheHits, 1);

  const moved = await prefetch.prefetchArticleReading(articles[1], { title: "New", baseUrl: "https://news.example/new" });
  assert.equal(moved.baseUrl, "https://news.example/new");
  assert.equal(prefetch.getPrefetchedReading(1, { revision: 0, title: "New", baseUrl: "https://news.example/old" }), null);

  articles[1].shownOriginal = true;
  const fullText = await prefetch.prefetchArticleReading(articles[1], { title: "New", baseUrl: "https://news.example/new" });
  assert.equal(fullText.shownOriginal, true);
  assert.equal(prefetch.getPrefetchedReading(1, {
    revision: 0, title: "New", baseUrl: "https://news.example/new", shownOriginal: false,
  }), null);

  clock += 150;
  const refreshed = await prefetch.prefetchArticleReading(articles[1], { title: "New", baseUrl: "https://news.example/new" });
  assert.ok(refreshed);
  assert.equal(refreshed.shownOriginal, true);
  assert.equal(prefetch.stats().prefetchCacheHits, 1, "expired entries are re-parsed, not reused");
  prefetch.dispose();
});

test("default byte estimate counts media URLs, sources, posters, image links, and attributes", async () => {
  const bigUrl = "u".repeat(600000);
  const bigPoster = "p".repeat(300000);
  const bigHref = "h".repeat(300000);
  const workerFactory = () => {
    const listeners = new Map();
    const worker = {
      terminated: 0,
      addEventListener(type, fn) { listeners.set(type, fn); },
      removeEventListener(type) { listeners.delete(type); },
      terminate() { worker.terminated += 1; },
      postMessage(data) {
        if (data.type !== "reading:collect") return;
        queueMicrotask(() => listeners.get("message")?.({
          data: {
            type: "reading:collected",
            id: data.id,
            operations: [
              {
                type: "media", id: 2, parent: 1, kind: "video", url: bigUrl,
                sources: [{ url: bigUrl, type: "video/mp4" }],
                posterSources: [{ url: bigPoster, type: "image/jpeg" }],
              },
              { type: "imageLink", parent: 3, id: 4, href: bigHref },
              { type: "image", id: 5, parent: 1, attrs: { src: "s".repeat(100000), alt: "图" } },
            ],
            metadata: { wordCount: 1, titleInBody: false },
          },
        }));
      },
    };
    return worker;
  };
  const articles = { 1: { id: 1, content: "<p>media</p>", title: "Media" } };
  const { prefetch } = makePrefetchHarness({ workerFactory, measureBytes: undefined, maxBytes: 16 * 1024 * 1024, articles });
  const entry = await prefetch.prefetchArticleReading(1);
  assert.ok(entry);
  assert.ok(entry.bytes > 3_500_000, `media payload must dominate the estimate (got ${entry.bytes})`);
  assert.equal(prefetch.stats().bytes, entry.bytes);
  prefetch.dispose();

  const tight = makePrefetchHarness({ workerFactory, measureBytes: undefined, maxBytes: 2 * 1024 * 1024, articles });
  assert.equal(await tight.prefetch.prefetchArticleReading(1), null, "oversized media entry is refused instead of miscounted");
  assert.equal(tight.prefetch.stats().oversizeSkips, 1);
  assert.equal(tight.prefetch.stats().entries, 0);
  tight.prefetch.dispose();
});

test("cached operations replay with the same first-frame budget, pause, and completion contract", () => {
  const operations = Array.from({ length: 150 }, (_, id) => ({ id }));
  const scheduler = makeScheduler();
  const applied = [];
  let batches = 0, completed = 0, words = 0;
  let paused = false;
  const task = replayPrefetchedReading({
    operations,
    metadata: { wordCount: 42 },
  }, {
    apply: (op) => applied.push(op.id),
    onMetadata: (meta) => { words = meta.wordCount; },
    onBatch: () => { batches += 1; },
    onDone: () => { completed += 1; },
    shouldPause: () => paused,
    immediateFirstBatch: true,
  }, { schedule: scheduler.schedule, unschedule: scheduler.unschedule, now: () => 0 });

  assert.equal(words, 42);
  assert.equal(applied.length, 96, "first replay frame uses the 96-op first batch");
  assert.equal(completed, 0);
  paused = true;
  scheduler.pump(); // mounts 48 more, then pauses
  assert.equal(applied.length, 144);
  paused = false;
  task.resume();
  scheduler.drain();
  assert.equal(applied.length, 150);
  assert.equal(completed, 1);
  assert.ok(batches >= 2);
  assert.equal(task.cached, true);
});

test("cancelling a cached replay stops all remaining frames", () => {
  const scheduler = makeScheduler();
  const applied = [];
  let done = 0;
  const task = replayPrefetchedReading({
    operations: Array.from({ length: 120 }, (_, id) => ({ id })),
  }, {
    apply: (op) => applied.push(op.id),
    onDone: () => { done += 1; },
    immediateFirstBatch: true,
  }, { schedule: scheduler.schedule, unschedule: scheduler.unschedule, now: () => 0 });
  assert.equal(applied.length, 96);
  task.cancel();
  assert.equal(scheduler.drain(), 0);
  assert.equal(applied.length, 96);
  assert.equal(done, 0);
});


test("reading stats expose worker reuse counters for the release gates", () => {
  const stats = getReadingWorkerStats();
  for (const key of ["workerCreates", "workerReuses", "workerTerminations", "idleRecycles", "workerCrashes"]) {
    assert.equal(typeof stats[key], "number", `missing counter ${key}`);
  }
  const engineStats = getReadingEngineStats();
  assert.equal(typeof engineStats.reading.workerCreates, "number");
  assert.equal(typeof engineStats.prefetch.entries, "number");
  assert.equal(engineStats.workerCreates, engineStats.reading.workerCreates + engineStats.prefetch.workerCreates);
  assert.equal(typeof engineStats.cache.maxEntries, "number");
  assert.equal(engineStats.cache.maxEntries, 12);
  assert.equal(engineStats.cache.maxBytes, 2 * 1024 * 1024);
});
