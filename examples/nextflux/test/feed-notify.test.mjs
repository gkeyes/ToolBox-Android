import test from "node:test";
import assert from "node:assert/strict";
import {
  createFeedNotifier, feedNotificationId, feedNotificationText, routeForOpen, FEED_NOTIFY_KEY,
} from "../src/toolbox/feed-notify.mjs";

// A stand-in for the Miniflux server and the ToolBox host. The server holds entries; the host
// stores tool data, records posted notifications and turns a tap into a notifications.open event.
function world({ notificationsGranted: granted = true, uncached = new Set(), cachedRead = new Set(), knownTitles = true } = {}) {
  let notificationsGranted = granted;
  const entries = [];
  const failingFeeds = new Set();
  const data = new Map();
  const posted = [];
  const cancelled = [];
  const openListeners = [];
  let foreground = false;
  let systemAllowed = true;
  const denied = () => Object.assign(new Error("denied"), { code: "PERMISSION_DENIED" });
  const server = {
    add(feedId, id, title, status = "unread") { entries.push({ id, feed_id: feedId, feed: { title: `源 ${feedId}` }, title, status }); },
    read(id) { entries.find((entry) => entry.id === id).status = "read"; },
    fail(feedId) { failingFeeds.add(feedId); },
  };
  // The two Miniflux reads NextFlux makes: GET /v1/feeds/{id}/entries?order=id&direction=desc&limit=1
  // and ...&status=unread&after_entry_id={id}.
  const api = {
    async latestEntryId(feedId) {
      if (failingFeeds.has(feedId)) throw Object.assign(new Error("offline"), { code: "NETWORK_UNAVAILABLE" });
      return entries.filter((entry) => entry.feed_id === feedId).reduce((max, entry) => Math.max(max, entry.id), 0) || null;
    },
    async newUnreadEntries(feedId, after) {
      if (failingFeeds.has(feedId)) throw Object.assign(new Error("offline"), { code: "NETWORK_UNAVAILABLE" });
      const found = entries.filter((entry) => entry.feed_id === feedId && entry.status === "unread" && entry.id > after)
        .sort((a, b) => b.id - a.id);
      return { total: found.length, entries: found.slice(0, 20) };
    },
  };
  const toolbox = {
    storage: {
      async get(key) { return data.has(key) ? structuredClone(data.get(key)) : null; },
      async set(key, value) { data.set(key, structuredClone(value)); },
      async remove(key) { data.delete(key); },
    },
    notifications: {
      async post(id, title, body) {
        if (!notificationsGranted) throw denied();
        // Android's own switch: only a post sees it, cancel does not.
        if (!systemAllowed) throw Object.assign(new Error("off"), { code: "SYSTEM_PERMISSION_DENIED" });
        posted.push({ id, title, body }); },
      async cancel(id) { if (!notificationsGranted) throw denied(); cancelled.push(id); },
      onOpen(listener) { openListeners.push(listener); return () => {}; },
    },
  };
  const host = {
    tap(id) { openListeners.forEach((listener) => listener({ id, openedAt: Date.now() })); },
    setForeground(value) { foreground = value; },
    setSystemNotifications(value) { systemAllowed = value; },
    setGranted(value) { notificationsGranted = value; },
  };
  const titles = { 12: "少数派", 13: "Hacker News" };
  const notifier = createFeedNotifier({
    api, notifications: toolbox.notifications, storage: toolbox.storage,
    feedTitle: (feedId) => (knownTitles ? titles[feedId] : ""), isForeground: () => foreground,
    isCached: async (id) => (cachedRead.has(id) ? "read" : !uncached.has(id)),
  });
  return { server, api, toolbox, host, notifier, posted, data, cancelled };
}

