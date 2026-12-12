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
