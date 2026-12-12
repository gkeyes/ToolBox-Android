// Exercise production stores with in-memory storage, clocks and network boundaries.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const project = createRequire(resolve(root, 'package.json'));
const { build } = createRequire(project.resolve('vite'))('esbuild');
let serial = 0;
async function isolate(source, filter, stubs) {
  const key = '__nextFluxTest' + (++serial);
  globalThis[key] = stubs;
  try {
    const result = await build({
      stdin: { contents: source, resolveDir: resolve(root, 'src') },
      bundle: true, write: false, format: 'esm', platform: 'node',
      plugins: [{
        name: 'isolated-test-dependencies',
        setup(builder) {
          builder.onResolve({filter}, args => ({path:args.path, namespace:'mock'}));
          builder.onLoad({filter:/.*/, namespace:'mock'}, () => ({
            contents:'module.exports=globalThis.' + key, loader:'js'
          }));
        },
      }],
    });
    const body = Buffer.from(result.outputFiles[0].text).toString('base64');
    return await import('data:text/javascript;base64,' + body);
  } finally {
    delete globalThis[key];
  }
}

async function rangeScenario(nextIds, betweenBatches = false) {
  const writes = [];
  const captured = new Error('在网络边界截获模拟请求');
  const reader = await isolate(
    'export {runAccountOperation, isOnline} from "./stores/syncStore.js";' +
    'export {filteredArticles, markAboveAsRead, resetArticleQuery} from "./stores/articlesStore.js";',
    /settingsStore\.js$|authStore\.js$|aiStore\.js$|feedsStore\.js$|storage\.js$|^sonner$|miniflux\.js$|foreground\.js$|feed-notifications\.js$/,
    {
      authState: {get: () => ({userId:7})},
      settingsState: {get: () => ({})},
      duplicateView: () => ({}),
      feeds: {get: () => []},
      unreadCounts: {get: () => ({}), set() {}},
      starredCounts: {get: () => ({}), set() {}},
      patchArticleState: async patches => {
        writes[0].committed = patches.length;
        return {articles: patches, counts: {}, revision: 2};
      },
      getArticleIds: async ({ids}) => ids,
      updateEntriesStatus: async (ids, status) => {
        writes.push({ ids:[...ids], status });
        if (betweenBatches) {
          reader.resetArticleQuery();
          return;
        }
        throw captured;
      },
    }
  );
  reader.isOnline.set(true);
  const rows = ids => ids.map(id => ({id, status:'unread'}));
  const gate = Promise.withResolvers();
  const busy = reader.runAccountOperation(() => gate.promise);
  reader.filteredArticles.set(rows(betweenBatches ? Array.from({length:257}, (_, i) => i + 1) : [1, 2, 3]));
  const pending = reader.markAboveAsRead(betweenBatches ? 257 : 2).catch(error => {
    if (betweenBatches) {
      assert.equal(error.code, "CANCELLED");
      writes[0].marked = error.markedCount;
    }
    if (error !== captured && !['CANCELLED','STALE_QUERY'].includes(error.code)) throw error;
  });
  if (nextIds) {
    reader.resetArticleQuery();
    reader.filteredArticles.set(rows(nextIds));
  }
  gate.resolve();
  await busy;
  await pending;
  return writes;
}

test('对照组 · 保持同一列表，沿用包含本篇的规则', async () => {
  assert.deepEqual(await rangeScenario(null), [{ids:[1,2], status:'read'}]);
});
test('查询已切换 · 相同目标出现在新列表时不应提交旧动作', async () => {
  assert.deepEqual(await rangeScenario([9,2,10]), []);
});
test('查询已切换 · 目标消失时不提交', async () => {
  assert.deepEqual(await rangeScenario([8,6,7]), []);
});

