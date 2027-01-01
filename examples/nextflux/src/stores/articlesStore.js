import { feedCatalog, scopedFeedIds } from "../lib/feedScope.mjs";
import { atom, map } from "nanostores";
import { filter } from "./articleFilter.js";
import { runAccountOperation, runAccountScopeOperation, registerAccountRecovery, onAccountInvalidated } from "./syncStore.js";
import { createAutoReadQueue } from "../toolbox/auto-read.js";
import { backlogOrder } from "../toolbox/backlog/order.js";
import {
  getFeeds, getArticleMetadata, getCachedArticleMetadata, getArticleIds,
  getArticleCounts, openArticleQuery, readArticleQueryPage, closeArticleQuery,
  patchArticleState,
} from "../db/storage.js";
import minifluxAPI from "../api/miniflux.js";
import { duplicateView, feeds as feedList, starredCounts, unreadCounts } from "./feedsStore.js";
import { createPublishCounts } from "./count-merge.mjs";
import { settingsState } from "./settingsStore.js";
import { clearAllSummaries } from "./aiStore.js";
import { toggleStarAcknowledged } from "../toolbox/star-toggle.mjs";

export const filteredArticles = atom([]);
// Notify mounted lists immediately before a same-source replacement, while
// their old cards are still measurable. Do not retain article data here.
export const unreadRebuild = atom(0);
export const activeArticle = atom(null);
export const articleContentRevision = map({});
export const loading = atom(false);
export const loadingMore = atom(false);
export const fullTextLoadingId = atom(null);
export const error = atom(null);
export { filter };
export const imageGalleryActive = atom(false);
export const articleStateRevision = atom(0);
const touchArticleState = () => articleStateRevision.set(articleStateRevision.get() + 1);
// Total entries of the current list query (current source + filter), for the tab count.
export const queryTotal = atom(null);
export const hasMore = atom(true);
export const currentPage = atom(1);
export const pageSize = atom(30);
export const visibleRange = atom({ startIndex: 0, endIndex: 0 });

let queryGeneration = 0;
let querySession = null;
const stateOverrides = new Map();
const optimisticOverrides = new Map();
const memoryRowIndex = new Map();
let optimisticSequence = 0;
export const getAcknowledgedArticleState = (id) => stateOverrides.get(Number(id));
export const getOptimisticArticleState = (id) => optimisticOverrides.get(Number(id));
export function registerMemoryArticleRows(rows = []) {
  memoryRowIndex.clear();
  for (const row of rows) {
    const id = Number(row?.id);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    memoryRowIndex.set(id, row);
  }
}
export const getArticleQueryGeneration = () => queryGeneration;
const autoReadQueue = createAutoReadQueue({
  run: runAccountOperation,
  selectIds: (ids) => getArticleIds({ ids, statusNot: "read" }),
  send: (ids, check) => minifluxAPI.updateEntriesStatus(ids, "read", check),
  save: saveAcknowledged,
});
onAccountInvalidated(() => {
  const failure = new Error("登录状态已改变，此次操作已停止。");
  failure.code = "ACCOUNT_CHANGED";
  autoReadQueue.cancelAll(failure);
});

