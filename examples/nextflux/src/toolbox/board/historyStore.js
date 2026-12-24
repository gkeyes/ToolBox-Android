import { clearBoardFullTextCache, loadBoardArticles, readBoardBody } from "./board-selection.js";
import { atom } from "nanostores";
import { authState } from "@/stores/authStore.js";
import { settingsState } from "@/stores/settingsStore.js";
import { syncCommitted } from "@/stores/syncStore.js";
import { getArticleIds, getCachedArticleMetadata, getLastSyncTime } from "@/db/storage.js";
import { streamChat } from "@/api/openai.js";
import { createAiSessionContext } from "../ai-session.js";
import { beginAiJob } from "../ai-jobs.js";
import { runtimeClosing, runtimeForeground } from "../foreground.js";
import { boardArticleIds, streamSmartDigest } from "./board.mjs";
import { generateBoard } from "./generate-board.js";
import { boardInputPolicy } from "../ai-context.mjs";
import { createReportManager } from "./report-manager.mjs";
import { createReportStorage } from "./report-storage.mjs";

const EMPTY = { status: "ready", reports: [], pendingCount: 0, job: null, error: "" };
export const reportHistory = atom({ ...EMPTY });
const accountKey = (auth = authState.get()) => auth.userId ? `${auth.serverUrl}|${auth.userId}` : "";
let context = null;
let retired = Promise.resolve();
const syncEvents = new Set();

function config() {
  const s = { ...settingsState.get() };
  // One context per background job: analysis batches and the digest share it,
  // while a later job starts a new conversation.
  const sessionContext = createAiSessionContext(s.aiBaseUrl);
  return { enabled: s.autoBoardEnabled !== false, aiReady: Boolean(s.aiApiKey),
    // Validate only inside the manager's guarded generation step. An invalid
    // reserve must not break module startup, sync journaling or settings changes.
    get inputPolicy() { return boardInputPolicy(s); },
    stream: (messages, options) => streamChat(messages, { ...options, configuration: s, sessionContext }),
    fingerprint: JSON.stringify(["board-v2", s.aiBaseUrl, s.aiModel, Boolean(s.showHiddenFeeds),
      s.hideDuplicateArticles !== false, s.duplicateMatch || "either",
      ...(s.aiApiProtocol === "responses" ? ["responses"] : [])]) };
}
function reportError(error, key = accountKey()) {
  if (error?.name === "AbortError" || !key || accountKey() !== key) return;
  reportHistory.set({ ...reportHistory.get(), error: error?.message || "看板历史暂时无法读取，请重试。" });
}
export async function initializeBoardHistory({ refresh = true } = {}) {
  const key = accountKey();
  if (!key) return null;
  if (context?.key === key && context.failed) {
    const previous = context;
    context = null;
    retired = retired.catch(() => {}).then(() => previous.manager?.dispose());
  }
  if (context?.key === key) {
    const current = context;
    await current.ready;
    if (context !== current || accountKey() !== key) return null;
    if (refresh) await current.manager.refresh();
    return context === current && accountKey() === key ? current.manager : null;
  }
  const current = { key, manager: null, ready: null };
  context = current;
  reportHistory.set({ ...EMPTY, status: "loading" });
  current.ready = (async () => {
    // Capture the reading baseline before the concurrently opening reader can sync.
    const baselineAt = getLastSyncTime()?.getTime() ?? Date.now();
    const [knownIds] = await Promise.all([getArticleIds(), retired.catch(() => {})]);
    const storage = globalThis.window?.ToolBox?.storage ?? globalThis.ToolBox?.storage;
    if (!storage) throw new Error("请在 ToolBox 中打开看板历史。");
    const repository = await createReportStorage(storage, key);
    current.manager = createReportManager({ repository, selectArticles: (ids) => loadBoardArticles(settingsState.get(), { ids }), configuration: config,
      recoverIds: async (through) => (await getCachedArticleMetadata({ filter: "unread" }))
        .filter((row) => Date.parse(row.created_at || "") > through).map((row) => row.id),
      generate: generateBoard,
      beginInterval: (stop) => beginAiJob("interval", stop),
      writeDigest: async (result, signal, publish, stream, policy, onSources) => {
        let text = "";
        await streamSmartDigest(result.topics, result.articles, {
          policy, readBody: readBoardBody, stream, onSources, live: () => context === current && accountKey() === key,
          signal, onChunk: (chunk) => { text += chunk; publish(text); },
        });
        return text;
      },
      onChange: (state) => { if (context === current && accountKey() === key) reportHistory.set(state); },
    });
    if (context !== current || accountKey() !== key) return;
    await current.manager.initialize({ baselineAt, knownIds });
    if (context !== current || accountKey() !== key) return;
    if (runtimeClosing.get()) await current.manager.pause();
    else void current.manager.resume().catch((error) => reportError(error, key));
  })();
  try { await current.ready; } catch (failure) {
    current.failed = true;
    if (context === current) reportHistory.set({ ...EMPTY, status: "error", error: failure.message });
    throw failure;
  }
  return context === current ? current.manager : null;
}