async function backgroundScenario(action) {
  const saved = new Map();
  const gate = Promise.withResolvers();
  let foreground, intervalChanged, alive = true, armed = false, checks = 0;
  let interval = "30";
  const timers = [];
  const timerStarted = Promise.withResolvers();
  const previous = globalThis.window;
  globalThis.window = {ToolBox:{
    storage:{get:async k => saved.get(k), set:async (k,v) => saved.set(k,v)},
    background:{
      listSessions:async () => [], start:async () => ({sessionId:'fixture'}),
      setTimer:async (_key, value) => {
        timers.push(value);
        if (value === 300000) { timerStarted.resolve(); await gate.promise; }
      }, cancelTimer:async () => {}, stop:async () => {},
      status:async () => alive ? {sessionId:'fixture'} : null,
      onTimer:() => {}, onRestore:() => {},
    },
  }};
  try {
    const api = await isolate(
      'export * from "./toolbox/background.js"; export {nativeTimerEffective} from "./toolbox/background-state.js";',
      /settingsStore\.js$|syncStore\.js$|foreground\.js$|feed-notifications\.js$|^sonner$/,
      {
        settingsState:{get:() => ({syncInterval:interval}), listen:fn => {intervalChanged = fn;}},
        runtimeClosing:{get:() => false},
        runtimeForeground:{listen:fn => {foreground=fn;}},
        claimAutoSync:() => armed ? gate.promise : null,
        notificationOptionsForSync:() => ({}),
        checkWatchedFeeds:async () => {checks++;},
        toast:{error:() => {}},
      }
    );
    await api.initializeBackground();
    armed = action === "initial";
    await api.startContinuousSync();
    assert.equal(api.nativeTimerEffective.get(), true);
    if (action === "interval") {
      intervalChanged({syncInterval:interval = "5"});
      await timerStarted.promise;
      intervalChanged({syncInterval:interval = "15"});
      gate.reject(new Error("stale timer"));
      await api.flushBackgroundWork();
      return [timers, api.nativeTimerEffective.get(), api.backgroundSyncHealth.get().state];
    } else if (action === "initial") {
      assert.equal(api.backgroundSyncHealth.get().state, "syncing");
      await api.stopContinuousSync();
      gate.resolve({outcome: "committed"});
    } else if (action === 'lost') {
      alive = false;
      foreground(true);
    } else {
      armed = true;
      const pending = api.runBackgroundSync('timer');
      assert.equal(api.backgroundSyncHealth.get().state, 'syncing');
      await api.stopContinuousSync();
      assert.equal(api.backgroundSyncHealth.get().state, 'stopped');
      if (action === 'success') gate.resolve({outcome:'committed'});
      else gate.reject(new Error('模拟延迟失败'));
      await pending;
    }
    await api.flushBackgroundWork();
    const health = api.backgroundSyncHealth.get();
    return {
      requested: api.continuousSync.get(),
      persisted: saved.get('nextflux.background-sync.v1')?.enabled,
      timer: api.nativeTimerEffective.get(),
      state: health.state, enabled: health.enabled,
      scheduled: health.nextRunAt != null, notificationChecks: checks,
    };
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
}

test('原生会话已消失 · 保留开关意图，不能继续报运行中', async () => {
  const result = await backgroundScenario('lost');
  assert.equal(result.requested, true);
  assert.equal(result.timer, false);
  assert.notEqual(result.state, 'running', JSON.stringify(result));
});
for (const action of ['success','failure']) {
  test('已经关闭同步 · 迟到的' + (action === 'success' ? '成功' : '失败') + '不能覆盖停用状态', async () => {
    assert.deepEqual(await backgroundScenario(action), {
      requested:false, persisted:false, timer:false, state:'stopped',
      enabled:false, scheduled:false, notificationChecks:0,
    });
  });
}

test("后台首次网络请求尚未返回时，开关仍允许立即关闭", { timeout: 3000 }, async () => {
  const result = await backgroundScenario("initial");
  assert.equal(result.state, "stopped");
  assert.equal(result.notificationChecks, 0);
});

test("首批服务器确认后切换列表，应提交本地状态并停止剩余一篇", async () => {
  const writes = await rangeScenario(null, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].ids.length, 256);
  assert.equal(writes[0].committed, 256);
  assert.equal(writes[0].marked, 256);
});

test("旧间隔失败不覆盖最后选择的 15 分钟", { timeout: 3000 }, async () => {
  assert.deepEqual(await backgroundScenario("interval"), [[1800000, 300000, 900000], true, "running"]);
});