const articleFeedId = (article) => article?.feedId ?? article?.feed?.id ?? article?.feed_id;
const findMemoryArticle = (id) => {
  const numeric = Number(id);
  const visible = filteredArticles.get().find((row) => Number(row.id) === numeric);
  if (visible) return visible;
  const active = activeArticle.get();
  if (active && Number(active.id) === numeric) return active;
  return memoryRowIndex.get(numeric) || null;
};
const effectiveFields = (article) => {
  if (!article) return { status: "unread", starred: 0 };
  const over = optimisticOverrides.get(Number(article.id));
  return {
    status: over?.status ?? article.status,
    starred: over?.starred ?? article.starred,
  };
};
function adjustCount(atomRef, feedId, delta) {
  if (feedId == null || !delta) return;
  const counts = atomRef.get();
  if (!Object.prototype.hasOwnProperty.call(counts, feedId)) return;
  atomRef.set({ ...counts, [feedId]: Math.max(0, Number(counts[feedId]) + delta) });
}
function applyMemoryState(id, next) {
  const numeric = Number(id);
  let feedId = null;
  const visible = filteredArticles.get();
  let changed = false;
  const nextVisible = visible.map((row) => {
    if (Number(row.id) !== numeric) return row;
    feedId = articleFeedId(row);
    const status = next.status ?? row.status;
    const starred = next.starred ?? row.starred;
    if (status === row.status && starred === row.starred) return row;
    changed = true;
    return { ...row, status, starred };
  });
  if (changed) filteredArticles.set(nextVisible);
  const active = activeArticle.get();
  if (active && Number(active.id) === numeric) {
    if (feedId == null) feedId = articleFeedId(active);
    const status = next.status ?? active.status;
    const starred = next.starred ?? active.starred;
    if (status !== active.status || starred !== active.starred) {
      activeArticle.set({ ...active, status, starred });
    }
  }
  return feedId;
}
function beginOptimistic(id, patch) {
  const numeric = Number(id);
  const row = findMemoryArticle(numeric);
  const previousEffective = effectiveFields(row || { id: numeric });
  const existing = optimisticOverrides.get(numeric);
  const previous = {
    status: existing?.previous?.status ?? previousEffective.status,
    starred: existing?.previous?.starred ?? previousEffective.starred,
  };
  const token = ++optimisticSequence;
  const next = {
    ...existing,
    ...patch,
    token,
    previous,
  };
  const target = {
    status: next.status ?? previousEffective.status,
    starred: next.starred ?? previousEffective.starred,
  };
  const feedId = row ? articleFeedId(row) : null;
  if (row) {
    if (previousEffective.status !== target.status) {
      adjustCount(unreadCounts, feedId, (target.status === "read" ? 0 : 1) - (previousEffective.status === "read" ? 0 : 1));
    }
    if (previousEffective.starred !== target.starred) {
      adjustCount(starredCounts, feedId, (target.starred ? 1 : 0) - (previousEffective.starred ? 1 : 0));
    }
    applyMemoryState(numeric, target);
  }
  optimisticOverrides.set(numeric, next);
  touchArticleState();
  return token;
}
// Counts from a successful publishUpdates stay deferred while optimistic
// overrides are pending (publishUpdates gates on that); flush the latest
// cache-authoritative counts once the last override settles.
let deferredCounts = null;
function flushDeferredCounts() {
  if (optimisticOverrides.size || !deferredCounts) return;
  const counts = deferredCounts;
  deferredCounts = null;
  publishCounts(counts);
}
function clearOptimistic(id, token) {
  const numeric = Number(id);
  const entry = optimisticOverrides.get(numeric);
  if (!entry || entry.token !== token) return false;
  optimisticOverrides.delete(numeric);
  touchArticleState();
  flushDeferredCounts();
  return true;
}
function rollbackOptimistic(id, token) {
  const numeric = Number(id);
  const entry = optimisticOverrides.get(numeric);
  if (!entry || entry.token !== token) return false;
  optimisticOverrides.delete(numeric);
  touchArticleState();
  const row = findMemoryArticle(numeric);
  if (!row) { flushDeferredCounts(); return true; }
  const baseline = {
    status: stateOverrides.get(numeric)?.status ?? row.status,
    starred: stateOverrides.get(numeric)?.starred ?? row.starred,
  };
  const currentEffective = {
    status: entry.status ?? baseline.status,
    starred: entry.starred ?? baseline.starred,
  };
  const ack = stateOverrides.get(numeric);
  const target = {
    status: ack?.status ?? entry.previous?.status ?? baseline.status,
    starred: ack?.starred ?? entry.previous?.starred ?? baseline.starred,
  };
  const feedId = articleFeedId(row);
  if (currentEffective.status !== target.status) {
    adjustCount(unreadCounts, feedId, (target.status === "read" ? 0 : 1) - (currentEffective.status === "read" ? 0 : 1));
  }
  if (currentEffective.starred !== target.starred) {
    adjustCount(starredCounts, feedId, (target.starred ? 1 : 0) - (currentEffective.starred ? 1 : 0));
  }
  applyMemoryState(numeric, target);
  flushDeferredCounts();
  return true;
}
function beginBulkOptimistic(ids, patch) {
  const tokens = new Map();
  for (const id of ids) {
    const numeric = Number(id);
    if (!Number.isSafeInteger(numeric) || numeric <= 0) continue;
    const row = findMemoryArticle(numeric);
    if (!row) continue;
    const cur = effectiveFields(row);
    if ((patch.status === undefined || cur.status === patch.status)
      && (patch.starred === undefined || cur.starred === patch.starred)) continue;
    tokens.set(numeric, beginOptimistic(numeric, patch));
  }
  return tokens;
}
function settleOptimistic(tokens, failure) {
  for (const [id, token] of tokens) {
    if (!failure) clearOptimistic(id, token);
    else rollbackOptimistic(id, token);
  }
}

