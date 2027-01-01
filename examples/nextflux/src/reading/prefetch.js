import { authState } from "../stores/authStore.js";
import { effectivePerformanceTier } from "../stores/settingsStore.js";
import { runtimeForeground } from "../toolbox/foreground.js";
import { getArticleById } from "../db/storage.js";
import { afterReaderMove, isReaderMoving } from "../ui/readerMotion.js";
import { getReadingWorkerStats } from "./client.js";

const waitForReaderIdle = () => (isReaderMoving() ? new Promise((resolve) => afterReaderMove(resolve)) : Promise.resolve());

const DEFAULT_MAX_ENTRIES = 12;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_IDLE_MS = 30000;
const DEFAULT_TTL_MS = 5 * 60 * 1000;
const REVEAL_BATCH = 48;
const REVEAL_FIRST_BATCH = 96;
const REVEAL_FIRST_BUDGET_MS = 8;
const REVEAL_FRAME_BUDGET_MS = 4;

const defaultCreatePrefetchWorker = () => new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
const defaultSchedule = (callback) => requestAnimationFrame(callback);
const defaultUnschedule = (handle) => cancelAnimationFrame(handle);
const defaultNow = () => performance.now();

const cancelledError = () => {
  const error = new Error("prefetch cancelled");
  error.code = "PREFETCH_CANCELLED";
  return error;
};

export function normalizeReadingRevision(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : String(value ?? 0);
}

