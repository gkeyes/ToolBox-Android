import { toast } from "sonner";
import { atom } from "nanostores";
import minifluxAPI from "../api/miniflux.js";
import {
  getLastSyncTime, prepareArticleSync, stageArticleSync, prepareArticleSyncCommit, commitArticleSync,
  abortArticleSync, invalidateArticleReads, addCategory, updateCategory,
  deleteCategory as removeStoredCategory,
  deleteFeedWithArticles, getFeedIcon, setFeedIcon, addFeeds,
} from "../db/storage.js";
import { settingsState } from "./settingsStore.js";
import { authState } from "./authStore.js";
import { runPrioritizedArticleSync } from "../toolbox/sync-priority.mjs";
import { runtimeForeground } from "../toolbox/foreground.js";
import { nativeTimerEffective } from "../toolbox/background-state.js";
import { createAutoSyncDeadline } from "../toolbox/auto-sync-deadline.mjs";
import { backgroundIntervalMs } from "../toolbox/background-policy.mjs";
import { normalizeRecentCacheLimit } from "../toolbox/recent-cache.mjs";

export const isOnline = atom(navigator.onLine);
export const isSyncing = atom(false);
export const syncProgress = atom("");
export const lastSync = atom(null);
// Only a complete, committed sync publishes this event. Counts alone cannot
// distinguish new arrivals from state changes or a larger recent-cache window.
export const syncCommitted = atom(null);
export const error = atom(null);
let syncInterval = null;
let autoSyncActive = false;
let stopForegroundListener = null;
let stopNativeListener = null;
const autoDeadline = createAutoSyncDeadline();
let accountEpoch = 0;
const pendingManual = [];
const pendingAutomatic = [];
const accountInvalidators = new Set();
const recoveries = [];
let activeOperation = null;
let pumpScheduled = false;
let iconQueue = Promise.resolve();
let currentSync = null;
let currentSyncMode = null;
let backgroundPreemptRequested = false;
let syncRetryAt = 0;

function cancellation() {
  const failure = new Error("登录状态已改变，此次操作已停止。");
  failure.code = "ACCOUNT_CHANGED";
  return failure;
}

function accountCheck(epoch, requireOnline = true, networkPriority = "foreground") {
  const check = (needsNetwork = requireOnline) => {
    if (epoch !== accountEpoch || !authState.get().userId) throw cancellation();
    if (needsNetwork && (!isOnline.get() || navigator.onLine === false)) throw new Error("当前离线，请联网后重试；操作尚未执行。");
  };
  check.networkPriority = networkPriority;
  return check;
}

function syncPreempted() {
  const failure = new Error("后台同步已让位给前台操作。");
  failure.code = "SYNC_PREEMPTED";
  return failure;
}

export function requestForegroundPriority() {
  if (currentSync && currentSyncMode === "background") backgroundPreemptRequested = true;
}

export function onAccountInvalidated(listener) {
  accountInvalidators.add(listener);
  return () => accountInvalidators.delete(listener);
}

// A server acknowledgement is retained until its local durable patch succeeds.
// Following actions, including the final sync commit, first drain this barrier.
export function registerAccountRecovery(recovery) {
  recoveries.push({ epoch: accountEpoch, recovery });
}

function pumpAccountQueue() {
  if (activeOperation || pumpScheduled) return;
  pumpScheduled = true;
  queueMicrotask(() => {
    pumpScheduled = false;
    const item = pendingManual.shift() ?? pendingAutomatic.shift();
    if (!item) return;
    const check = accountCheck(item.epoch, item.requireOnline, item.priority === "auto" ? "background" : "foreground");
    const operation = (async () => {
      check(false);
      while (recoveries.length) {
        const pending = recoveries[0];
        if (pending.epoch !== accountEpoch) { recoveries.shift(); continue; }
        await pending.recovery(accountCheck(pending.epoch, false));
        check(false);
        if (recoveries[0] === pending) recoveries.shift();
      }
      check();
      return item.task(check);
    })();
    activeOperation = operation;
    operation.then(item.resolve, item.reject).finally(() => {
      if (activeOperation === operation) activeOperation = null;
      pumpAccountQueue();
    });
  });
}

