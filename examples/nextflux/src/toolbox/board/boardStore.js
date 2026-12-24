import { clearBoardFullTextCache, loadBoardArticles, readBoardBody } from "./board-selection.js";
import { atom } from "nanostores";
import { settingsState } from "@/stores/settingsStore.js";
import { authState } from "@/stores/authStore.js";
import { syncCommitted } from "@/stores/syncStore.js";
import { markArticlesAsRead } from "@/stores/articlesStore.js";
import { streamChat } from "@/api/openai.js";
import { createAiSessionContext } from "../ai-session.js";
import { beginAiJob } from "../ai-jobs.js";
import { boardArticleIds, streamSmartDigest, startOfDay } from "./board.mjs";
import { generateBoard } from "./generate-board.js";
import { boardInputPolicy } from "../ai-context.mjs";
import { runtimeClosing } from "../foreground.js";
import { initializeBoardHistory, readBoardReport, reportHistory, saveBoardDigest, saveBoardSnapshot } from "./historyStore.js";

// The board for today, kept while the app runs.
// status: idle | ready (awaiting explicit generation) | loading | done | empty | error. While a newer board is being
// made, the previous one stays on screen with updating = true.
const EMPTY = {
  status: "idle", topics: [], articles: [], skipped: 0, total: 0, at: null, day: 0,
  ids: [], newCount: 0, freshIds: [], updating: false, unseen: false, error: "",
  kind: "today", historical: false, reportId: null, expiresAt: null,
  periodStart: null, periodEnd: null, newAvailableCount: 0,
};
export const board = atom({ ...EMPTY });
// The written digest of the current board. status: idle | streaming | done | error.
const DIGEST_EMPTY = { status: "idle", text: "", error: "", boardAt: null, phase: "idle", fullTextProgress: null, fullTextStats: null };
export const digest = atom({ ...DIGEST_EMPTY });
export const boardOpen = atom(false);
// What the board run sent and what the AI is sending back, live, for the
// page to show while it waits: { sent: [{ title, feedTitle }], skipped,
// thinking, text }. Cleared when a board is made.
export const boardStream = atom(null);
// An explicit action on the sources of one displayed board, never all of
// the articles that were sent to the AI for consideration.
const READ_EMPTY = { status: "idle", boardAt: null, count: 0, error: "" };
export const boardReadState = atom({ ...READ_EMPTY });

let run = null;
let runPromise = null;
let runDay = null;
// The article settings the running board is made under.
let runFilter = null;
// A pending settings change.
let settle = null;
// A sync finished that the board has not read yet (it was being made, its
// settings were settling, or it was closed and out of date).
let unsynced = false;
// One writer per immutable report (including a Today report opened from
// History). Neither the active route nor an article's read state owns it.
const digestRuns = new Map();
let readRun = null;
let selection = 0;
let todaySnapshot = null;
let todayDigest = null;
let snapshotSave = null;
const reportWrites = new Set();

function trackReportWrite(promise) {
  reportWrites.add(promise);
  void promise.catch(() => {}).finally(() => reportWrites.delete(promise));
  return promise;
}

const aiReady = () => Boolean(settingsState.get().aiApiKey);
const accountKey = () => `${authState.get().serverUrl || ""}|${authState.get().userId || ""}`;

// The settings that decide which articles a board is made from. A board made
// under other values is out of date, like one from another day.
const articleFilter = () => {
  const settings = settingsState.get();
  return `${Boolean(settings.showHiddenFeeds)}|${settings.hideDuplicateArticles !== false}|${settings.duplicateMatch || "either"}`;
};

function publishToday(state) {
  todaySnapshot = state;
  // The running day's work belongs to its snapshot. Completing it in the
  // background must not replace a historical report the reader selected.
  if (!board.get().historical) board.set(state);
}

function clearTodayDigest() {
  todayDigest = { ...DIGEST_EMPTY };
  if (!board.get().historical) digest.set(todayDigest);
}

const providerKey = (s) => JSON.stringify([s.aiBaseUrl, s.aiModel, s.aiApiProtocol || "chat-completions", s.aiReasoningEffort || "auto"]);
export function canResumeBoard(manual, configuration = settingsState.get(), filter = articleFilter()) {
  return manual?.day === startOfDay().getTime() && manual.filter === filter
    && (manual.done || manual.checkpoint?.done || manual.provider === providerKey(configuration));
}