test("the whole chain: watch a feed, background sync finds new entries, notify, tap opens the article", async () => {
  const { server, toolbox, host, notifier, posted } = world();
  server.add(12, 100, "旧文章");
  server.add(13, 150, "别的源");

  // The reader turns on notifications for 少数派; existing entries never notify.
  assert.equal(await notifier.setWatched(12, true), true);
  assert.deepEqual(await notifier.watchedFeedIds(), [12]);
  assert.deepEqual(await notifier.check(), [{ feedId: 12, outcome: "none" }]);
  assert.equal(posted.length, 0);

  // NextFlux's tap handler, as registered at start-up.
  const routes = [];
  toolbox.notifications.onOpen((event) => notifier.takeOpen(event).then((route) => route && routes.push(route)));

  // The next background sync: one new entry in the watched feed, one in an unwatched feed.
  server.add(12, 101, "  iOS 27 体验\n报告 ");
  server.add(13, 151, "不该通知");
  assert.deepEqual(await notifier.check(), [{ feedId: 12, outcome: "notified", count: 1 }]);
  assert.deepEqual(posted, [{ id: "feed-12", title: "少数派", body: "iOS 27 体验 报告" }]);

  // Nothing new: no second notification.
  assert.deepEqual(await notifier.check(), [{ feedId: 12, outcome: "none" }]);
  assert.equal(posted.length, 1);

  // The user taps it; ToolBox replays the tap to the page, which opens that entry once.
  host.tap("feed-12");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(routes, ["/feed/12/article/101"]);
  host.tap("feed-12");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(routes, ["/feed/12/article/101"], "A tap on an already handled notification opens nothing new");
});

test("several new entries make one notification that opens the feed", async () => {
  const { server, notifier, posted } = world();
  server.add(12, 100, "旧");
  await notifier.setWatched(12, true);
  for (let id = 101; id <= 105; id += 1) server.add(12, id, `第 ${id} 篇`);

  assert.deepEqual(await notifier.check(), [{ feedId: 12, outcome: "notified", count: 5 }]);
  assert.deepEqual(posted, [{ id: "feed-12", title: "少数派", body: "5 篇新文章：第 105 篇；第 104 篇；第 103 篇…" }]);
  assert.equal(await notifier.takeOpen({ id: "feed-12" }), "/feed/12");
});

test("entries read before the next sync do not notify, and the cursor only moves forward", async () => {
  const { server, notifier, posted } = world();
  server.add(12, 100, "旧");
  await notifier.setWatched(12, true);
  server.add(12, 101, "已在前台读过");
  server.read(101);
  assert.deepEqual(await notifier.check(), [{ feedId: 12, outcome: "none" }]);
  server.add(12, 102, "新的");
  await notifier.check();
  assert.deepEqual(posted.map((item) => item.body), ["新的"]);
});

test("while the reader is on screen new entries advance the cursor without a notification", async () => {
  const { server, host, notifier, posted } = world();
  server.add(12, 100, "旧");
  await notifier.setWatched(12, true);
  host.setForeground(true);
  server.add(12, 101, "前台看到");
  assert.deepEqual(await notifier.check(), [{ feedId: 12, outcome: "foreground", count: 1 }]);
  host.setForeground(false);
  assert.deepEqual(await notifier.check(), [{ feedId: 12, outcome: "none" }]);
  assert.equal(posted.length, 0);
});

test("an empty feed notifies its first entry", async () => {
  const { server, notifier, posted } = world();
  await notifier.setWatched(12, true);
  server.add(12, 1, "第一篇");
  await notifier.check();
  assert.deepEqual(posted, [{ id: "feed-12", title: "少数派", body: "第一篇" }]);
});

test("one unreachable feed does not stop the others", async () => {
  const { server, notifier, posted } = world();
  await notifier.setWatched(12, true);
  await notifier.setWatched(13, true);
  server.fail(12);
  server.add(13, 7, "照常通知");
  assert.deepEqual(await notifier.check(), [
    { feedId: 12, outcome: "failed", code: "NETWORK_UNAVAILABLE" },
    { feedId: 13, outcome: "notified", count: 1 },
  ]);
  assert.deepEqual(posted.map((item) => item.id), ["feed-13"]);
});

test("turning a feed on without the notification permission fails and saves nothing", async () => {
  const { notifier, data } = world({ notificationsGranted: false });
  await assert.rejects(notifier.setWatched(12, true), (error) => error.code === "PERMISSION_DENIED");
  assert.equal(data.has(FEED_NOTIFY_KEY), false);
});