// A check bound to the current account epoch for work done outside the account
// queue (for example a slow page fetch); call it right before committing.
export function currentAccountCheck(requireOnline = true) {
  return accountCheck(accountEpoch, requireOnline);
}

// Automatic batches yield to pending manual intent; an already dispatched
// operation keeps ownership through server acknowledgement and local commit.
export function runAccountOperation(task, { requireOnline = true, priority = "manual" } = {}) {
  const operation = new Promise((resolve, reject) => {
    const queue = priority === "auto" ? pendingAutomatic : pendingManual;
    queue.push({ task, requireOnline, priority, epoch: accountEpoch, resolve, reject });
  });
  pumpAccountQueue();
  return operation;
}

export function cancelAccountOperations() {
  accountEpoch += 1;
  syncRetryAt = 0;
  autoDeadline.reset();
  for (const listener of accountInvalidators) listener();
  recoveries.length = 0;
  for (const item of [...pendingManual.splice(0), ...pendingAutomatic.splice(0)]) item.reject(cancellation());
  invalidateArticleReads();
  stopAutoSync();
  return Promise.allSettled([activeOperation, iconQueue, currentSync]);
}

// Catalog and server-wide scope mutations exclude a complete sync. Waiting is outside the
// account writer, so they cannot block the sync's final commit behind themselves.
export function runAccountScopeOperation(task) {
  const check = accountCheck(accountEpoch);
  return (async () => {
    requestForegroundPriority();
    while (currentSync) { await currentSync.catch(() => {}); check(false); }
    check();
    return runAccountOperation(task);
  })();
}

export function createCachedCategory(title) {
  return runAccountScopeOperation(async (check) => {
    const created = await minifluxAPI.createCategory(title);
    check(false);
    const category = { id: created.id, title: created.title };
    await addCategory(category);
    check(false);
    const { categories } = await import("./feedsStore.js");
    check(false);
    categories.set([...categories.get().filter((value) => value.id !== category.id), category]);
    return category;
  });
}

export function renameCachedCategory(categoryId, title) {
  return runAccountScopeOperation(async (check) => {
    await minifluxAPI.updateCategory(categoryId, title);
    check(false);
    await updateCategory(Number(categoryId), title);
    check(false);
    const { categories } = await import("./feedsStore.js");
    check(false);
    categories.set(categories.get().map((value) => value.id === Number(categoryId) ? { ...value, title } : value));
  });
}

// Server-side category deletion cascades to its feeds and entries; purge the
// same feeds from the local cache and counts so nothing stale remains.
export function removeCachedCategory(categoryId) {
  return runAccountScopeOperation(async (check) => {
    const id = Number(categoryId);
    await minifluxAPI.deleteCategory(categoryId);
    check(false);
    const { feeds, categories, unreadCounts, starredCounts } = await import("./feedsStore.js");
    check(false);
    const doomed = feeds.get().filter((feed) => Number(feed.categoryId ?? feed.category_id) === id);
    for (const feed of doomed) {
      await deleteFeedWithArticles(feed.id).catch(() => {});
      check(false);
    }
    await removeStoredCategory(id);
    check(false);
    feeds.set(feeds.get().filter((feed) => !doomed.some((doomedFeed) => doomedFeed.id === feed.id)));
    categories.set(categories.get().filter((category) => Number(category.id) !== id));
    const unread = { ...unreadCounts.get() };
    const starred = { ...starredCounts.get() };
    for (const feed of doomed) {
      delete unread[feed.id];
      delete starred[feed.id];
    }
    unreadCounts.set(unread);
    starredCounts.set(starred);
  });
}