function pauseToday(controller, message) {
  if (!controller || run !== controller) return;
  controller.abort();
  run = null;
  boardStream.set(null);
  const state = board.get().historical ? todaySnapshot : board.get();
  if (state?.status === "loading") publishToday({ ...state, status: "error", error: message });
  else if (state?.updating) publishToday({ ...state, updating: false, error: message });
}

// Builds today's board. With `onlyIfNew`, it does nothing unless today's
// unread articles include some the current board has not seen.
export function refreshBoard({ onlyIfNew = false, resumeId = null } = {}) {
  if (runtimeClosing.get() || !authState.get().userId) return Promise.resolve();
  // A second click can land while the cache is still being read, before the
  // page has a loading state. Reuse that request instead of aborting it and
  // charging for another analysis of the same day under the same settings.
  if (run && (onlyIfNew || (runDay === startOfDay().getTime() && runFilter === articleFilter()))) return runPromise;
  runPromise = generateTodayBoard({ onlyIfNew, resumeId });
  return runPromise;
}

async function generateTodayBoard({ onlyIfNew, resumeId }) {
  // The capacity and provider belong to this run. Saving AI settings while a
  // batch is streaming must not route its remaining work to a different model.
  const aiConfiguration = { ...settingsState.get() };
  const previous = board.get().historical ? todaySnapshot || { ...EMPTY } : board.get();
  // A visible refresh supersedes pending navigation. Restarting a hidden
  // day task for changed settings must leave the reader's history choice.
  if (!board.get().historical) selection += 1;
  // This run reads today's articles afresh.
  unsynced = false;
  run?.abort();
  const controller = new AbortController();
  run = controller;
  const account = accountKey();
  const live = () => run === controller && !controller.signal.aborted && accountKey() === account;
  const today = startOfDay().getTime();
  runDay = today;
  const filter = articleFilter();
  runFilter = filter;
  const keep = previous.status === "done" && previous.day === today && previous.filter === filter;
  // A failed board remembers the articles it tried, so a sync that brings
  // nothing new does not ask the AI again.
  const failed = previous.status === "error" && previous.day === today && previous.filter === filter;
  let all = [];
  let finish;
  let outcome = "error";
  try {
    const manager = await initializeBoardHistory({ refresh: false });
    if (!live() || !manager) return;
    const manual = resumeId ? await manager.getManual() : null;
    if (!live()) return;
    // Only the explicit Continue action can replay an interrupted request.
    // Reuse the exact prepared input, even for now-read or evicted articles.
    if (resumeId && (manual?.id !== resumeId || !canResumeBoard(manual, aiConfiguration, filter)
      || reportHistory.get().reports.some((report) => report.id === resumeId))) {
      throw new Error("上次进度已失效或设置已变，请查看历史报告或重新生成。");
    }
    if (!aiConfiguration.aiApiKey && !manual?.checkpoint.done) throw new Error("生成今日看板前，请先在设置中配置 AI 服务。");
    all = manual ? manual.checkpoint.articles : await loadBoardArticles(aiConfiguration, { today: true });
    if (!live()) return;
    const known = new Set(keep || failed ? previous.ids : []);
    const fresh = all.filter((article) => !known.has(article.id));
    // Nothing new: the finally below still reads a sync that landed meanwhile.
    if (onlyIfNew && (keep || failed) && !fresh.length) return;
    if (!all.length) {
      clearTodayDigest();
      publishToday({ ...EMPTY, status: "empty", at: Date.now(), day: today, filter });
      if (!board.get().historical && !readRun) boardReadState.set({ ...READ_EMPTY });
      return;
    }
    // A new overview changes only the visible digest, never an older writer.
    if (!keep) clearTodayDigest();
    publishToday(keep ? { ...previous, updating: true, error: "" } : { ...EMPTY, status: "loading", day: today, filter });
    const reportId = manual?.id || `today-${globalThis.crypto?.randomUUID?.() || Date.now() + "-" + Math.random().toString(36).slice(2)}`;
    const provider = providerKey(aiConfiguration);
    let completedAt = manual?.completedAt;
    const sessionContext = createAiSessionContext(aiConfiguration.aiBaseUrl);
    if (!manual?.checkpoint.done) finish = beginAiJob("board", () => pauseToday(controller, "今日总览生成已停止。"));
    const { articles, topics, cut } = await generateBoard({
      articles: all, signal: controller.signal, checkpoint: manual?.checkpoint,
      inputPolicy: manual?.checkpoint.inputPolicy ?? boardInputPolicy(aiConfiguration),
      onCheckpoint: (checkpoint) => {
        if (!live()) return;
        if (checkpoint.done) completedAt ??= Math.max(Date.now(), (previous.at || 0) + 1);
        const saving = trackReportWrite(manager.saveManual({ id: reportId, day: today, filter, provider, completedAt, checkpoint }));
        // No further paid calls follow a finished checkpoint. Still publish
        // the result and try the normal report write if staging it failed.
        return checkpoint.done ? saving.catch(() => {}) : saving;
      },
      stream: (messages, options) => streamChat(messages, { ...options, configuration: aiConfiguration, sessionContext }),
      onProgress: (progress) => { if (live()) boardStream.set(progress); },
    });
    if (!live()) return;
    boardStream.set(null);
    clearTodayDigest();
    const at = completedAt;
    publishToday({
      ...EMPTY,
      status: "done",
      topics,
      // The reply broke off, so later topics may be missing.
      cut,
      // Keep the original excerpts for the digest, including after a
      // reader marks these sources read or a later sync changes the cache.
      articles,
      skipped: 0,
      total: all.length,
      at, reportId, periodStart: today, periodEnd: at,
      day: today,
      filter,
      ids: all.map((article) => article.id),
      newCount: keep ? fresh.length : 0,
      // Articles new since the previous board, for the topic 新 marks.
      freshIds: keep ? fresh.map((article) => article.id) : [],
      unseen: !boardOpen.get(),
    });
    if (!board.get().historical && !readRun) boardReadState.set({ ...READ_EMPTY });
    // Publishing a successful board does not depend on history storage. A
    // storage failure is visible, while this session's result stays usable.
    try {
      const pending = trackReportWrite(saveBoardSnapshot(todaySnapshot).then((saved) => {
        if (!saved) throw new Error("当前账号无法保存这份报告。");
        return saved;
      }));
      snapshotSave = { reportId, promise: pending };
      const saved = await trackReportWrite(pending.then(async (report) => {
        await manager.clearManual(reportId);
        return report;
      }));
      if (live()) {
        publishToday({ ...todaySnapshot, expiresAt: saved.expiresAt });
        outcome = "done";
      }
    } catch (error) {
      if (live()) publishToday({ ...todaySnapshot, error: `看板已生成，历史保存失败：${error.message || "请重试"}` });
    }
  } catch (error) {
    if (!live()) return;
    const message = error?.message || "生成今日看板失败。";
    publishToday(keep
      ? { ...todaySnapshot, updating: false, error: message, raw: error?.raw ?? null }
      : { ...EMPTY, status: "error", error: message, raw: error?.raw ?? null, day: today, filter, ids: all.map((article) => article.id) });
    boardStream.set(null);
  } finally {
    finish?.(live() ? outcome : "cancelled");
    if (run === controller) {
      run = null;
      catchUp();
    }
  }
}