// Exercise the production session queue and actual timer callbacks, with a fake
// wall clock. No OS timers or network requests are needed.
async function activityFixture(t) {
  const previous = globalThis.window;
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  const clock = { now: Date.UTC(2026, 1, 1) };
  t.mock.method(Date, "now", () => clock.now);
  const calls = [], timers = [], saved = new Map();
  const task = { claim: () => null, minutes: "5", report: async () => {} };
  let tick, settingsChanged;
  const host = {
    listSessions: async () => [], start: async () => ({ sessionId: "reader" }), stop: async () => {},
    status: async () => ({ sessionId: "reader" }),
    setTimer: async (_key, interval) => { timers.push(interval); },
    cancelTimer: async () => {}, onTimer: fn => { tick = fn; }, onRestore: () => {},
    updateActivity: async request => { calls.push(request); await task.report(request); },
  };
  globalThis.window = { ToolBox: {
    background: host, storage: { get: async k => saved.get(k), set: async (k, value) => saved.set(k, value) },
  } };
  const app = await isolate(
    'export * from "./toolbox/background.js";',
    /settingsStore\.js$|syncStore\.js$|foreground\.js$|feed-notifications\.js$|^sonner$/,
    {
      settingsState: { get: () => ({ syncInterval: task.minutes }), listen: fn => { settingsChanged = fn; } },
      runtimeClosing: { get: () => false }, runtimeForeground: { listen: () => {} },
      claimAutoSync: () => task.claim(),
      notificationOptionsForSync: () => ({}),
      checkWatchedFeeds: async () => { throw new Error("independent notification error"); },
      toast: { error() {} },
    }
  );
  await app.initializeBackground();
  await app.startContinuousSync();
  await app.flushBackgroundWork();
  const fire = (firedAt = clock.now) => tick({ key: "nextflux.sync", firedAt });
  const change = minutes => settingsChanged({ syncInterval: task.minutes = minutes });
  return { app, host, clock, task, calls, timers, saved, fire, change };
}

test("任务中心只报告已提交同步，使用真实完成时间与原生触发时间", async t => {
  const { app, task, calls, clock, fire, timers } = await activityFixture(t);
  assert.deepEqual(calls, []);
  assert.deepEqual(timers, [300000]);
  const firedAt = clock.now + 320000;
  clock.now = firedAt + 24000;
  const committedAt = clock.now - 150;
  task.claim = async () => ({
    outcome: "committed", syncedAt: new Date(firedAt).toISOString(),
    committedAt: new Date(committedAt).toISOString(), newEntryCount: 4, unreadCount: 13,
  });
  fire(firedAt);
  await app.flushBackgroundWork();
  assert.equal(calls.length, 1);
  const [result] = calls;
  assert.equal(result.sessionId, "reader");
  assert.equal(result.outcome, "success");
  assert.equal(result.updatedAt, committedAt);
  assert.match(result.text, /新增 4 条/);
  assert.equal(result.detail, "未读 13 条");
  assert.equal(result.nextRunAt, firedAt + 300000);
  assert.equal(app.backgroundSyncHealth.get().nextRunAt, result.nextRunAt);
});

test("任务中心失败消息和持久记录不包含原始异常，长同步不会推迟下次估计", async t => {
  const { app, task, calls, clock, saved } = await activityFixture(t);
  const startedAt = clock.now;
  task.claim = async () => {
    clock.now += 321000;
    throw Object.assign(new Error("private-fixture-url private-article"), { code: "NETWORK_TIMEOUT" });
  };
  assert.equal(await app.runBackgroundSync("timer"), false);
  await app.flushBackgroundWork();
  assert.equal(calls[0].outcome, "failure");
  assert.equal(calls[0].updatedAt, clock.now);
  assert.equal(calls[0].nextRunAt, startedAt + 600000);
  assert.match(calls[0].detail, /超时/);
  assert.doesNotMatch(JSON.stringify([calls, ...saved]), /private-/);
});