async function manualReport(retry) {
  const key = accountKey();
  const expectedJobId = retry ? reportHistory.get().job?.id : undefined;
  if (retry && !expectedJobId) return null;
  const manager = await initializeBoardHistory();
  if (!manager || runtimeClosing.get() || accountKey() !== key) return null;
  if (!config().aiReady && reportHistory.get().job?.stage !== "complete") { reportError(new Error("请先在设置中配置 AI 服务。")); return null; }
  await manager.resume({ autoStart: false });
  if (runtimeClosing.get() || accountKey() !== key) return null;
  return manager.start({ force: true, retry, expectedJobId });
}
export const generatePendingReport = () => manualReport(false);
export const retryPendingReport = () => manualReport(true);
export async function readBoardReport(id) { return (await initializeBoardHistory())?.readReport(id) ?? null; }
export async function markBoardReportSeen(id) { await (await initializeBoardHistory())?.markReportSeen(id); }
export async function deleteBoardReport(id) { await (await initializeBoardHistory())?.removeReport(id); }
export async function saveBoardSnapshot(state, text = "") {
  const manager = await initializeBoardHistory();
  if (!manager) return null;
  const report = {
    id: state.reportId || `today-${state.at}`, kind: state.kind || "today",
    periodStart: state.periodStart ?? state.day, periodEnd: state.periodEnd ?? state.at,
    completedAt: state.at, total: state.total, skipped: state.skipped || 0,
    includedCount: boardArticleIds(state.topics, state.articles).length,
    articles: state.articles, topics: state.topics, cut: Boolean(state.cut), digest: text,
    filter: state.filter,
    fingerprint: config().fingerprint,
  };
  return manager.saveReport(report);
}
export async function saveBoardDigest(id, text, sources, expectedAt) {
  const manager = await initializeBoardHistory();
  const saved = await manager?.saveDigest(id, text, sources, expectedAt);
  if (!saved) throw new Error("这份看板报告已过期、已删除或已变更。");
  return saved;
}
export async function flushBoardHistory() {
  const failures = [];
  const pause = async () => {
    const current = context;
    try { await current?.ready; await current?.manager?.pause(); }
    catch (error) { failures.push(error); }
  };
  await pause();
  // A cache commit publishes its event synchronously but journaling it is
  // asynchronous. Drain those observers before acknowledging runtime close.
  while (syncEvents.size) {
    const results = await Promise.allSettled([...syncEvents]);
    failures.push(...results.filter((result) => result.status === "rejected").map((result) => result.reason));
  }
  await pause();
  try { await retired; } catch (error) { failures.push(error); }
  if (failures.length) throw failures[0];
}
// logout changes auth before awaiting its cleanup. The listener has already
// retired the old manager, so the credential/cache cleanup can await this too.
export async function clearBoardHistory() { await retired; }

let account = accountKey();
authState.listen(() => {
  const next = accountKey();
  if (next === account) return;
  account = next;
  const previous = context;
  context = null;
  // Stop the old transport synchronously before any work can populate the
  // next account's article body cache. Disposal also drains outstanding writes.
  const disposing = previous?.manager?.dispose({ clear: true });
  clearBoardFullTextCache();
  reportHistory.set({ ...EMPTY });
  if (previous) retired = retired.catch(() => {}).then(async () => {
    await previous.ready.catch(() => {});
    await (disposing ?? previous.manager?.dispose({ clear: true }));
  });
  if (next) void initializeBoardHistory().catch((error) => reportError(error, next));
});
syncCommitted.listen((event) => {
  if (!event || !accountKey()) return;
  const key = accountKey();
  const observing = initializeBoardHistory({ refresh: false }).then((manager) => {
    if (accountKey() === key) return manager?.onSync(event);
  });
  syncEvents.add(observing);
  void observing.catch((error) => reportError(error, key)).finally(() => syncEvents.delete(observing));
});
// Capacity is frozen in each generation checkpoint. Changing it should affect
// the next report, not abort and replay an in-flight provider request.
const lifecycleConfig = () => {
  const { enabled, aiReady, fingerprint } = config();
  return JSON.stringify({ enabled, aiReady, fingerprint });
};
let lastConfig = lifecycleConfig();
settingsState.listen(() => {
  const value = lifecycleConfig();
  if (value === lastConfig) return;
  lastConfig = value;
  const current = context;
  if (!current) return;
  void current.ready.then(async () => {
    if (context !== current) return;
    await current.manager.pause();
    if (!runtimeClosing.get() && config().enabled) await current.manager.resume();
  }).catch((error) => reportError(error, current.key));
});
runtimeClosing.listen((closing) => {
  const key = accountKey();
  if (closing) void flushBoardHistory().catch((error) => reportError(error, key));
});
runtimeForeground.listen((foreground) => {
  const key = accountKey();
  if (!foreground || !key || runtimeClosing.get()) return;
  void initializeBoardHistory().then((manager) => {
    if (accountKey() === key && !runtimeClosing.get()) return manager?.resume();
  }).catch((error) => reportError(error, key));
});