test("a refused post keeps the entries for the next sync and the toggle reports it", async () => {
  const { server, host, notifier, posted } = world();
  await notifier.setWatched(12, true);
  host.setSystemNotifications(false);
  server.add(12, 1, "一篇");
  assert.deepEqual(await notifier.check(), [{ feedId: 12, outcome: "failed", code: "SYSTEM_PERMISSION_DENIED" }]);
  assert.equal(await notifier.setWatched(12, true), "blocked");

  host.setSystemNotifications(true);
  server.add(12, 2, "两篇");
  assert.deepEqual(await notifier.check(), [{ feedId: 12, outcome: "notified", count: 2 }]);
  assert.deepEqual(posted.map((item) => item.body), ["2 篇新文章：两篇；一篇"]);
  assert.equal(await notifier.setWatched(12, true), true);
});

test("turning a feed off forgets it and its pending tap", async () => {
  const { server, notifier } = world();
  await notifier.setWatched(12, true);
  server.add(12, 1, "一篇");
  await notifier.check();
  assert.equal(await notifier.setWatched(12, false), false);
  assert.deepEqual(await notifier.watchedFeedIds(), []);
  assert.equal(await notifier.takeOpen({ id: "feed-12" }), null);
});

test("text and route helpers", () => {
  assert.equal(feedNotificationId(12), "feed-12");
  assert.deepEqual(feedNotificationText("", [{ title: "" }]), { title: "订阅源更新", body: "无标题" });
  assert.deepEqual(feedNotificationText("A", [{ title: "x" }, { title: "y" }]), { title: "A", body: "2 篇新文章：x；y" });
  assert.equal(routeForOpen({ feedId: 3, entryIds: [9] }), "/feed/3/article/9");
  assert.equal(routeForOpen({ feedId: 3, entryIds: [9, 8] }), "/feed/3");
  // One entry listed but several announced (the rest were past the page): open the feed.
  assert.equal(routeForOpen({ feedId: 3, entryIds: [9], total: 4 }), "/feed/3");
  assert.equal(routeForOpen(null), null);
});

test("an entry the committed sync has not cached waits for the sync that caches it", async () => {
  const uncached = new Set([201]);
  const { server, notifier, posted } = world({ uncached });
  await notifier.setWatched(12, true);
  server.add(12, 200, "已缓存");
  server.add(12, 201, "同步之后才到");
  assert.deepEqual(await notifier.check(), [{ feedId: 12, outcome: "notified", count: 1 }]);
  assert.match(posted.at(-1).body, /已缓存/);
  assert.doesNotMatch(posted.at(-1).body, /同步之后才到/);
  uncached.clear();
  assert.deepEqual(await notifier.check(), [{ feedId: 12, outcome: "notified", count: 1 }]);
  assert.match(posted.at(-1).body, /同步之后才到/);
});

test("clear forgets every watch and withdraws posted notices", async () => {
  const { server, notifier, data, cancelled } = world();
  await notifier.setWatched(12, true);
  await notifier.setWatched(13, true);
  server.add(12, 300, "新");
  await notifier.check();
  cancelled.length = 0;
  await notifier.clear();
  assert.equal(data.has(FEED_NOTIFY_KEY), false);
  assert.deepEqual(await notifier.watchedFeedIds(), []);
  assert.deepEqual(cancelled.sort(), [feedNotificationId(12), feedNotificationId(13)].sort());
});

test("notification text follows the strings NextFlux passes for its language", () => {
  const strings = {
    untitledFeed: "Feed update", untitled: "Untitled", one: "1 new entry", separator: "; ",
    many: (count, titles) => `${count} new entries: ${titles}`,
  };
  assert.deepEqual(feedNotificationText("", [{ title: "A" }, { title: "" }], 2, strings),
    { title: "Feed update", body: "2 new entries: A; Untitled" });
  assert.deepEqual(feedNotificationText("HN", [], 1, strings), { title: "HN", body: "1 new entry" });
});

test("re-enabling a feed clears a tool-grant block but keeps Android's own", async () => {
  const { server, host, notifier } = world();
  await notifier.setWatched(12, true);
  host.setGranted(false);
  server.add(12, 1, "一篇");
  await notifier.check();
  host.setGranted(true);
  await notifier.setWatched(12, false);
  assert.equal(await notifier.setWatched(12, true), true);

  host.setSystemNotifications(false);
  server.add(12, 2, "两篇");
  await notifier.check();
  await notifier.setWatched(12, false);
  // cancel() can't see Android's switch, so the block stays until a post succeeds.
  assert.equal(await notifier.setWatched(12, true), "blocked");
});

