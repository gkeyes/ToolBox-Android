import { cachedBodyText } from "../cache-metadata.js";

export const FULLTEXT_SUFFICIENT_CHARS = 400;
export const FULLTEXT_TIMEOUT_MS = 8000;
export const FULLTEXT_CONCURRENCY = 3;

const TRUNCATION_TAIL = /(?:\.{3}|…|\[…\]|阅读全文|查看原文|继续阅读|点击阅读|展开全文|read\s+more|continue\s+reading|full\s+story|view\s+original)\s*[>»→]*$/i;

/**
 * Returns true when the cached RSS body looks incomplete or truncated and
 * should be enriched via automatic full-text fetching.
 */
export function needsFullText(cachedText) {
  const text = String(cachedText || "").trim();
  if (!text) return true;
  if (TRUNCATION_TAIL.test(text)) return true;
  if (text.length < FULLTEXT_SUFFICIENT_CHARS) return true;
  return false;
}

/**
 * Runs an async worker over `items` with bounded concurrency, preserving item
 * order in the returned array and stopping promptly when `signal` aborts.
 */
export async function runWithConcurrency(items, concurrency, worker, signal) {
  const list = Array.from(items);
  if (!list.length) return [];
  const limit = Math.max(1, Math.min(Number(concurrency) || 1, list.length));
  const results = new Array(list.length);
  let cursor = 0;

  const next = async () => {
    while (cursor < list.length) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const index = cursor++;
      results[index] = await worker(list[index], index);
    }
  };

  await Promise.all(Array.from({ length: limit }, () => next()));
  return results;
}

function withTimeoutSignal(parentSignal, timeoutMs) {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(parentSignal?.reason);
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason);
      return { signal: controller.signal, cleanup: () => {} };
    }
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }
  const timer = timeoutMs > 0
    ? setTimeout(() => controller.abort(new DOMException("Full-text fetch timed out", "TimeoutError")), timeoutMs)
    : null;
  return {
    signal: controller.signal,
    cleanup() {
      if (timer !== null) clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener("abort", onParentAbort);
    },
  };
}

export function raceWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    void Promise.resolve(promise).catch(() => {});
    return Promise.reject(signal.reason || new DOMException("Aborted", "AbortError"));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason || new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(promise).then(
      (value) => { signal.removeEventListener("abort", onAbort); resolve(value); },
      (error) => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}

function sliceLimit(text, limit) {
  return Number.isFinite(limit) ? text.slice(0, Math.max(0, limit)) : text;
}

/**
 * Creates a session-cached full-text reader for board analysis and digests.
 * 1. Uses local cached body immediately when it already contains full text.
 * 2. Automatically fetches full text (Miniflux + Defuddle) when the cached RSS
 *    body is short or looks truncated, with timeout and graceful fallback.
 */
export function createBoardFullTextReader({
  getCached,
  fetchFullText,
  timeoutMs = FULLTEXT_TIMEOUT_MS,
  maxCache = 200,
  maxCacheBytes = 4 * 1024 * 1024,
} = {}) {
  const cache = new Map();

  // Budget retained UTF-16 text, never the result returned to the caller.
  let retained = 0;
  function remove(key) {
    const previous = cache.get(key);
    if (!previous) return;
    retained -= previous.bytes;
    cache.delete(key);
  }
  const remember = (key, entry) => {
    remove(key);
    const bytes = 2 * (key.length + entry.text.length);
    if (bytes > maxCacheBytes || maxCache <= 0) return;
    while (cache.size && (cache.size >= maxCache || retained + bytes > maxCacheBytes)) {
      remove(cache.keys().next().value);
    }
    cache.set(key, { ...entry, bytes });
    retained += bytes;
  };

  async function readDetailed(article, limit = Infinity, { signal, fetch = true } = {}) {
    if (!article?.id) return { text: "", source: "preview" };
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

    const cacheKey = `${article.id}|${article.url || ""}`;
    const memo = cache.get(cacheKey);
    if (memo && (!fetch || memo.attemptedFetch || !needsFullText(memo.text))) {
      cache.delete(cacheKey);
      cache.set(cacheKey, memo);
      return { text: sliceLimit(memo.text, limit), source: memo.source };
    }

    let cachedText = memo?.text || "";
    if (!memo) {
      try {
        const cached = getCached ? await getCached(article, Infinity) : null;
        if (cached && cached.id === article.id && (!article.url || !cached.url || cached.url === article.url)) {
          cachedText = cachedBodyText(cached.content, Infinity);
        }
      } catch (error) {
        if (error?.name === "AbortError" || error?.code === "ACCOUNT_CHANGED") throw error;
      }
    }

    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

    if (!needsFullText(cachedText) || !fetch || !fetchFullText || !article.url) {
      const source = cachedText && cachedText.length > (article.excerpt || "").length ? "cached" : "preview";
      if (cachedText) remember(cacheKey, { text: cachedText, source, attemptedFetch: false });
      return { text: sliceLimit(cachedText, limit), source };
    }

    const { signal: fetchSignal, cleanup } = withTimeoutSignal(signal, timeoutMs);
    try {
      const fetched = await raceWithSignal(fetchFullText(article, { signal: fetchSignal }), fetchSignal);
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const fetchedText = fetched?.content ? cachedBodyText(fetched.content, Infinity) : "";
      if (fetchedText.length > cachedText.length) {
        remember(cacheKey, { text: fetchedText, source: "fetched", attemptedFetch: true });
        return { text: sliceLimit(fetchedText, limit), source: "fetched" };
      }
    } catch (error) {
      if (signal?.aborted || error?.code === "ACCOUNT_CHANGED") throw error;
      // Timeout or network error: gracefully fall back to cached content.
    } finally {
      cleanup();
    }

    const fallbackSource = cachedText && cachedText.length > (article.excerpt || "").length ? "cached" : "preview";
    if (cachedText) remember(cacheKey, { text: cachedText, source: fallbackSource, attemptedFetch: true });
    return { text: sliceLimit(cachedText, limit), source: fallbackSource };
  }

  return {
    readDetailed,
    async read(article, limit = Infinity, options = {}) {
      const result = await readDetailed(article, limit, options);
      options?.onResult?.(result);
      return result.text;
    },
    clear() {
      cache.clear();
      retained = 0;
    },
  };
}