export function contentDigest(text) {
  const value = typeof text === "string" ? text : "";
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${value.length}:${(hash >>> 0).toString(16)}`;
}

// Idle list prefetch takes the first unread article rows in display order.
// Folders group several articles and are skipped so one merged card cannot
// occupy both slots; scanning stops as soon as the limit is reached.
export function selectPrefetchTargets(items, limit = 2) {
  const targets = [];
  if (!Array.isArray(items) || limit <= 0) return targets;
  for (const item of items) {
    if (!item || item.members || item.status === "read") continue;
    targets.push(item);
    if (targets.length >= limit) break;
  }
  return targets;
}

function valueBytes(value, depth = 0) {
  if (typeof value === "string") return value.length * 2;
  if (typeof value === "number" || typeof value === "boolean") return 8;
  if (!value || typeof value !== "object" || depth > 6) return 0;
  let bytes = 16;
  if (Array.isArray(value)) {
    for (const item of value) bytes += valueBytes(item, depth + 1);
    return bytes;
  }
  for (const key of Object.keys(value)) bytes += key.length * 2 + valueBytes(value[key], depth + 1);
  return bytes;
}

function defaultMeasureBytes(entry) {
  let bytes = 160 + (entry.title?.length || 0) * 2 + (entry.baseUrl?.length || 0) * 2;
  for (const operation of entry.operations || []) bytes += 48 + valueBytes(operation, 1);
  return bytes;
}

export function createReadingPrefetch({
  maxEntries = DEFAULT_MAX_ENTRIES,
  maxBytes = DEFAULT_MAX_BYTES,
  idleMs = DEFAULT_IDLE_MS,
  ttlMs = DEFAULT_TTL_MS,
  createWorker = defaultCreatePrefetchWorker,
  readArticle = async (id) => getArticleById(id),
  getAccount = () => "",
  subscribeAccount = null,
  getRevision = async () => 0,
  isEnabled = () => true,
  foreground = null,
  now = () => Date.now(),
  measureBytes = defaultMeasureBytes,
} = {}) {
  const cache = new Map();
  const index = new Map();
  const versions = new Map();
  const inflight = new Map();
  const pendingCollects = new Map();
  const stats = {
    bytes: 0,
    hits: 0, misses: 0, stores: 0, evictions: 0, staleDiscards: 0, replaced: 0, oversizeSkips: 0,
    prefetchRequests: 0, prefetched: 0, prefetchCacheHits: 0, prefetchErrors: 0, disabledSkips: 0,
    staleDrops: 0, accountClears: 0, backgroundClears: 0, manualClears: 0,
    workerCreates: 0, workerReuses: 0, workerTerminations: 0, idleRecycles: 0, workerCrashes: 0,
  };
  let epoch = 0;
  let currentAccount = "";
  let disposed = false;
  let prefetchWorker = null;
  let workerIdleTimer = null;
  let nextCollectId = 0;
  let unsubscribeAccount = null;
  let unsubscribeForeground = null;
  let subscribed = false;

  const accountOk = () => {
    const value = getAccount();
    return typeof value === "string" ? value : "";
  };

  const enabledNow = () => {
    if (disposed) return false;
    if (foreground?.get?.() === false) return false;
    try { return isEnabled() !== false; } catch { return false; }
  };

  function clearWorkerIdle() {
    if (workerIdleTimer != null) clearTimeout(workerIdleTimer);
    workerIdleTimer = null;
  }

  function detachWorker(target) {
    target?.removeEventListener?.("message", onWorkerMessage);
    target?.removeEventListener?.("error", onWorkerFailure);
    target?.removeEventListener?.("messageerror", onWorkerFailure);
  }

  function terminateWorker(recycled = false, error = cancelledError()) {
    clearWorkerIdle();
    if (!prefetchWorker) return;
    const dying = prefetchWorker;
    prefetchWorker = null;
    detachWorker(dying);
    try { dying.terminate(); } catch { /* already gone */ }
    stats.workerTerminations += 1;
    if (recycled) stats.idleRecycles += 1;
    for (const collector of pendingCollects.values()) collector.reject(error);
    pendingCollects.clear();
  }

  function scheduleWorkerIdle() {
    clearWorkerIdle();
    if (disposed || !prefetchWorker || pendingCollects.size > 0) return;
    const delay = typeof idleMs === "function" ? idleMs() : idleMs;
    if (!Number.isFinite(delay) || delay < 0) return;
    if (delay === 0 || foreground?.get?.() === false) { terminateWorker(true); return; }
    workerIdleTimer = setTimeout(() => {
      workerIdleTimer = null;
      if (!prefetchWorker || pendingCollects.size > 0) return;
      terminateWorker(true);
    }, delay);
    workerIdleTimer?.unref?.();
  }

  function onWorkerMessage({ data }) {
    const collector = pendingCollects.get(data?.id);
    if (!collector) return;
    pendingCollects.delete(data.id);
    if (data.type === "reading:collected" && Array.isArray(data.operations)) {
      collector.resolve({ operations: data.operations, metadata: data.metadata || {} });
    } else {
      collector.reject(new Error(data?.message || "正文预解析失败"));
    }
    if (pendingCollects.size === 0) scheduleWorkerIdle();
  }

  function onWorkerFailure(event) {
    event?.preventDefault?.();
    if (!prefetchWorker) return;
    stats.workerCrashes += 1;
    const error = new Error("prefetch worker failed");
    const dying = prefetchWorker;
    prefetchWorker = null;
    clearWorkerIdle();
    detachWorker(dying);
    try { dying.terminate(); } catch { /* already gone */ }
    stats.workerTerminations += 1;
    for (const collector of pendingCollects.values()) collector.reject(error);
    pendingCollects.clear();
  }

  function ensureWorker() {
    clearWorkerIdle();
    if (prefetchWorker) { stats.workerReuses += 1; return prefetchWorker; }
    const created = createWorker();
    prefetchWorker = created;
    stats.workerCreates += 1;
    created?.addEventListener?.("message", onWorkerMessage);
    created?.addEventListener?.("error", onWorkerFailure);
    created?.addEventListener?.("messageerror", onWorkerFailure);
    return created;
  }

  function parseWithWorker({ html, baseUrl, title }) {
    const worker = ensureWorker();
    const id = ++nextCollectId;
    return new Promise((resolve, reject) => {
      pendingCollects.set(id, { resolve, reject });
      try {
        worker.postMessage({ type: "reading:collect", id, html, baseUrl, title });
      } catch (error) {
        pendingCollects.delete(id);
        if (pendingCollects.size === 0) scheduleWorkerIdle();
        reject(error);
      }
    });
  }

  function removeEntry(entry) {
    if (!entry) return;
    if (cache.get(entry.key) === entry) cache.delete(entry.key);
    const articleKey = `${entry.accountKey}|${entry.articleId}`;
    if (index.get(articleKey) === entry) index.delete(articleKey);
    stats.bytes = Math.max(0, (stats.bytes || 0) - (entry.bytes || 0));
  }

  function clearInternal(reason) {
    epoch += 1;
    cache.clear();
    index.clear();
    inflight.clear();
    stats.bytes = 0;
    if (reason === "account") stats.accountClears += 1;
    else if (reason === "background") stats.backgroundClears += 1;
    else if (reason === "manual") stats.manualClears += 1;
    if (prefetchWorker) terminateWorker(false);
  }

  function checkAccount() {
    ensureSubscribed();
    const account = accountOk();
    if (account !== currentAccount) {
      if (cache.size || inflight.size || prefetchWorker) clearInternal("account");
      currentAccount = account;
    }
    return account;
  }

  function ensureSubscribed() {
    if (subscribed) return;
    subscribed = true;
    currentAccount = accountOk();
    if (typeof subscribeAccount === "function") {
      unsubscribeAccount = subscribeAccount(() => {
        const account = accountOk();
        if (account === currentAccount) return;
        if (cache.size || inflight.size || prefetchWorker) clearInternal("account");
        else epoch += 1;
        currentAccount = account;
      });
    }
    if (foreground?.listen) {
      unsubscribeForeground = foreground.listen((visible) => {
        if (visible) return;
        if (cache.size || inflight.size || pendingCollects.size || prefetchWorker) clearInternal("background");
      });
    }
  }

  function touch(entry) {
    cache.delete(entry.key);
    cache.set(entry.key, entry);
    entry.lastUsedAt = now();
  }

  function storeEntry(entry) {
    const articleKey = `${entry.accountKey}|${entry.articleId}`;
    const existing = index.get(articleKey);
    if (existing) { removeEntry(existing); stats.replaced += 1; }
    if (maxEntries <= 0 || entry.bytes > maxBytes) { stats.oversizeSkips += 1; return null; }
    cache.set(entry.key, entry);
    index.set(articleKey, entry);
    stats.bytes = (stats.bytes || 0) + entry.bytes;
    stats.stores += 1;
    while (cache.size > maxEntries || stats.bytes > maxBytes) {
      const oldestKey = cache.keys().next().value;
      const victim = cache.get(oldestKey);
      if (!victim) break;
      removeEntry(victim);
      stats.evictions += 1;
    }
    return index.get(articleKey) === entry ? entry : null;
  }

  function getPrefetchedReading(articleId, options = {}) {
    const id = Number(articleId);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    const accountKey = checkAccount();
    if (!accountKey || !enabledNow()) {
      if (cache.size || inflight.size) clearInternal("disabled");
      stats.misses += 1;
      return null;
    }
    const entry = index.get(`${accountKey}|${id}`);
    if (!entry) { stats.misses += 1; return null; }
    let stale = false;
    if (options.revision != null && normalizeReadingRevision(options.revision) !== entry.contentRevision) stale = true;
    if (!stale && ttlMs > 0 && now() - entry.createdAt > ttlMs) stale = true;
    if (!stale && typeof options.html === "string" && contentDigest(options.html) !== entry.htmlDigest) stale = true;
    if (!stale && options.title != null && String(options.title) !== entry.title) stale = true;
    if (!stale && options.baseUrl != null && String(options.baseUrl) !== entry.baseUrl) stale = true;
    if (!stale && typeof options.shownOriginal === "boolean" && options.shownOriginal !== entry.shownOriginal) stale = true;
    if (stale) {
      removeEntry(entry);
      stats.staleDiscards += 1;
      stats.misses += 1;
      return null;
    }
    touch(entry);
    stats.hits += 1;
    return entry;
  }

  function prefetchArticleReading(articleOrId, options = {}) {
    const id = Number(typeof articleOrId === "object" && articleOrId ? articleOrId.id : articleOrId);
    if (!Number.isSafeInteger(id) || id <= 0) return Promise.resolve(null);
    const accountKey = checkAccount();
    if (!accountKey || !enabledNow()) {
      stats.disabledSkips += 1;
      if (cache.size || inflight.size) clearInternal("disabled");
      return Promise.resolve(null);
    }
    const articleKey = `${accountKey}|${id}`;
    const existing = inflight.get(articleKey);
    if (existing && existing.epoch === epoch) return existing.promise;

    const startEpoch = epoch;
    const startVersion = versions.get(articleKey) || 0;
    const stale = () => {
      if (startEpoch !== epoch) return true;
      if ((versions.get(articleKey) || 0) !== startVersion) return true;
      if (checkAccount() !== accountKey) return true;
      return !enabledNow();
    };

    const record = { promise: null, epoch };
    const run = (async () => {
      if (isReaderMoving()) return null;
      stats.prefetchRequests += 1;
      let article = typeof articleOrId === "object" && articleOrId ? articleOrId : null;
      try {
        if (!article || typeof article.content !== "string") {
          const loaded = await readArticle(id);
          await waitForReaderIdle();
          if (stale()) { stats.staleDrops += 1; return null; }
          article = loaded || (article && typeof article.content === "string" ? article : null);
          if (!article) return null;
        }
        const html = typeof article.content === "string" ? article.content : "";
        if (!html) return null;
        const revision = normalizeReadingRevision(
          options.revision != null ? options.revision : await getRevision(id, article),
        );
        await waitForReaderIdle();
        if (stale()) { stats.staleDrops += 1; return null; }
        const key = `${accountKey}|${id}|${revision}`;
        const digest = contentDigest(html);
        const title = options.title != null ? String(options.title) : (article.titleText || article.title || "");
        const baseUrl = options.baseUrl != null ? String(options.baseUrl) : (article.fullTextBaseUrl || article.url || "");
        const shownOriginal = Boolean(article.shownOriginal);
        const cached = index.get(articleKey);
        const expired = cached && ttlMs > 0 && now() - cached.createdAt > ttlMs;
        if (cached && !expired && cached.key === key && cached.htmlDigest === digest &&
            cached.title === title && cached.baseUrl === baseUrl && cached.shownOriginal === shownOriginal) {
          touch(cached);
          stats.prefetchCacheHits += 1;
          return cached;
        }
        if (cached) removeEntry(cached);
        const parsed = await parseWithWorker({ html, baseUrl, title });
        await waitForReaderIdle();
        if (stale()) { stats.staleDrops += 1; return null; }
        const latest = normalizeReadingRevision(
          options.revision != null ? options.revision : await getRevision(id, article),
        );
        if (stale()) { stats.staleDrops += 1; return null; }
        if (latest !== revision) { stats.staleDrops += 1; return null; }
        const entry = {
          key,
          accountKey,
          articleId: id,
          contentRevision: revision,
          htmlDigest: digest,
          htmlLength: html.length,
          title,
          baseUrl,
          shownOriginal,
          operations: parsed.operations,
          metadata: parsed.metadata || {},
          createdAt: now(),
          lastUsedAt: now(),
          bytes: 0,
        };
        entry.bytes = measureBytes(entry);
        const stored = storeEntry(entry);
        if (!stored) return null;
        stats.prefetched += 1;
        return stored;
      } catch (error) {
        if (error?.code !== "PREFETCH_CANCELLED" && error?.code !== "ACCOUNT_CHANGED") stats.prefetchErrors += 1;
        return null;
      }
    })();
    record.promise = run;
    const cleanup = () => { if (inflight.get(articleKey) === record) inflight.delete(articleKey); };
    run.then(cleanup, cleanup);
    inflight.set(articleKey, record);
    return run;
  }

  function invalidateReadingPrefetch(articleId) {
    const id = Number(articleId);
    if (!Number.isSafeInteger(id) || id <= 0) {
      clearInternal("manual");
      return;
    }
    for (const [articleKey, entry] of [...index.entries()]) {
      if (entry.articleId === id) removeEntry(entry);
    }
    for (const articleKey of [...versions.keys()]) {
      if (articleKey.endsWith(`|${id}`)) versions.set(articleKey, (versions.get(articleKey) || 0) + 1);
    }
    const account = accountOk();
    if (account) {
      const articleKey = `${account}|${id}`;
      versions.set(articleKey, (versions.get(articleKey) || 0) + 1);
      inflight.delete(articleKey);
    }
    for (const [articleKey, record] of [...inflight.entries()]) {
      if (articleKey.endsWith(`|${id}`)) inflight.delete(articleKey);
    }
  }

  function clearReadingPrefetch() {
    clearInternal("manual");
  }

  function prefetchStats() {
    return {
      ...stats,
      bytes: stats.bytes || 0,
      entries: cache.size,
      maxEntries,
      maxBytes,
      enabled: enabledNow(),
      workerAlive: Boolean(prefetchWorker),
      pending: pendingCollects.size,
      inflight: inflight.size,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearInternal("manual");
    unsubscribeAccount?.();
    unsubscribeForeground?.();
  }

  return {
    getPrefetchedReading,
    prefetchArticleReading,
    invalidateReadingPrefetch,
    clearReadingPrefetch,
    stats: prefetchStats,
    dispose,
  };
}

export function replayPrefetchedReading(entry, {
  apply, onMetadata, onBatch, onDone, onError, shouldPause,
  immediateFirstBatch = true, maxOperations,
  firstBatchOperations = REVEAL_FIRST_BATCH, firstBatchMs = REVEAL_FIRST_BUDGET_MS,
} = {}, {
  schedule = defaultSchedule,
  unschedule = defaultUnschedule,
  now = defaultNow,
} = {}) {
  const operations = Array.isArray(entry?.operations) ? entry.operations : [];
  let cursor = 0, frame = null, cancelled = false, finished = false, paused = false, firstBatch = true;
  const isPaused = () => Boolean(shouldPause?.());
  const scheduleMount = () => { if (frame == null && !cancelled && !finished) frame = schedule(mount); };

  function complete() {
    if (cancelled || finished) return;
    finished = true;
    if (frame != null) { unschedule(frame); frame = null; }
    onDone?.();
  }

  function mount() {
    frame = null;
    if (cancelled || finished) return;
    const immediate = firstBatch && immediateFirstBatch && !isPaused();
    firstBatch = false;
    const explicitLimit = typeof maxOperations === "function" ? maxOperations() : maxOperations;
    const limit = immediate
      ? (explicitLimit == null ? firstBatchOperations : Math.min(explicitLimit, firstBatchOperations))
      : (explicitLimit == null ? REVEAL_BATCH : explicitLimit);
    const budget = immediate ? firstBatchMs : REVEAL_FRAME_BUDGET_MS;
    const startedAt = now();
    let count = 0;
    try {
      while (cursor < operations.length && count < limit && (count === 0 || now() - startedAt < budget)) {
        apply(operations[cursor++]);
        count += 1;
      }
      onBatch?.();
      if (cursor >= operations.length) { complete(); return; }
      if (isPaused()) { paused = true; return; }
      scheduleMount();
    } catch (error) { cancelled = true; onError?.(error); }
  }

  try {
    if (entry?.metadata) onMetadata?.(entry.metadata);
    const mountNow = firstBatch && immediateFirstBatch && !isPaused();
    if (mountNow) mount(); else scheduleMount();
  } catch (error) { cancelled = true; onError?.(error); }

  return {
    id: null,
    cached: true,
    cancel() {
      if (cancelled || finished) return;
      cancelled = true;
      if (frame != null) { unschedule(frame); frame = null; }
    },
    resume() {
      if (cancelled || finished || !paused || isPaused()) return;
      paused = false;
      scheduleMount();
    },
  };
}

const appAccountKey = () => {
  const auth = authState.get();
  return auth?.userId ? `${auth.serverUrl || ""}|${String(auth.userId)}` : "";
};

let revisionStorePromise = null;
const storeRevision = async (articleId) => {
  try {
    revisionStorePromise ||= import("../stores/articlesStore.js");
    const store = await revisionStorePromise;
    return normalizeReadingRevision(store.articleContentRevision.get()?.[String(articleId)] ?? 0);
  } catch {
    return 0;
  }
};

const appPrefetch = createReadingPrefetch({
  maxEntries: DEFAULT_MAX_ENTRIES,
  maxBytes: DEFAULT_MAX_BYTES,
  idleMs: DEFAULT_IDLE_MS,
  ttlMs: DEFAULT_TTL_MS,
  getAccount: appAccountKey,
  subscribeAccount: (listener) => authState.listen(listener),
  getRevision: (articleId) => storeRevision(articleId),
  isEnabled: () => effectivePerformanceTier.get() !== "extreme",
  foreground: runtimeForeground,
});

effectivePerformanceTier.listen((tier) => {
  if (tier === "extreme") appPrefetch.clearReadingPrefetch();
});

export const getPrefetchedReading = (...args) => appPrefetch.getPrefetchedReading(...args);
export const prefetchArticleReading = (...args) => appPrefetch.prefetchArticleReading(...args);
export const invalidateReadingPrefetch = (...args) => appPrefetch.invalidateReadingPrefetch(...args);
export const clearReadingPrefetch = (...args) => appPrefetch.clearReadingPrefetch(...args);

export function getReadingEngineStats() {
  const reading = getReadingWorkerStats();
  const prefetch = appPrefetch.stats();
  return {
    reading,
    prefetch,
    workerCreates: reading.workerCreates + prefetch.workerCreates,
    workerReuses: reading.workerReuses + prefetch.workerReuses,
    cache: { entries: prefetch.entries, bytes: prefetch.bytes, maxEntries: prefetch.maxEntries, maxBytes: prefetch.maxBytes },
  };
}