export function removeCachedFeed(feedId) {
  return runAccountScopeOperation(async (check) => {
    await minifluxAPI.deleteFeed(feedId);
    check(false);
    const id = Number(feedId);
    await deleteFeedWithArticles(id);
    check(false);
    const { feeds, unreadCounts, starredCounts } = await import("./feedsStore.js");
    check(false);
    feeds.set(feeds.get().filter((feed) => feed.id !== id));
    unreadCounts.set({ ...unreadCounts.get(), [id]: 0 });
    starredCounts.set({ ...starredCounts.get(), [id]: 0 });
    const { forgetFeedNotification } = await import("../toolbox/feed-notifications.js");
    await forgetFeedNotification(id).catch(() => {});
  });
}

export function loadAccountFeedIcon(feedId) {
  const epoch = accountEpoch;
  // Only an active icon joins the account queue. Optional queued icons yield
  // to a refresh, while logout still drains and invalidates all of them.
  const operation = iconQueue.then(async () => {
    if (epoch !== accountEpoch) throw cancellation();
    if (currentSync) await currentSync.catch(() => {});
    if (epoch !== accountEpoch) throw cancellation();
    return runAccountOperation(async (check) => {
      let icon = await getFeedIcon(feedId);
      check(false);
      if ((!icon || Date.now() - Date.parse(icon.updated_at) > 7 * 86400000) &&
          isOnline.get() && navigator.onLine !== false) {
        check(true);
        const fetched = await minifluxAPI.getIconByFeedId(feedId);
        check(false);
        if (fetched) {
          await setFeedIcon({ feedId, mime_type: fetched.mime_type, data: fetched.data });
          check(false);
          icon = fetched;
        }
      }
      return icon;
    }, { requireOnline: false });
  });
  iconQueue = operation.catch(() => {});
  return operation;
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => {
    isOnline.set(true);
    // The offline branch scheduled a full interval away, and a sync that failed
    // when the connection dropped still holds its claim. Sync as soon as due.
    if (!autoSyncActive) return;
    autoDeadline.reset();
    resetSyncInterval();
  });
  window.addEventListener("offline", () => isOnline.set(false));
}

const mapServerFeed = (feed) => ({
  id: feed.id, title: feed.title, url: feed.feed_url, site_url: feed.site_url,
  crawler: feed.crawler, hide_globally: feed.hide_globally,
  categoryId: feed.category?.id, parsing_error_count: feed.parsing_error_count,
  scraper_rules: feed.scraper_rules, keeplist_rules: feed.keeplist_rules,
  blocklist_rules: feed.blocklist_rules, rewrite_rules: feed.rewrite_rules,
  block_filter_entry_rules: feed.block_filter_entry_rules,
});

export function refreshSingleFeed(feedId) {
  return runAccountScopeOperation(async (check) => {
    const serverFeed = await minifluxAPI.getFeed(feedId, check);
    check(false);
    const localFeed = mapServerFeed(serverFeed);
    await addFeeds([localFeed]);
    check(false);
    const { feeds, unreadCounts, starredCounts } = await import("./feedsStore.js");
    feeds.set([...feeds.get().filter((item) => item.id !== localFeed.id), localFeed]);
    unreadCounts.set({ ...unreadCounts.get(), [localFeed.id]: unreadCounts.get()[localFeed.id] || 0 });
    starredCounts.set({ ...starredCounts.get(), [localFeed.id]: starredCounts.get()[localFeed.id] || 0 });
    return localFeed;
  });
}

const mapEntryToArticle = (entry) => ({
  id: entry.id, feedId: entry.feed?.id, title: entry.title, author: entry.author,
  url: entry.url, content: entry.content, status: entry.status,
  starred: entry.starred ? 1 : 0, published_at: entry.published_at,
  created_at: entry.created_at, reading_time: entry.reading_time,
  enclosures: entry.enclosures || [], changed_at: entry.changed_at,
});

// Drain sibling fetches before discarding their staging token. Interactive
// mutations remain independent, and logout waits for the outstanding fetches.
async function joinSyncRequests(tasks, check) {
  const results = await Promise.allSettled(tasks);
  check();
  const failure = results.find((result) => result.status === "rejected");
  if (failure) throw failure.reason;
  return results.map((result) => result.value);
}