function rememberToday() {
  const state = board.get();
  if (!state.historical && (run || (state.status !== "idle" && state.status !== "loading"))) {
    todaySnapshot = { ...state, updating: Boolean(run && state.updating) };
    todayDigest = digest.get();
  }
}

function reportFilter(saved) {
  if (typeof saved.filter === "string") return saved.filter;
  // Version 1.24 saved the article settings inside the generation
  // fingerprint. Restore those reports without another provider call too.
  try {
    const values = JSON.parse(saved.fingerprint || "null");
    if (Array.isArray(values) && values[0] === "board-v2" && typeof values[3] === "boolean"
      && typeof values[4] === "boolean" && typeof values[5] === "string") {
      return `${values[3]}|${values[4]}|${values[5]}`;
    }
  } catch { /* A report with unknown settings remains available in history. */ }
  return null;
}

function reportSnapshot(saved, historical = true) {
  return { ...EMPTY, status: "done", historical, kind: saved.kind,
    reportId: saved.id, at: saved.completedAt,
    day: startOfDay(new Date(saved.kind === "today" ? saved.periodStart : saved.periodEnd)).getTime(),
    filter: reportFilter(saved),
    periodStart: saved.periodStart, periodEnd: saved.periodEnd, expiresAt: saved.expiresAt,
    topics: saved.topics, articles: saved.articles, ids: saved.articles.map((article) => article.id),
    total: saved.total, skipped: saved.skipped || 0, cut: Boolean(saved.cut),
  };
}