export const queueArticleRead = (article) => {
  const id = Number(article?.id);
  if (!Number.isSafeInteger(id) || id <= 0) return autoReadQueue.enqueue(id);
  const row = findMemoryArticle(id);
  if (!row || effectiveFields(row).status === "read") return autoReadQueue.enqueue(id);
  const token = beginOptimistic(id, { status: "read" });
  return autoReadQueue.enqueue(id).then(
    () => { clearOptimistic(id, token); },
    (failure) => {
      rollbackOptimistic(id, token);
      throw failure;
    },
  );
};

export function resetArticleQuery() {
  queryGeneration += 1;
  const old = querySession;
  querySession = null;
  loadingMore.set(false);
  if (old?.queryId) void closeArticleQuery(old.queryId).catch(() => {});
  return queryGeneration;
}

export function resetArticleState() {
  resetArticleQuery();
  stateOverrides.clear();
  optimisticOverrides.clear();
  deferredCounts = null;
  memoryRowIndex.clear();
  touchArticleState();
  filteredArticles.set([]);
  activeArticle.set(null);
  articleContentRevision.set({});
  imageGalleryActive.set(false);
  clearAllSummaries();
  queryTotal.set(null);
  hasMore.set(true);
  currentPage.set(1);
  loading.set(false);
  loadingMore.set(false);
}

function queryOptions(sourceId, type) {
  const settings = settingsState.get();
  return {
    sourceId: sourceId ? Number(sourceId) : null,
    type: sourceId ? (type === "category" ? "category" : "feed") : "all",
    filter: filter.get(), pageSize: pageSize.get(),
    direction: settings.sortDirection, field: settings.sortField,
    catalogScope: settings.showHiddenFeeds ? "all" : "visible",
    // The cache query drops later copies of a title or original URL from the
    // list's ID sequence; see toolbox/dedupe.mjs.
    hideDuplicates: settings.hideDuplicateArticles !== false,
    duplicateMatch: settings.duplicateMatch,
  };
}
const signature = (options) => JSON.stringify(options);
const isCurrent = (session, sourceId, type) => querySession === session &&
  session.generation === queryGeneration && session.signature === signature(queryOptions(sourceId, type));

// Route parameters can change one render before StandardList opens its query.
// Never project a previous feed's cards into the new global unread session.
export function currentUnreadGeneration() {
  return querySession?.queryId && !querySession.sourceId && !loading.get() && filter.get() === "unread" &&
    isCurrent(querySession, null, null) ? queryGeneration : null;
}

// A query owns a stable ID sequence. State changes never recalculate an offset
// against a newly shortened unread list, and old routes cannot publish pages.
export async function loadArticles(sourceId = null, type = "feed", page = 1, append = false, { keepVisible = false } = {}) {
  const options = queryOptions(sourceId, type);
  if (!append) {
    if (querySession) resetArticleQuery();
    const session = { generation: queryGeneration, signature: signature(options), sourceId, type, queryId: null, nextPage: 1, pending: null };
    querySession = session;
    if (!keepVisible) filteredArticles.set([]);
    error.set(null);
    session.opening = (async () => {
      const query = await openArticleQuery(options);
      if (!isCurrent(session, sourceId, type)) {
        await closeArticleQuery(query.queryId);
        return null;
      }
      session.queryId = query.queryId;
      return query;
    })();
  }
  const session = querySession;
  if (!session || !isCurrent(session, sourceId, type) || page !== session.nextPage) return null;
  if (session.pending) return session.pending;
  const operation = (async () => {
    try {
      if (!(await session.opening) || !isCurrent(session, sourceId, type)) return null;
      // Publish the whole loaded prefix once. Publishing page one first would
      // clamp a deep viewport before the virtual list can restore its anchor.
      const pages = keepVisible && !append ? currentPage.get() : 1;
      const result = await readArticleQueryPage(session.queryId, page, pages);
      if (!isCurrent(session, sourceId, type)) return null;
      const articles = result.items.map((article) => {
        const state = stateOverrides.get(article.id);
        const over = optimisticOverrides.get(article.id);
        const confirmed = state && state.revision > result.revision ? { status: state.status, starred: state.starred } : null;
        const status = over?.status ?? confirmed?.status ?? article.status;
        const starred = over?.starred ?? confirmed?.starred ?? article.starred;
        return status === article.status && starred === article.starred ? article : { ...article, status, starred };
      });
      if (append) {
        const existing = filteredArticles.get();
        const seen = new Set(existing.map((article) => article.id));
        filteredArticles.set([...existing, ...articles.filter((article) => !seen.has(article.id))]);
      } else {
        if (keepVisible) unreadRebuild.set(session.generation);
        filteredArticles.set(articles);
        queryTotal.set(Number.isFinite(result.total) ? result.total : null);
      }
      hasMore.set(result.hasMore);
      const lastPage = pages === 1 ? page : Math.max(1, Math.ceil(result.items.length / options.pageSize));
      currentPage.set(lastPage);
      session.nextPage = lastPage + 1;
      return { articles, total: result.total, isMore: result.hasMore };
    } catch (failure) {
      if (!isCurrent(session, sourceId, type) || failure.code === "ACCOUNT_CHANGED") return null;
      error.set(failure.message || "加载文章失败，请重试。");
      throw failure;
    } finally {
      if (querySession === session) session.pending = null;
    }
  })();
  session.pending = operation;
  return operation;
}