async function collectSnapshot(baseCheck) {
  const epoch = accountEpoch;
  // At most one extra page on screen. Stop looking ahead for this snapshot
  // after a large body page; don't stringify or clone it to estimate its size.
  let readAhead = currentSyncMode === "foreground";
  let requestFailure;
  const noteFailure = (failure) => {
    requestFailure ||= failure;
    if (epoch === accountEpoch && Number.isFinite(failure?.retryAt)) {
      syncRetryAt = Math.max(syncRetryAt, failure.retryAt);
    }
  };
  const check = (needsNetwork = true) => {
    baseCheck(needsNetwork);
    if (currentSyncMode === "background" && backgroundPreemptRequested) throw syncPreempted();
    if (requestFailure) throw requestFailure;
  };
  check.networkPriority = "background";
  const join = (tasks) => joinSyncRequests(tasks.map((task) => task.catch((failure) => {
    noteFailure(failure);
    throw failure;
  })), check);
  // Starting before network requests preserves the existing overlap semantics.
  const syncedAt = new Date();
  // One sync owns one setting snapshot. A later preference change takes effect
  // on the next complete sync, never halfway through a paginated window.
  const recentCacheLimit = normalizeRecentCacheLimit(settingsState.get().recentCacheLimit);
  const recentEntryIds = recentCacheLimit > 0 ? new Set() : null;
  // The recent endpoint returns read and unread entries in descending ID order. A feed
  // actually present in that window has a known head, even on a truncated page.
  let recentFeedHeads = recentCacheLimit > 0 ? {} : null;
  const previous = getLastSyncTime();
  const previousTime = previous?.getTime?.() ?? Number.NaN;
  const newEntryIds = new Set();
  const auth = authState.get();
  const token = await prepareArticleSync({
    full: !previous, syncedAt: syncedAt.toISOString(),
    account: { serverUrl: auth.serverUrl, userId: String(auth.userId) },
  });
  const entryChanges = new Map();
  let staging = Promise.resolve();
  const addEntries = async (entries, priority) => {
    const changed = [];
    let bodyChars = 0;
    for (const entry of entries) {
      bodyChars += entry.content?.length || 0;
      const timestamp = Date.parse(entry.changed_at);
      const createdAt = Date.parse(entry.created_at || "");
      if (Number.isFinite(previousTime) && Number.isFinite(createdAt) && createdAt > previousTime) newEntryIds.add(entry.id);
      const old = entryChanges.get(entry.id);
      if (old) {
        if (Number.isFinite(timestamp) && Number.isFinite(old.timestamp)) {
          // Equal server versions keep changed/unread before created/starred.
          if (timestamp < old.timestamp || (timestamp === old.timestamp && priority >= old.priority)) continue;
        } else if (priority <= old.priority) continue;
      }
      entryChanges.set(entry.id, { timestamp, priority });
      changed.push(mapEntryToArticle(entry));
    }
    if (bodyChars >= 512 * 1024) readAhead = false;
    if (changed.length) await stageArticleSync(token, changed);
    check();
  };
  const consume = async (method, args, priority, progressLabel, { after, paired, onEntries } = {}) => {
    let count = 0;
    const onPage = async (batch) => {
      // A concurrent recent request may return first. Hold just its first
      // page until every read-state page has been accepted, preserving the
      // exact conflict, progress and ID publication order of a serial sync.
      if (after) await after;
      await staging;
      check();
      staging = addEntries(batch, priority).then(() => {
        onEntries?.(batch);
        count += batch.length;
        syncProgress.set(`${progressLabel} · ${count}`);
      }).catch(noteFailure);
      // The validated ID cursor can drive the next GET while the worker
      // persists this page. Its callback parks above; never enqueue a third.
      if (!readAhead || paired) { await staging; check(); }
    };
    const collected = await method(...args, onPage);
    // Keeps the collection API usable for existing consumers and injected tests.
    if (Array.isArray(collected)) await onPage(collected);
    await staging;
    check();
  };
  const reconcile = async (method, args, priority, label) => {
    const paired = readAhead && recentEntryIds !== null;
    const read = consume(method, args, priority, label, { paired }).then(() => {
      if (recentEntryIds) syncProgress.set(`正在缓存最近 ${recentCacheLimit} 条文章…`);
    });
    if (!recentEntryIds) return read;
    if (!paired) await read;
    const recent = consume(minifluxAPI.getRecentEntries, [recentCacheLimit, check], 2,
      `正在缓存最近文章（最多 ${recentCacheLimit} 条）`, {
        after: read,
        onEntries(batch) {
          for (const entry of batch) {
            recentEntryIds.add(entry.id);
            const feedId = entry.feed_id ?? entry.feed?.id;
            if (!Number.isSafeInteger(feedId) || feedId <= 0 || !Number.isSafeInteger(entry.id) ||
                entry.id <= 0 || (entry.feed?.id != null && entry.feed.id !== feedId)) {
              recentFeedHeads = null;
            } else if (recentFeedHeads && !Object.hasOwn(recentFeedHeads, feedId)) {
              recentFeedHeads[feedId] = entry.id;
            }
          }
        },
      });
    if (!paired) return recent;
    await join([read, recent]);
  };
  syncProgress.set("正在准备未读文章同步…");
  try {
    const since = previous ? new Date(previous.getTime() - 24 * 60 * 60 * 1000) : null;
    await runPrioritizedArticleSync({
      initial: !previous,
      setProgress: (message) => syncProgress.set(message),
      unread: previous
        ? () => consume(minifluxAPI.getUnreadChangedEntries, [since, check], -1, "正在优先同步未读文章")
        : () => consume(minifluxAPI.getAllUnreadEntries, [check], -1, "正在优先同步未读文章"),
      starred: () => reconcile(minifluxAPI.getAllStarredEntries, [check], 1, "正在同步已读收藏"),
      readChanged: () => reconcile(minifluxAPI.getReadChangedEntries, [since, check], 0, "正在同步已读状态与收藏"),
    });
    check();

    // Catalog requests wait until unread and article-state work finishes. This
    // makes unread data the first server workload and avoids competing with it.
    syncProgress.set("正在同步订阅信息…");
    const [serverFeeds, serverCategories, oldestServerReadId] = await join([
      minifluxAPI.getFeeds(check), minifluxAPI.getCategories(check), minifluxAPI.getOldestReadEntryId(check),
    ]);
    check();
    return {
      token, syncedAt,
      initialSync: !previous,
      // The initial snapshot is a seen baseline, including entries created
      // while that first sync was running. Reuse the successfully staged ID
      // map so a later overlap window cannot treat them as unseen arrivals.
      initialEntryIds: previous ? [] : [...entryChanges.keys()],
      newEntryIds: [...newEntryIds],
      newEntryCount: newEntryIds.size,
      updatedCount: entryChanges.size,
      feeds: serverFeeds.map(mapServerFeed),
      categories: serverCategories.map((category) => ({ id: category.id, title: category.title })),
      oldestServerReadId,
      recentCacheLimit, recentFeedHeads,
      recentEntryIds: recentEntryIds ? [...recentEntryIds] : undefined,
    };
  } catch (failure) {
    noteFailure(failure);
    await staging;
    await abortArticleSync(token).catch(() => {});
    baseCheck(false);
    throw failure;
  }
}

