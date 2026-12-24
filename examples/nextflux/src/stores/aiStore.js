import { atom, computed } from "nanostores";
import { authState } from "./authStore.js";
import { beginAiJob } from "../toolbox/ai-jobs.js";
import { runtimeClosing } from "../toolbox/foreground.js";
import {
  SUMMARY_LIFETIME, SUMMARY_LIMIT, summaryAccountKey, summarySourceKey,
  readSummaryCache, writeSummaryCache, clearSummaryCache, flushSummaryCache,
} from "../toolbox/summary-cache.mjs";

// Views subscribe; neither closing a portal nor unmounting a reader owns a run.
export const aiSummaries = atom({});
export const summaryAccount = computed(authState, summaryAccountKey);
const runs = new Map();
const fresh = item => item.at <= Date.now() && Date.now() - item.at < SUMMARY_LIFETIME;

function publish(id, state) {
  const states = { ...aiSummaries.get(), [id]: state };
  if (!state.loading) {
    const settled = Object.keys(states).filter(key => !states[key].loading && key !== id);
    settled.sort((a, b) => states[b].at - states[a].at);
    for (const key of settled.slice(SUMMARY_LIMIT - 1)) delete states[key];
  }
  aiSummaries.set(states);
}

export function clearSummary(articleId) {
  if (runs.has(String(articleId))) return;
  const states = { ...aiSummaries.get() };
  delete states[articleId];
  aiSummaries.set(states);
}

export const stopArticleSummary = articleId => runs.get(String(articleId))?.stop();

export function clearAllSummaries() {
  for (const run of [...runs.values()]) run.stop();
  aiSummaries.set({});
}
summaryAccount.listen(clearAllSummaries);

export function forgetSummaries(auth) {
  const key = summaryAccountKey(auth);
  if (key && key === summaryAccount.get()) clearAllSummaries();
  if (key) return clearSummaryCache(key);
}

export function flushSummaries() {
  if (runtimeClosing.get()) for (const run of [...runs.values()]) run.stop();
  return flushSummaryCache();
}

// Reserve the slot synchronously, including the async fingerprint/cache check.
// The stream function is the reader's existing filtered, permission-bound API.
export function openArticleSummary(input, stream, { regenerate = false } = {}) {
  // Capture exactly what the user selected. The async cache lookup must not
  // digest one version of a mutable row and later send a different version.
  const { id: articleId, feedId, title, titleText, url, content } = input;
  const article = { id: articleId, feedId, title, titleText, url, content };
  const id = String(articleId);
  if (!/^\d+$/.test(id) || runtimeClosing.get()) return;
  const active = runs.get(id);
  if (active) return active.article.title === article.title && active.article.url === article.url &&
    active.article.feedId === article.feedId && active.article.content === article.content;
  const previous = aiSummaries.get()[id];
  if (!regenerate && previous && !previous.source) return true;
  const account = summaryAccount.get();
  if (!account) return;

  const controller = new AbortController();
  const run = { article, stop: () => settle("cancelled") };
  let finish, source, frame, text = "";
  const current = () => runs.get(id) === run;
  const live = () => current() && summaryAccount.get() === account && !runtimeClosing.get();
  const progress = () => {
    frame = undefined;
    if (live()) publish(id, { loading: true, summary: text, error: null });
  };

  function retire() {
    runs.delete(id);
    if (frame !== undefined) cancelAnimationFrame(frame);
  }

  function settle(status, error = null) {
    if (!current()) return;
    // Revoke callbacks before abort: some transports report cancellation inline.
    retire();
    if (status === "cancelled") controller.abort();
    const state = { source, at: Date.now(), loading: false, summary: error ? null : text, error };
    if (status === "cancelled") state.interrupted = true;
    if (status === "done") {
      // Queue persistence before publishing; a subscriber may start another
      // run or log out. Detached WebViews may be destroyed as soon as we finish.
      writeSummaryCache(account, id, source, text).then(() => finish("done"), () => {
        if (aiSummaries.get()[id] === state) publish(id, { ...state, unsaved: true });
        finish("error");
      });
    }
    if (summaryAccount.get() === account) publish(id, state);
    if (status !== "done") finish?.(status);
  }

  const callbacks = {
    signal: controller.signal,
    onChunk(chunk) {
      if (!live()) return;
      text += chunk;
      if (frame === undefined) frame = requestAnimationFrame(progress);
    },
    onDone() {
      if (!live()) return;
      if (text.trim()) settle("done");
      else settle("error", "模型未返回摘要，请重试。");
    },
    onError(error) {
      if (!live()) return;
      if (error?.code === "CANCELLED") run.stop();
      else settle("error", error?.message || "摘要生成失败，请重试。");
    },
  };

  async function start() {
    try {
      source = await summarySourceKey(article);
      if (!live()) return;
      if (!regenerate) {
        if (previous?.source === source && fresh(previous)) {
          retire();
          publish(id, previous);
          return;
        }
        const { hit, changed } = await readSummaryCache(account, id, source);
        if (!live()) return;
        if (hit || changed || (previous && fresh(previous))) {
          retire();
          publish(id, hit ? { ...hit, loading: false, error: null, interrupted: hit.summary === null }
            : { source, at: Date.now(), loading: false, summary: null, error: "文章内容已变化，请重新生成摘要。" });
          return;
        }
      }
      finish = beginAiJob("summary", run.stop, article.titleText || article.title);
      // A registry observer can synchronously request stop during registration.
      if (!current()) { finish("cancelled"); return; }
      if (!live()) { run.stop(); return; }
      await writeSummaryCache(account, id, source, null);
    } catch {
      if (live()) settle("error", "摘要缓存暂不可用，未发送 AI 请求。请重试。");
      return;
    }
    if (!live()) return;
    try { await stream(article, callbacks); }
    catch (error) { callbacks.onError(error); }
  }

  runs.set(id, run);
  progress();
  void start();
  return true;
}