const publishCounts = createPublishCounts({ unreadCounts, starredCounts, feeds: feedList, settings: settingsState });

function publishUpdates(result, check) {
  check(false);
  const updates = new Map(result.articles.map((article) => [article.id, article]));
  for (const article of result.articles) stateOverrides.set(article.id, {
    status: article.status, starred: article.starred, revision: result.revision,
  });
  const visible = filteredArticles.get();
  let nextVisible;
  for (let i = 0; i < visible.length; i++) {
    const article = visible[i];
    const update = updates.get(article.id);
    if (!update) continue;
    const over = optimisticOverrides.get(article.id);
    const status = over?.status ?? update.status;
    const starred = over?.starred ?? update.starred;
    if (article.status === status && article.starred === starred) continue;
    nextVisible ??= visible.slice();
    nextVisible[i] = { ...article, status, starred };
  }
  if (nextVisible) filteredArticles.set(nextVisible);
  const active = activeArticle.get();
  const update = active && updates.get(active.id);
  if (update) {
    const over = optimisticOverrides.get(active.id);
    const status = over?.status ?? update.status;
    const starred = over?.starred ?? update.starred;
    if (active.status !== status || active.starred !== starred) activeArticle.set({ ...active, status, starred });
  }
  if (!optimisticOverrides.size) publishCounts(result.counts);
  else deferredCounts = result.counts;
  touchArticleState();
}

// Acknowledgement and durable local commit both precede the visible state update.
async function saveAcknowledged(patches, check) {
  check(false);
  let result;
  try { result = await patchArticleState(patches, duplicateView()); }
  catch (failure) {
    check(false);
    // The server result is known. Recovery only replays the local field patch;
    // retrying a bookmark toggle on the server could undo the user's action.
    registerAccountRecovery(async (recoveryCheck) => {
      recoveryCheck(false);
      const recovered = await patchArticleState(patches, duplicateView());
      // A lost commit reply can make replay a no-op after the worker confirms
      // its original root. Read the acknowledged rows even if articles is [].
      const articles = await getCachedArticleMetadata({ ids: patches.map((patch) => patch.id) });
      publishUpdates({ ...recovered, articles }, recoveryCheck);
    });
    const recoveryFailure = new Error("服务器已保存，写入本地缓存失败。下次操作前会重试写入缓存。", { cause: failure });
    recoveryFailure.code = "LOCAL_STATE_PENDING";
    throw recoveryFailure;
  }
  publishUpdates(result, check);
}