function reportDigest(saved) {
  const active = digestRuns.get(saved.id);
  if (active) return active.value;
  return { ...DIGEST_EMPTY, status: saved.digest ? "done" : "idle", phase: saved.digest ? "done" : "idle", text: saved.digest || "",
    sourceNumbers: Array.isArray(saved.digestSources) ? saved.digestSources : null,
    boardAt: saved.digest ? saved.completedAt : null };
}

async function restoreToday(live) {
  await initializeBoardHistory();
  if (!live()) return;
  const today = startOfDay().getTime();
  const candidates = reportHistory.get().reports.filter((report) => report.kind === "today"
    && report.periodStart === today && report.expiresAt > Date.now())
    .sort((a, b) => b.completedAt - a.completedAt);
  for (const candidate of candidates) {
    const saved = await readBoardReport(candidate.id);
    if (!live()) return;
    if (!saved || saved.kind !== "today" || saved.periodStart !== today || saved.expiresAt <= Date.now()
      || reportFilter(saved) !== articleFilter()) continue;
    todaySnapshot = reportSnapshot(saved, false);
    todayDigest = reportDigest(saved);
    board.set(todaySnapshot);
    digest.set(todayDigest);
    // New arrivals may have been synced while the app was not running. Read
    // the current cache for the update hint, keeping the restored report.
    unsynced = true;
    return;
  }
}

export async function showBoardReport(id) {
  const token = ++selection;
  const account = accountKey();
  const writing = digestRuns.get(id);
  const saved = await readBoardReport(id);
  if (token !== selection || accountKey() !== account) return;
  if (!saved || saved.expiresAt <= Date.now()) throw new Error("这份看板报告已过期或已删除。");
  rememberToday();
  if (!run) boardStream.set(null);
  board.set(reportSnapshot(saved));
  // A slow read may have captured the old digest just before its replacement
  // committed. Prefer the writer that finished during this navigation.
  digest.set(!digestRuns.has(id) && writing?.value.status === "done" ? writing.value : reportDigest(saved));
  if (!readRun) boardReadState.set({ ...READ_EMPTY });
  return saved;
}

export async function showTodayBoard() {
  const token = ++selection;
  const account = accountKey();
  const live = () => selection === token && accountKey() === account;
  if (board.get().historical) {
    board.set(todaySnapshot || { ...EMPTY });
    digest.set(digestRuns.get(todaySnapshot?.reportId)?.value ?? todayDigest ?? { ...DIGEST_EMPTY });
    if (!readRun) boardReadState.set({ ...READ_EMPTY });
  }
  if (!run && board.get().status === "idle") {
    try { await restoreToday(live); }
    catch (error) {
      if (live()) board.set({ ...EMPTY, status: "error", day: startOfDay().getTime(), filter: articleFilter(),
        error: `今日看板恢复失败：${error.message || "请重试"}` });
      return;
    }
    if (!live()) return;
  }
  const state = board.get();
  const stale = state.day !== startOfDay().getTime() || state.filter !== articleFilter();
  // Navigating back to a failed attempt is not consent to retry it. Keep
  // the error and let the explicit refresh/retry action start another call.
  if (!run && (state.status === "idle" || stale)) {
    const history = reportHistory.get();
    // A visit that previously only opened an archive or checked a background
    // task must not spend another AI request just to show the Today tab.
    if (history.reports.length || history.job || history.manual ||
        (history.pendingCount > 150 && settingsState.get().autoBoardEnabled !== false && aiReady())) {
      clearTodayDigest();
      publishToday({ ...EMPTY, status: "ready", day: startOfDay().getTime(), filter: articleFilter() });
      return;
    }
    return refreshBoard();
  }
  catchUp();
}

export async function openBoard(open = !boardOpen.get()) {
  boardOpen.set(open);
  // Closing only acknowledges the current view. Background interval work
  // owns its own queue and never changes this selection.
  if (!open) {
    selection += 1;
    if (board.get().newCount) board.set({ ...board.get(), newCount: 0, freshIds: [] });
    return;
  }
  board.set({ ...board.get(), unseen: false });
  // Only a deliberate visit to History should select or acknowledge an archive.
  return showTodayBoard();
}