test("clear removes the state even when it can't be read", async () => {
  const { toolbox, notifier, data } = world();
  await notifier.setWatched(12, true);
  const get = toolbox.storage.get;
  toolbox.storage.get = async () => { throw new Error("io"); };
  await notifier.clear();
  toolbox.storage.get = get;
  assert.equal(data.has(FEED_NOTIFY_KEY), false);
});

test("a foreground check only moves the cursor", async () => {
  const { server, notifier, posted } = world();
  await notifier.setWatched(12, true);
  server.add(12, 1, "一篇");
  assert.deepEqual(await notifier.check({ foreground: true }), [{ feedId: 12, outcome: "foreground", count: 1 }]);
  assert.deepEqual(await notifier.check(), [{ feedId: 12, outcome: "none" }]);
  assert.equal(posted.length, 0);
});

test("a failed storage read aborts the check and keeps the watches", async () => {
  const { toolbox, notifier, data } = world();
  await notifier.setWatched(12, true);
  const saved = structuredClone(data.get(FEED_NOTIFY_KEY));
  const get = toolbox.storage.get;
  toolbox.storage.get = async () => { throw Object.assign(new Error("io"), { code: "IO" }); };
  await assert.rejects(notifier.check(), (error) => error.code === "IO");
  toolbox.storage.get = get;
  assert.deepEqual(data.get(FEED_NOTIFY_KEY), saved);
  assert.deepEqual(await notifier.watchedFeedIds(), [12]);
});

test("a feed missing from the committed catalog stops being watched", async () => {
  const { notifier, cancelled } = world();
  await notifier.setWatched(12, true);
  await notifier.setWatched(13, true);
  cancelled.length = 0;
  const results = await notifier.check({ knownFeedIds: new Set([12]) });
  assert.deepEqual(results.find((result) => result.feedId === 13), { feedId: 13, outcome: "removed" });
  assert.deepEqual(await notifier.watchedFeedIds(), [12]);
  assert.deepEqual(cancelled, [feedNotificationId(13)]);
  // An unreadable catalog prunes nothing; an empty one means every feed is gone.
  await notifier.check({ knownFeedIds: null });
  assert.deepEqual(await notifier.watchedFeedIds(), [12]);
  await notifier.check({ knownFeedIds: new Set() });
  assert.deepEqual(await notifier.watchedFeedIds(), []);
});

test("older entries the sync has not cached yet still notify once cached", async () => {
  const uncached = new Set([300, 301]);
  const { server, notifier, posted } = world({ uncached });
  await notifier.setWatched(12, true);
  server.add(12, 300, "旧一");
  server.add(12, 301, "旧二");
  server.add(12, 302, "最新");
  assert.deepEqual(await notifier.check({ syncId: "a" }), [{ feedId: 12, outcome: "notified", count: 1 }]);
  assert.match(posted.at(-1).body, /^最新$/);
  uncached.clear();
  assert.deepEqual(await notifier.check({ syncId: "b" }), [{ feedId: 12, outcome: "notified", count: 2 }]);
  assert.match(posted.at(-1).body, /旧二.*旧一/);
});

test("entries that never reach the cache are dropped after a few syncs and never block newer ones", async () => {
  const uncached = new Set([400, 401]);
  const { server, notifier, posted } = world({ uncached });
  await notifier.setWatched(12, true);
  server.add(12, 400, "进不了一");
  server.add(12, 401, "进不了二");
  server.add(12, 402, "新");
  assert.deepEqual(await notifier.check({ syncId: "a" }), [{ feedId: 12, outcome: "notified", count: 1 }]);
  // The same sync checked twice (two callers of one forceSync) does not age the pending ones.
  await notifier.check({ syncId: "a" });
  await notifier.check({ syncId: "b" });
  await notifier.check({ syncId: "c" });
  server.add(12, 403, "更新");
  assert.deepEqual(await notifier.check({ syncId: "d" }), [{ feedId: 12, outcome: "notified", count: 1 }]);
  assert.match(posted.at(-1).body, /^更新$/);
  uncached.clear();
  assert.deepEqual(await notifier.check({ syncId: "e" }), [{ feedId: 12, outcome: "none" }]);
});