export function updateArticleStatus(article, desiredStatus) {
  const id = Number(article?.id);
  autoReadQueue.cancelUnsent(id);
  const known = findMemoryArticle(id) || article;
  const effective = effectiveFields(known);
  let status = desiredStatus ?? (effective.status === "read" ? "unread" : "read");
  let token = Number.isSafeInteger(id) && id > 0 ? beginOptimistic(id, { status }) : 0;
  return runAccountOperation(async (check) => {
    const current = await getArticleMetadata(id);
    check();
    if (!current) {
      if (token) rollbackOptimistic(id, token);
      throw new Error("该文章已不在本地缓存，请刷新后重试。");
    }
    const resolved = desiredStatus ?? (current.status === "read" ? "unread" : "read");
    status = resolved;
    if (token && resolved !== effectiveFields(findMemoryArticle(id) || current).status) {
      rollbackOptimistic(id, token);
      token = beginOptimistic(id, { status: resolved });
    }
    if (current.status === resolved) {
      if (token) clearOptimistic(id, token);
      return;
    }
    try {
      await minifluxAPI.updateEntriesStatus([current.id], resolved, check);
      await saveAcknowledged([{ id: current.id, status: resolved }], check);
      if (token) clearOptimistic(id, token);
    } catch (failure) {
      if (token) rollbackOptimistic(id, token);
      throw failure;
    }
  }, { priority: "manual" }).catch((failure) => {
    if (token) rollbackOptimistic(id, token);
    throw failure;
  });
}

export function updateArticleStarred(article) {
  const id = Number(article?.id);
  const known = findMemoryArticle(id) || article;
  const effective = effectiveFields(known);
  const desired = effective.starred ? 0 : 1;
  const token = Number.isSafeInteger(id) && id > 0 ? beginOptimistic(id, { starred: desired }) : 0;
  return runAccountOperation(async (check) => {
    const current = await getArticleMetadata(id);
    check();
    if (!current) {
      if (token) rollbackOptimistic(id, token);
      throw new Error("该文章已不在本地缓存，请刷新后重试。");
    }
    try {
      await toggleStarAcknowledged({
        current,
        toggle: () => minifluxAPI.updateEntryStarred(current, check),
        fetchEntry: () => minifluxAPI.getEntry(current.id, check),
        save: (starred) => saveAcknowledged([{ id: current.id, starred }], check),
      });
      if (token) clearOptimistic(id, token);
    } catch (failure) {
      if (token) rollbackOptimistic(id, token);
      throw failure;
    }
  }, { priority: "manual" }).catch((failure) => {
    if (token) rollbackOptimistic(id, token);
    throw failure;
  });
}

function validatedSelection(articleIds) {
  const ids = Array.isArray(articleIds) ? [...new Set(articleIds)] : null;
  if (!ids || ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) throw new Error("文章编号无效，请刷新后重试。");
  return ids;
}

async function writeReadBatches(selectIds, check, checkWrite = check) {
  let markedCount = 0;
  let serverConfirmedCount = 0;
  try {
    const ids = await selectIds();
    // Match the existing automatic-read batch size while keeping this manual
    // action in the same account queue until all its acknowledgements finish.
    for (let offset = 0; offset < ids.length; offset += 256) {
      const batch = ids.slice(offset, offset + 256);
      checkWrite();
      await minifluxAPI.updateEntriesStatus(batch, "read", checkWrite);
      serverConfirmedCount += batch.length;
      await saveAcknowledged(batch.map((id) => ({ id, status: "read" })), check);
      markedCount += batch.length;
    }
    return markedCount;
  } catch (cause) {
    const message = cause?.message || "标记已读失败，请重试。";
    const failure = new Error(markedCount && cause?.code !== "ACCOUNT_CHANGED"
      ? `已确认 ${markedCount} 篇标为已读，其余待确认。${message}` : message, { cause });
    if (typeof cause?.code === "string") failure.code = cause.code;
    failure.markedCount = markedCount;
    failure.serverConfirmedCount = serverConfirmedCount;
    throw failure;
  }
}

// A board may only acknowledge its own cached selection.
export async function markArticlesAsRead(articleIds, checkCurrent) {
  const selected = validatedSelection(articleIds);
  if (!selected.length) return 0;
  for (const id of selected) autoReadQueue.cancelUnsent(id);
  const optimistic = beginBulkOptimistic(selected, { status: "read" });
  const operation = runAccountOperation((check) => {
    const checkWrite = () => {
      check();
      if (checkCurrent?.() === false) throw Object.assign(new Error("列表已改变，已停止标记。"), { code: "CANCELLED" });
    };
    checkWrite.beforeRequest = checkWrite;
    return writeReadBatches(async () => {
      const unread = new Set(await getArticleIds({ ids: selected, filter: "unread" }));
      checkWrite();
      return selected.filter((id) => unread.has(id));
    }, check, checkCurrent ? checkWrite : check);
  }, { priority: "manual" });
  try {
    const result = await operation;
    settleOptimistic(optimistic, null);
    return result;
  } catch (failure) {
    settleOptimistic(optimistic, failure || new Error("标记失败"));
    throw failure;
  }
}