test("旧宿主仅因 INVALID_REQUEST 退回四字段，后续不再发送扩展字段", async t => {
  const { app, task, calls } = await activityFixture(t);
  task.claim = async () => ({ outcome: "committed" });
  task.report = async request => {
    if (request.outcome) throw Object.assign(new Error("Old host"), { code: "INVALID_REQUEST" });
  };
  assert.equal(await app.runBackgroundSync("timer"), true);
  task.claim = async () => { throw new Error("private-message"); };
  await app.runBackgroundSync("timer");
  assert.equal(calls.length, 3);
  const { outcome, nextRunAt, ...legacy } = calls[0];
  assert.equal(outcome, "success");
  assert.ok(nextRunAt > Date.now());
  assert.deepEqual(calls[1], legacy);
  assert.deepEqual(Object.keys(calls[2]).sort(), ["detail", "sessionId", "text", "updatedAt"]);
  assert.doesNotMatch(calls[2].detail, /private-message/);
});

test("上报失败不伪造同步失败，取消、让位、未提交和关闭后不补报", async t => {
  const { app, task, calls } = await activityFixture(t);
  task.claim = async () => ({ outcome: "committed" });
  task.report = async () => { throw Object.assign(new Error(), { code: "PERMISSION_DENIED" }); };
  assert.equal(await app.runBackgroundSync("timer"), true);
  assert.equal(calls.length, 1);
  assert.equal(app.backgroundSyncHealth.get().state, "running");
  for (const code of ["ACCOUNT_CHANGED", "CANCELLED", "SYNC_PREEMPTED", "SESSION_ENDED"]) {
    task.claim = async () => { throw Object.assign(new Error(), { code }); };
    await app.runBackgroundSync("timer");
  }
  task.claim = async () => ({ outcome: "skipped" });
  await app.runBackgroundSync("timer");
  assert.equal(calls.length, 1);

  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  task.claim = async () => ({ outcome: "committed" });
  task.report = async () => { started.resolve(); return gate.promise; };
  const pending = app.runBackgroundSync("timer");
  await started.promise;
  await app.stopContinuousSync();
  gate.reject(Object.assign(new Error(), { code: "INVALID_REQUEST" }));
  await pending;
  assert.equal(calls.length, 2);
  assert.equal(app.backgroundSyncHealth.get().nextRunAt, null);
});

test("间隔切换忽略旧回调，注册成功后按新定时器估计，不重复注册", async t => {
  const { app, task, clock, calls, host, change, timers, fire } = await activityFixture(t);
  const old = clock.now;
  const check = Promise.withResolvers();
  host.status = () => check.promise;
  task.claim = async () => ({ outcome: "committed" });
  fire();
  clock.now += 20000;
  change("15");
  check.resolve({ sessionId: "reader" });
  await app.flushBackgroundWork();
  assert.deepEqual(calls, []);
  const target = clock.now + 900000;
  assert.equal(app.backgroundSyncHealth.get().nextRunAt, target);
  fire(old);
  change("15");
  await app.flushBackgroundWork();
  assert.deepEqual(calls, []);
  assert.deepEqual(timers, [300000, 900000]);
  clock.now += 60000;
  await app.runBackgroundSync("timer");
  assert.equal(calls[0].nextRunAt, target);
});

test("调整间隔或错过原生触发只修正预计时间，不重复计入上次成功", async t => {
  const { app, task, clock, calls, change, fire } = await activityFixture(t);
  task.claim = async () => ({ outcome: "committed", newEntryCount: 8 });
  await app.runBackgroundSync("timer");
  const { outcome, nextRunAt, ...summary } = calls[0];
  assert.equal(outcome, "success");
  assert.equal(nextRunAt, clock.now + 300000);
  clock.now += 42000;
  change("30");
  await app.flushBackgroundWork();
  assert.deepEqual(calls[1], { ...summary, nextRunAt: clock.now + 1800000 });
  task.claim = () => null;
  clock.now += 1801000;
  fire();
  await app.flushBackgroundWork();
  assert.deepEqual(calls[2], { ...summary, nextRunAt: clock.now + 1800000 });
  assert.equal(calls.filter(item => item.outcome).length, 1);
  assert.equal(app.backgroundSyncHealth.get().lastSuccessAt, summary.updatedAt);
});