test("a pending entry read in another client before it is cached does not notify", async () => {
  const uncached = new Set([600]);
  const cachedRead = new Set();
  const { server, notifier, posted } = world({ uncached, cachedRead });
  await notifier.setWatched(12, true);
  server.add(12, 600, "别处已读");
  server.add(12, 601, "新");
  await notifier.check({ syncId: "a" });
  const before = posted.length;
  uncached.clear();
  cachedRead.add(600);
  assert.deepEqual(await notifier.check({ syncId: "b" }), [{ feedId: 12, outcome: "none" }]);
  assert.equal(posted.length, before);
});

test("a notice made only of pending entries keeps the feed name from the server", async () => {
  const uncached = new Set([700]);
  const { server, notifier, posted } = world({ uncached, knownTitles: false });
  await notifier.setWatched(12, true);
  server.add(12, 700, "后到");
  assert.deepEqual(await notifier.check({ syncId: "a" }), [{ feedId: 12, outcome: "none" }]);
  uncached.clear();
  await notifier.check({ syncId: "b" });
  assert.equal(posted.at(-1).title, "源 12");
});

test("entries beyond the first page still count when that page was all uncached", async () => {
  const uncached = new Set();
  const { server, notifier, posted } = world({ uncached });
  await notifier.setWatched(12, true);
  for (let id = 801; id <= 825; id += 1) { server.add(12, id, `第${id}`); if (id > 805) uncached.add(id); }
  assert.deepEqual(await notifier.check({ syncId: "a" }), [{ feedId: 12, outcome: "none" }]);
  uncached.clear();
  assert.deepEqual(await notifier.check({ syncId: "b" }), [{ feedId: 12, outcome: "notified", count: 25 }]);
  assert.match(posted.at(-1).body, /^25 /);
});

test("entries beyond the first page read elsewhere meanwhile drop out of the carried count", async () => {
  const uncached = new Set();
  const { server, notifier } = world({ uncached });
  await notifier.setWatched(12, true);
  for (let id = 801; id <= 825; id += 1) { server.add(12, id, `第${id}`); if (id > 805) uncached.add(id); }
  await notifier.check({ syncId: "a" });
  server.read(801);
  server.read(802);
  uncached.clear();
  assert.deepEqual(await notifier.check({ syncId: "b" }), [{ feedId: 12, outcome: "notified", count: 23 }]);
});

test("a foreground sync suppresses cached entries above an uncached gap", async () => {
  const uncached = new Set([500]);
  const { server, notifier, posted } = world({ uncached });
  await notifier.setWatched(12, true);
  server.add(12, 500, "缺");
  server.add(12, 501, "前台看过");
  assert.deepEqual(await notifier.check({ foreground: true, syncId: "a" }), [{ feedId: 12, outcome: "foreground", count: 1 }]);
  uncached.clear();
  assert.deepEqual(await notifier.check({ syncId: "b" }), [{ feedId: 12, outcome: "notified", count: 1 }]);
  assert.match(posted.at(-1).body, /^缺$/);
});

// recheck-137 mutation gaps: each test below fails on a specific wrong variant of the pending logic.
test("checking one sync twice does not age a pending entry", async () => {
  const uncached = new Set([910]);
  const { server, notifier, posted } = world({ uncached });
  await notifier.setWatched(12, true);
  server.add(12, 910, "排队");
  await notifier.check({ syncId: "a" });
  await notifier.check({ syncId: "a" });
  await notifier.check({ syncId: "b" });
  uncached.clear();
  // Aging on every check would have dropped it at b.
  assert.deepEqual(await notifier.check({ syncId: "c" }), [{ feedId: 12, outcome: "notified", count: 1 }]);
  assert.match(posted.at(-1).body, /^排队$/);
});

test("a pending entry survives one later uncached sync", async () => {
  const uncached = new Set([920]);
  const { server, notifier } = world({ uncached });
  await notifier.setWatched(12, true);
  server.add(12, 920, "晚到");
  await notifier.check({ syncId: "a" });
  await notifier.check({ syncId: "b" });
  uncached.clear();
  assert.deepEqual(await notifier.check({ syncId: "c" }), [{ feedId: 12, outcome: "notified", count: 1 }]);
});