// Unlike board rows, these feed entries can be absent from the local cache.
// Let an in-flight sync finish before refreshing the server's candidate set.
export async function markScannedUnreadAsRead(previewIds, revalidate, checkCurrent) {
  const preview = new Set(validatedSelection(previewIds));
  if (!preview.size) return 0;
  return runAccountScopeOperation(async (check) => {
    const checkWrite = () => {
      check();
      if (checkCurrent?.() === false) {
        throw Object.assign(new Error("页面或订阅已改变，处理已停止。"), { code: "CANCELLED" });
      }
    };
    checkWrite.beforeRequest = checkWrite;
    let markedCount = 0;
    try {
      markedCount = await writeReadBatches(async () => {
        checkWrite();
        const ids = validatedSelection(await revalidate(checkWrite));
        checkWrite();
        if (ids.some((id) => !preview.has(id))) throw new Error("复核结果超出预览范围，请重新扫描。");
        for (const id of ids) autoReadQueue.cancelUnsent(id);
        return ids;
      }, check, checkWrite);
      return markedCount;
    } catch (failure) {
      if (failure.code !== "ACCOUNT_CHANGED") {
        markedCount = failure.markedCount;
        failure.markedCount = failure.serverConfirmedCount;
      }
      throw failure;
    } finally {
      // Ordinary taps keep the current list stable. Explicit cleanup removes
      // the acknowledged rows from the unread query without navigating away.
      const session = querySession;
      if (markedCount && session && filter.get() === "unread" && !loading.get() && checkCurrent?.() !== false &&
          isCurrent(session, session.sourceId, session.type)) {
        await loadArticles(session.sourceId, session.type, 1, false, { keepVisible: true }).catch(() => {});
      }
    }
  });
}

function optimisticIdsInScope(type, id) {
  const feedIds = type === "category"
    ? new Set(feedList.get().filter((feed) => String(feed.categoryId ?? "uncategorized") === String(id)).map((feed) => Number(feed.id)))
    : null;
  const ids = [];
  const seen = new Set();
  const consider = (row) => {
    if (!row) return;
    const feedId = Number(articleFeedId(row));
    if (type === "feed" && feedId !== Number(id)) return;
    if (type === "category" && !feedIds.has(feedId)) return;
    const numeric = Number(row.id);
    if (!Number.isSafeInteger(numeric) || seen.has(numeric)) return;
    seen.add(numeric);
    ids.push(numeric);
  };
  for (const row of filteredArticles.get()) consider(row);
  consider(activeArticle.get());
  for (const row of memoryRowIndex.values()) consider(row);
  return ids;
}

export function markAllAsRead(type = "all", id = null) {
  const includeHidden = Boolean(settingsState.get().showHiddenFeeds);
  const sourceId = Number(id);
  const optimistic = beginBulkOptimistic(optimisticIdsInScope(type, id), { status: "read" });
  const operation = runAccountScopeOperation(async (check) => {
    // A narrower display while a request is queued must never widen a write.
    const checkWrite = () => {
      check();
      if (includeHidden && !settingsState.get().showHiddenFeeds) {
        throw new Error("显示隐藏订阅的设置已改变，请重新标记。");
      }
    };
    const markScope = async (scope, scopeId, criteria) => {
      const ids = await getArticleIds({ ...criteria, statusNot: "read" });
      checkWrite();
      await minifluxAPI.markAllAsRead(scope, scopeId, checkWrite);
      await saveAcknowledged(ids.map((id) => ({ id, status: "read" })), check);
    };
    if (includeHidden) return markScope(type, id, { catalogScope: "all", type, sourceId });

    // With hidden subscriptions excluded, only a single visible feed may use
    // a bulk endpoint. A category or user-wide write would include hidden feeds.
    const feedIds = scopedFeedIds(feedCatalog(await getFeeds()), type, sourceId);
    if (!feedIds.length) return;
    if (feedIds.length === 1) return markScope("feed", feedIds[0], { feedIds });

    // Include unread articles beyond the local cache. Freeze their IDs before
    // writing so pagination and retries cannot change the selection.
    await writeReadBatches(async () => {
      const visible = new Set(feedIds);
      const ids = new Set(await getArticleIds({ feedIds, filter: "unread" }));
      await minifluxAPI.getAllUnreadEntries(check, (rows) => {
        for (const row of rows) {
          if (visible.has(Number(row.feed_id ?? row.feed?.id))) ids.add(Number(row.id));
        }
      }, type === "category" ? sourceId : undefined);
      return [...ids];
    }, check);
  });
  return operation.then(
    (result) => { settleOptimistic(optimistic, null); return result; },
    (failure) => { settleOptimistic(optimistic, failure || new Error("标记失败")); throw failure; },
  );
}