// A successful sync only updates the manual today's-view hint. Automatic
// generation belongs exclusively to the interval report manager (>150).
let hintRun = null;
function catchUp() {
  if (!unsynced || run || settle || hintRun || !authState.get().userId) return;
  const state = board.get();
  if (state.status === "idle" || state.status === "ready" || state.historical) return;
  const account = accountKey();
  unsynced = false;
  const pending = loadBoardArticles(settingsState.get(), { today: true }).then((articles) => {
    if (accountKey() !== account || board.get().at !== state.at || board.get().historical) return;
    const known = new Set(state.ids);
    board.set({ ...board.get(), newAvailableCount: articles.filter((article) => !known.has(article.id)).length });
    todaySnapshot = board.get();
  }).catch(() => { /* the next successful sync or manual refresh reads again */ }).finally(() => {
    if (hintRun === pending) hintRun = null;
    if (unsynced) catchUp();
  });
  hintRun = pending;
}

// Freeze the sources of the displayed board at the click, not the set of
// candidates considered by the AI. Refreshing the board cannot widen an
// operation already in flight, and repeated clicks share the same action.
export function markBoardAsRead() {
  if (readRun) return readRun.promise;
  const state = board.get();
  if (state.status !== "done" || state.updating) return Promise.resolve(0);
  const ids = boardArticleIds(state.topics, state.articles);
  if (!ids.length) return Promise.resolve(0);
  const account = accountKey();
  const operation = {};
  readRun = operation;
  const live = () => readRun === operation && accountKey() === account;
  const sameBoard = () => board.get().articles === state.articles && board.get().at === state.at;
  boardReadState.set({ status: "saving", boardAt: state.at, count: 0, error: "" });
  operation.promise = (async () => {
    try {
      const count = await markArticlesAsRead(ids);
      if (live()) boardReadState.set(sameBoard()
        ? { status: "done", boardAt: state.at, count, error: "" }
        : { ...READ_EMPTY });
      return count;
    } catch (error) {
      const count = error?.markedCount || 0;
      if (live()) boardReadState.set(sameBoard()
        ? { status: "error", boardAt: state.at, count, error: error?.message || "标为已读失败，请重试。" }
        : { ...READ_EMPTY });
      return count;
    } finally {
      if (readRun === operation) readRun = null;
    }
  })();
  return operation.promise;
}

// A digest is written only when explicitly requested. Repeated presses and
// the same report opened in another tab join its existing stream/save.
export function writeDigest({ again = false } = {}) {
  const state = board.get();
  const id = state.reportId;
  if (runtimeClosing.get() || !authState.get().userId || state.status !== "done" || !id) return Promise.resolve();
  const active = digestRuns.get(id);
  if (active) return active.promise;
  const previous = digest.get();
  if (!again && previous.boardAt === state.at && previous.status === "done") return Promise.resolve();
  const controller = new AbortController();
  const account = accountKey();
  const task = { controller, value: { ...DIGEST_EMPTY, status: "streaming", phase: "fulltext", boardAt: state.at, reportId: id } };
  const live = () => digestRuns.get(id) === task && !controller.signal.aborted && accountKey() === account;
  const update = (patch) => {
    if (!live()) return;
    task.value = { ...task.value, ...patch };
    if (todaySnapshot?.reportId === id) todayDigest = task.value;
    if (board.get().reportId === id) digest.set(task.value);
  };
  task.stop = (error = "文章生成已停止。") => {
    if (!live() || task.value.status !== "streaming") return;
    update({ ...(previous.status === "done" ? previous : {}), status: "error", phase: "error", error });
    controller.abort();
    digestRuns.delete(id);
  };
  digestRuns.set(id, task);
  const label = `${state.kind === "interval" ? "时段报告" : "今日报告"} · ${new Date(state.at).toLocaleString("zh-CN")}`;
  const finish = beginAiJob("digest", () => task.stop(), label);
  update({});
  task.promise = generateDigest(state, task, live, update, finish);
  return task.promise;
}