export function sync(mode = "foreground") {
  if (currentSync) {
    if (mode === "foreground" && currentSyncMode === "background") {
      const stillCurrent = currentAccountCheck();
      requestForegroundPriority();
      return currentSync.catch(() => {}).then(() => { stillCurrent(); return sync("foreground"); });
    }
    return currentSync;
  }
  currentSyncMode = mode;
  backgroundPreemptRequested = false;
  isSyncing.set(true);
  syncProgress.set("正在准备同步…");
  error.set(null);
  const check = accountCheck(accountEpoch, true, "background");
  const operation = (async () => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      // Finish preceding catalog actions/recovery before reserving this sync.
      await runAccountOperation((queuedCheck) => queuedCheck());
      check();
      if (syncRetryAt > Date.now()) {
        throw Object.assign(new Error("服务器限流，请稍后再同步。"), { code: "RATE_LIMITED", retryAt: syncRetryAt });
      }
      const collected = await collectSnapshot(check);
      try {
        check();
        syncProgress.set("正在保存完整阅读数据…");
        const { activeArticle, refreshArticleStateAfterSync } = await import("./articlesStore.js");
        const protectedArticleIds = () => {
          // The route changes before its asynchronous body read publishes to
          // activeArticle. Protect that destination as well as the visible row.
          const routeId = Number(globalThis.window?.location?.hash?.match(/\/article\/(\d+)(?:[/?#]|$)/)?.[1]);
          return [...new Set([activeArticle.get()?.id, routeId]
            .filter((id) => Number.isSafeInteger(id) && id > 0))];
        };
        const catalogs = {
          feeds: collected.feeds, categories: collected.categories,
          oldestServerReadId: collected.oldestServerReadId,
          recentEntryIds: collected.recentEntryIds,
          protectedArticleIds: protectedArticleIds(),
        };
        await prepareArticleSyncCommit(collected.token, catalogs);
        check();
        await runAccountOperation(async (commitCheck) => {
          // The reader may have opened another article during candidate prep.
          await commitArticleSync(collected.token, { ...catalogs, protectedArticleIds: protectedArticleIds() });
          commitCheck(false);
          await refreshArticleStateAfterSync(commitCheck);
          commitCheck(false);
          lastSync.set(collected.syncedAt);
        });
        const { unreadCounts } = await import("./feedsStore.js");
        const unreadCount = Object.values(unreadCounts.get()).reduce((sum, value) => sum + (Number(value) || 0), 0);
        const result = {
          outcome: "committed",
          syncedAt: collected.syncedAt.toISOString(),
          committedAt: new Date().toISOString(),
          initialSync: collected.initialSync,
          initialEntryIds: collected.initialEntryIds,
          newEntryIds: collected.newEntryIds,
          newEntryCount: collected.newEntryCount || 0,
          updatedCount: collected.updatedCount || 0,
          unreadCount,
          recentCacheLimit: collected.recentCacheLimit,
          recentCachedCount: collected.recentEntryIds?.length ?? 0,
          recentFeedHeads: collected.recentFeedHeads, accountEpoch,
        };
        check(false);
        syncCommitted.set(result);
        return result;
      } catch (failure) {
        await abortArticleSync(collected.token).catch(() => {});
        check(false);
        if (failure.code !== "SYNC_STATE_CONFLICT" || attempt === 1) throw failure;
        syncProgress.set("文章状态已变化，正在重新读取同步结果…");
      }
    }
  })();
  currentSync = operation.catch((failure) => {
    if (failure.code === "SYNC_PREEMPTED") throw failure;
    if (failure.code !== "ACCOUNT_CHANGED") {
      error.set(failure);
      toast.error(failure.message || "同步失败，请检查网络权限后重试。");
    }
    throw failure;
  }).finally(() => {
    currentSync = null;
    currentSyncMode = null;
    backgroundPreemptRequested = false;
    isSyncing.set(false);
    syncProgress.set("");
    resetSyncInterval();
  });
  return currentSync;
}

function resetSyncInterval() {
  if (syncInterval) clearTimeout(syncInterval);
  syncInterval = null;
  if (!autoSyncActive || !runtimeForeground.get() || nativeTimerEffective.get() || !authState.get().userId) return;
  const minutes = parseInt(settingsState.get().syncInterval, 10);
  if (!(minutes > 0)) return;
  if (!isOnline.get()) {
    syncInterval = setTimeout(performSync, minutes * 60 * 1000);
    return;
  }
  if (isSyncing.get()) return;
  const interval = minutes * 60 * 1000;
  const lastSuccess = getLastSyncTime()?.getTime() || 0;
  const due = Math.max(syncRetryAt, autoDeadline.dueAt(interval, lastSuccess));
  syncInterval = setTimeout(performSync, Math.max(0, due - Date.now()));
}

// The background session syncs on its own timer, which runs every 15 min even when 「同步间隔」
// is 关 (as its card says), so background claims use that interval instead of skipping.
export function claimAutoSync({ background = false } = {}) {
  if (!isOnline.get() || !authState.get().userId || isSyncing.get() || Date.now() < syncRetryAt) return null;
  const minutes = parseInt(settingsState.get().syncInterval, 10);
  if (!(minutes > 0) && !background) return null;
  const interval = background ? backgroundIntervalMs(settingsState.get().syncInterval) : minutes * 60 * 1000;
  const lastSuccess = getLastSyncTime()?.getTime() || 0;
  if (!autoDeadline.claim({ now: Date.now(), intervalMs: interval, lastSuccessAt: lastSuccess, epoch: accountEpoch })) return null;
  return sync("background");
}

export function startAutoSync() {
  if (typeof window === "undefined") return;
  if (!autoSyncActive) {
    autoSyncActive = true;
    stopForegroundListener = runtimeForeground.listen(() => {
      if (runtimeForeground.get()) void performSync();
      else resetSyncInterval();
    });
    stopNativeListener = nativeTimerEffective.listen(() => {
      if (!nativeTimerEffective.get()) void performSync();
      else resetSyncInterval();
    });
    window.addEventListener("beforeunload", stopAutoSync);
  }
  void performSync();
}

export function stopAutoSync() {
  autoSyncActive = false;
  if (syncInterval) clearTimeout(syncInterval);
  syncInterval = null;
  stopForegroundListener?.();
  stopNativeListener?.();
  stopForegroundListener = null;
  stopNativeListener = null;
  globalThis.window?.removeEventListener("beforeunload", stopAutoSync);
}

async function performSync() {
  if (!autoSyncActive || !runtimeForeground.get() || nativeTimerEffective.get()) { resetSyncInterval(); return; }
  const scheduled = claimAutoSync();
  if (scheduled) try { await checkFeedNotifications(await scheduled); } catch { /* sync already reports a user-visible error */ }
  resetSyncInterval();
}

export async function flushSyncWork() {
  while (activeOperation || currentSync || feedNotifyCheck || pendingManual.length || pendingAutomatic.length || pumpScheduled) {
    await Promise.allSettled([activeOperation, currentSync, feedNotifyCheck, iconQueue]);
    await new Promise((resolve) => queueMicrotask(resolve));
  }
  await iconQueue;
}

// A sync on screen still moves the update-notification cursors (without posting), so the next
// background run does not announce entries the reader already saw.
let feedNotifyCheck = null;

export function notificationOptionsForSync(result, foreground) {
  return {
    foreground, syncId: result.syncedAt,
    latestEntryIdForFeed: (feedId) => result.accountEpoch === accountEpoch ? result.recentFeedHeads?.[feedId] : null,
  };
}

// Tracked by flushSyncWork, so closing the runtime waits for the cursors to move.
function checkFeedNotifications(result) {
  if (result?.outcome !== "committed") return Promise.resolve();
  const run = (async () => {
    try {
      const { checkWatchedFeeds } = await import("../toolbox/feed-notifications.js");
      await checkWatchedFeeds(notificationOptionsForSync(result, true));
    } catch { /* notifications never fail a sync */ }
  })();
  feedNotifyCheck = run;
  void run.finally(() => { if (feedNotifyCheck === run) feedNotifyCheck = null; });
  return run;
}

export const forceSync = () => sync("foreground").then(async (result) => { await checkFeedNotifications(result); return result; });
export const backgroundSync = () => sync("background");