function markRangeAsRead(articleId, direction) {
  // Freeze the visible range at the tap, before waiting on the account queue.
  const generation = queryGeneration;
  const backlog = backlogOrder.get();
  const visible = backlog?.reading ?? filteredArticles.get();
  const index = visible.findIndex((article) => article.id === Number(articleId));
  if (index < 0) return Promise.resolve(0);
  const selected = (direction === "above" ? visible.slice(0, index + 1) : visible.slice(index)).map((article) => article.id);
  const optimistic = beginBulkOptimistic(selected, { status: "read" });
  const operation = runAccountOperation(async (check) => {
    const checkWrite = () => {
      check();
      if (queryGeneration !== generation || (backlog && !backlog.current())) {
        throw Object.assign(new Error("文章列表已切换，已停止标记。"), { code: "CANCELLED" });
      }
    };
    checkWrite.beforeRequest = checkWrite;
    checkWrite();
    const unread = new Set(await getArticleIds({ ids: selected, statusNot: "read" }));
    checkWrite();
    const ids = selected.filter((id) => unread.has(id));
    for (const id of ids) autoReadQueue.cancelUnsent(id);
    try {
      return await writeReadBatches(() => ids, check, checkWrite);
    } catch (error) {
      // Preserve the original error contract if no batch was acknowledged.
      if (!error.serverConfirmedCount && error.cause) throw error.cause;
      throw error;
    }
  }, { priority: "manual" });
  return operation.then(
    (result) => { settleOptimistic(optimistic, null); return result; },
    (failure) => { settleOptimistic(optimistic, failure || new Error("标记失败")); throw failure; },
  );
}
export const markAboveAsRead = (id) => markRangeAsRead(id, "above");
export const markBelowAsRead = (id) => markRangeAsRead(id, "below");

const contentFields = ["bodyDigest", "title", "author", "url", "feedId", "published_at", "created_at", "reading_time"];
export async function refreshArticleStateAfterSync(check) {
  const active = activeArticle.get();
  const ids = [...new Set([...filteredArticles.get().map((article) => article.id), ...(active ? [active.id] : [])])];
  const [rows, counts, catalogs] = await Promise.all([getCachedArticleMetadata({ ids }), getArticleCounts(undefined, duplicateView()), getFeeds()]);
  check(false);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const requested = new Set(ids);
  filteredArticles.set(filteredArticles.get().filter((article) => !requested.has(article.id) || byId.has(article.id))
    .map((article) => byId.get(article.id) ?? article));
  stateOverrides.clear();
  const visibleFeeds = new Set(catalogs.filter((feed) => settingsState.get().showHiddenFeeds || !feed.hide_globally).map((feed) => String(feed.id)));
  unreadCounts.set(Object.fromEntries(Object.entries(counts.unread).filter(([id]) => visibleFeeds.has(id))));
  starredCounts.set(Object.fromEntries(Object.entries(counts.starred).filter(([id]) => visibleFeeds.has(id))));
  const current = activeArticle.get();
  if (!current || current.id !== active?.id) return;
  const updated = byId.get(current.id);
  const updatedFeed = catalogs.find((feed) => feed.id === current.feedId);
  if (!updated || contentFields.some((field) => current[field] !== updated[field]) ||
      JSON.stringify(current.feed) !== JSON.stringify(updatedFeed)) {
    const id = String(current.id);
    articleContentRevision.setKey(id, (articleContentRevision.get()[id] ?? 0) + 1);
  } else if (current.status !== updated.status || current.starred !== updated.starred) {
    activeArticle.set({ ...current, status: updated.status, starred: updated.starred });
  }
}