test("a pending entry is dropped when its second later sync still finds it uncached", async () => {
  const uncached = new Set([930]);
  const { server, notifier, posted } = world({ uncached });
  await notifier.setWatched(12, true);
  server.add(12, 930, "进不来");
  await notifier.check({ syncId: "a" });
  await notifier.check({ syncId: "b" });
  await notifier.check({ syncId: "c" });
  uncached.clear();
  assert.deepEqual(await notifier.check({ syncId: "d" }), [{ feedId: 12, outcome: "none" }]);
  assert.equal(posted.length, 0);
});

test("a new entry the sync cached as already read does not notify", async () => {
  const { server, notifier, posted } = world({ cachedRead: new Set([940]) });
  await notifier.setWatched(12, true);
  server.add(12, 940, "本地已读");
  assert.deepEqual(await notifier.check({ syncId: "a" }), [{ feedId: 12, outcome: "none" }]);
  assert.equal(posted.length, 0);
});

test("a notice with cached entries still counts the ones beyond the first page", async () => {
  const { server, notifier } = world();
  await notifier.setWatched(12, true);
  for (let id = 951; id <= 975; id += 1) server.add(12, id, `第${id}`);
  assert.deepEqual(await notifier.check({ syncId: "a" }), [{ feedId: 12, outcome: "notified", count: 25 }]);
});

test("the carried count is cleared once a notice includes it", async () => {
  const uncached = new Set();
  const { server, notifier } = world({ uncached });
  await notifier.setWatched(12, true);
  for (let id = 981; id <= 1005; id += 1) { server.add(12, id, `第${id}`); if (id > 985) uncached.add(id); }
  await notifier.check({ syncId: "a" });
  uncached.clear();
  assert.deepEqual(await notifier.check({ syncId: "b" }), [{ feedId: 12, outcome: "notified", count: 25 }]);
  server.add(12, 1006, "下一篇");
  assert.deepEqual(await notifier.check({ syncId: "c" }), [{ feedId: 12, outcome: "notified", count: 1 }]);
});

test("empty watches skip catalog reads and unchanged cursors skip native writes", async () => {
  const { notifier, server, toolbox, posted } = world();
  let reads = 0, writes = 0;
  const options = { loadKnownFeedIds: async () => { reads++; return new Set([12]); } };
  const save = toolbox.storage.set;
  toolbox.storage.set = async (...args) => { writes++; await save(...args); };
  await notifier.check(options);
  assert.deepEqual([reads, writes], [0, 0]);
  await notifier.setWatched(12, true);
  for (let syncId = 1; syncId <= 8; syncId++) await notifier.check({ ...options, syncId });
  assert.deepEqual([reads, writes], [8, 1]);
  server.add(12, 1, "新文章");
  await notifier.check({ ...options, syncId: 9 });
  assert.equal(writes, 2);
  assert.equal(posted.length, 1);
});

test("a committed feed head skips covered watches only and preserves pending retries", async () => {
  const uncached = new Set([101]);
  const { server, notifier, posted } = world({ uncached });
  for (const id of [12, 13, 14]) {
    server.add(id, 100, "基线");
    await notifier.setWatched(id, true);
  }
  server.fail(12);
  server.fail(14);
  server.add(13, 101, "新消息");
  const options = { latestEntryIdForFeed: id => ({12: 100, 13: 101})[id] };
  assert.deepEqual(await notifier.check({ ...options, syncId: 1 }), [
    { feedId: 12, outcome: "none" }, { feedId: 13, outcome: "none" },
    { feedId: 14, outcome: "failed", code: "NETWORK_UNAVAILABLE" },
  ]);
  uncached.clear();
  await notifier.check({ ...options, syncId: 2 });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].body, "新消息");
});

test("a stopped session cannot post or consume an entry while the feed request is pending", async () => {
  const { server, api, notifier, posted } = world();
  server.add(12, 100, "旧文章");
  await notifier.setWatched(12, true);
  server.add(12, 101, "新文章");
  const original = api.newUnreadEntries.bind(api);
  let live = true;
  api.newUnreadEntries = async (...args) => {
    const result = await original(...args);
    live = false;
    return result;
  };
  await notifier.check({ stillCurrent: () => live });
  assert.deepEqual(posted, []);
  await notifier.check();
  assert.equal(posted.length, 1);
});