async function generateDigest(state, task, live, update, finish) {
  const { reportId: id } = state;
  const initialSave = snapshotSave?.reportId === id ? snapshotSave.promise : null;
  let outcome = "error";
  try {
    let text = "";
    const configuration = { ...settingsState.get() };
    const sessionContext = createAiSessionContext(configuration.aiBaseUrl);
    let sources;
    await streamSmartDigest(state.topics, state.articles, {
      policy: boardInputPolicy(configuration), readBody: readBoardBody, live,
      onSources: numbers => {
        sources = numbers;
        update({ sourceNumbers: numbers });
      },
      stream: (messages, options) => streamChat(messages, { ...options, configuration, sessionContext }),
      signal: task.controller.signal,
      onProgress: (info) => {
        if (!live()) return;
        if (info.stage === "fulltext") {
          update({ phase: "fulltext", fullTextProgress: { completed: info.completed, total: info.total, fetched: info.fetched, cached: info.cached } });
        } else if (info.stage === "writing") {
          update({ phase: "writing", fullTextStats: { total: info.total, fetched: info.fetched, cached: info.cached } });
        }
      },
      onChunk: (chunk) => { text += chunk; update({ phase: "writing", text }); },
    });
    if (!live()) return;
    if (!text.trim()) throw new Error("AI 没有返回内容，请重新生成。");
    update({ status: "done", phase: "done" });
    // Once the text is complete, saving belongs to this report rather than
    // the visible tab or its stream controller. Closing or switching views
    // cannot discard it while the initial snapshot is still being written.
    const saving = trackReportWrite((async () => {
      await initialSave;
      if (live()) await saveBoardDigest(id, text, sources, state.at);
    })());
    try {
      await saving;
      outcome = "done";
    }
    catch (error) {
      update({ error: `文章已生成，历史保存失败：${error.message || "请重试"}` });
    }
  } catch (error) {
    update({ status: "error", phase: "error", error: error?.message || "生成文章失败。" });
  } finally {
    finish(live() ? outcome : "cancelled");
    if (digestRuns.get(id) === task) digestRuns.delete(id);
  }
}

// The runtime can close while a manual view is generating or persisting.
// Stop streams first, then drain already-started report writes so the host's
// flush acknowledgement never precedes these writes.
export async function flushBoardWork() {
  selection += 1;
  pauseToday(run, "今日总览生成已暂停。");
  for (const task of digestRuns.values()) task.stop("文章生成已暂停，请重试。");
  const results = await Promise.allSettled([...reportWrites]);
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

function reset() {
  run?.abort();
  run = null;
  runPromise = null;
  runDay = null;
  for (const task of digestRuns.values()) task.controller.abort();
  digestRuns.clear();
  clearBoardFullTextCache();
  board.set({ ...EMPTY });
  boardStream.set(null);
  digest.set({ ...DIGEST_EMPTY });
  readRun = null;
  selection += 1;
  todaySnapshot = null; todayDigest = null;
  snapshotSave = null;
  unsynced = false;
  clearTimeout(settle); settle = null;
  boardReadState.set({ ...READ_EMPTY });
  boardOpen.set(false);
}

// Another account (or none) must never see this account's board.
let account = accountKey();
authState.listen(() => {
  if (accountKey() === account) return;
  account = accountKey();
  reset();
});

// Only a committed cache snapshot can introduce new articles. A failed
// request or read-status refresh must not trigger either board generation.
syncCommitted.listen((event) => {
  if (event?.outcome !== "committed" || !authState.get().userId) return;
  unsynced = true;
  catchUp();
});

// Settings changed while the board is open (from the settings sheet over
// it): the board on screen follows them once they settle, so flipping
// through the options asks the AI once, and flipping back asks nothing.
const SETTLE_MS = 600;
let lastFilter = articleFilter();
settingsState.listen(() => {
  const filter = articleFilter();
  if (filter === lastFilter) return;
  lastFilter = filter;
  clearTimeout(settle);
  settle = setTimeout(() => {
    settle = null;
    const visible = board.get();
    const state = visible.historical ? todaySnapshot : visible;
    if (!state || (!run && (state.status === "idle" || state.status === "ready" || visible.historical || reportHistory.get().manual)) || !authState.get().userId) return;
    const made = run ? runFilter : state.filter;
    // An open board follows at once; a closed one waits to be opened.
    if ((made !== articleFilter() || state.day !== startOfDay().getTime()) && boardOpen.get()) refreshBoard();
    // Back to the settings the board was made under: only what a sync
    // meanwhile brought in, after the board being made, if any.
    else catchUp();
  }, SETTLE_MS);
});
