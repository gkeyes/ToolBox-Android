import { atom } from "nanostores";
import { settingsState } from "../stores/settingsStore.js";
import { claimAutoSync, notificationOptionsForSync } from "../stores/syncStore.js";
import { toast } from "sonner";
import { backgroundHealth, backgroundIntervalMs } from "./background-policy.mjs";
import { continuousSync, nativeTimerEffective } from "./background-state.js";
import { runtimeForeground, runtimeClosing } from "./foreground.js";
import { checkWatchedFeeds } from "./feed-notifications.js";
import { aiJobs, aiRuntime, aiNoticeBlocked, watchAiJobs } from "./ai-jobs.js";

export { continuousSync };
export const backgroundSyncHealth = atom(backgroundHealth());
const TIMER_KEY = "nextflux.sync";
const STATE_KEY = "nextflux.background-sync.v1";
const HEALTH_KEY = "nextflux.background-sync.health.v1";
let sessionId = null;
let initialized = false;
let backgroundRun = null;
let sessionRevision = 0;
let sessionChange = Promise.resolve();

// Serialize start, stop and restore, never the network sync itself. A stop
// must be able to invalidate a still-pending sync before its response lands.
function changeSession(action) {
  const pending = sessionChange.then(action);
  sessionChange = pending.catch(() => {});
  return pending;
}

function invalidateSession(keepTimer = false) {
  sessionRevision++;
  backgroundRun = null;
  lastActivity = null;
  activityWrite = Promise.resolve();
  timerRevision++;
  if (!keepTimer) registeredTimer = null;
  nativeTimerEffective.set(false);
}

function interrupted(message, keepTimer = false) {
  invalidateSession(keepTimer);
  if (continuousSync.get() && !runtimeClosing.get()) setHealth({ type: "interrupted", message });
}
let observedInterval = null;
let timerWrite = Promise.resolve();
let timerRevision = 0;
let registeredTimer = null;
let legacyActivity = false;
let lastActivity = null;
let activityWrite = Promise.resolve();
let healthWrite = Promise.resolve();
const eventWork = new Set();

function trackWork(work) {
  eventWork.add(work);
  void work.finally(() => eventWork.delete(work)).catch(() => {});
  return work;
}

function toolbox() { return globalThis.window?.ToolBox; }
function api() { return toolbox()?.background; }
function storage() { return toolbox()?.storage; }
function intervalMs() { return backgroundIntervalMs(settingsState.get().syncInterval); }

function formatClock(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "--:--";
  return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

// RuntimeBackgroundTimers waits one interval after registration and after each
// native emission, independently of how long the JS sync takes. Correct drift
// on firedAt, advancing whole intervals if the result spans an extra tick.
function nextNativeTick(now = Date.now()) {
  if (!registeredTimer || !nativeTimerEffective.get()) return null;
  const { anchor, interval } = registeredTimer;
  const elapsed = Math.max(0, now - anchor);
  const next = anchor + (Math.floor(elapsed / interval) + 1) * interval;
  return Number.isSafeInteger(next) && next > now ? next : null;
}

// Serialize schedule corrections behind genuine results so an older summary
// can never land after a newer one. Corrections carry no outcome event.
function queueActivity(write) {
  activityWrite = activityWrite.then(write).catch(() => false);
  return activityWrite;
}

function correctEstimate() {
  const revision = sessionRevision;
  return queueActivity(async () => {
    const receipt = lastActivity;
    if (!receipt || revision !== sessionRevision || runtimeClosing.get()) return;
    const nextRunAt = nextNativeTick();
    if (nextRunAt === null || nextRunAt === receipt.nextRunAt) return;
    await api().updateActivity({ ...receipt.request, nextRunAt });
    receipt.nextRunAt = nextRunAt;
  });
}

async function publishTaskStatus(text, detail, updatedAt, outcome, stillCurrent) {
  const host = api();
  if (!sessionId || typeof host?.updateActivity !== "function") return false;
  const request = { sessionId, text, detail, updatedAt };
  // A pending interval replacement invalidates the old estimate immediately.
  if (!registeredTimer) await timerWrite.catch(() => {});
  return queueActivity(async () => {
    if (!stillCurrent()) return false;
    lastActivity = null;
    if (!legacyActivity) {
      const nextRunAt = nextNativeTick();
      try {
        await host.updateActivity({ ...request, outcome, ...(nextRunAt === null ? {} : { nextRunAt }) });
        if (stillCurrent()) lastActivity = { request, nextRunAt };
        return true;
      } catch (error) {
        // Older hosts reject unknown fields before calling the native handler.
        if (error?.code !== "INVALID_REQUEST" || !stillCurrent()) return false;
      }
    }
    await host.updateActivity(request);
    legacyActivity = true;
    return true;
  });
}

async function publishBackgroundStatus(result, stillCurrent) {
  const updatedAt = Date.parse(result.committedAt || "") || Date.now();
  const newEntryCount = Math.max(0, Number(result?.newEntryCount) || 0);
  const unreadCount = Math.max(0, Number(result?.unreadCount) || 0);
  const primaryText = result?.initialSync
    ? `${formatClock(updatedAt)} 已同步 · 首次完成`
    : newEntryCount > 0
      ? `${formatClock(updatedAt)} 已同步 · 新增 ${newEntryCount} 条`
      : `${formatClock(updatedAt)} 已同步 · 暂无更新`;
  return publishTaskStatus(primaryText, `未读 ${unreadCount} 条`, updatedAt, "success", stillCurrent);
}

// Notifications and persisted diagnostics must not contain server responses,
// article titles, account data or raw exception text.
function failureDetail(error) {
  switch (error?.code) {
    case "NETWORK_TIMEOUT": return "服务器响应超时";
    case "NETWORK_UNAVAILABLE": return "网络不可用，请检查连接";
    case "PERMISSION_DENIED": return "请检查小工具权限";
    case "CACHE_COMMIT_UNCERTAIN": return "暂时无法确认缓存写入结果";
    case "HTTP_ERROR": return "服务器请求失败，请检查登录状态与权限";
    default: return "后台同步失败，请打开阅读器查看";
  }
}

async function readEnabledIntent() {
  if (!storage()?.get) return false;
  const saved = await storage().get(STATE_KEY);
  return saved?.enabled === true;
}

async function writeEnabledIntent(enabled) {
  if (!storage()?.set) throw new Error("当前 ToolBox 不支持保存后台同步状态。");
  await storage().set(STATE_KEY, { enabled: Boolean(enabled) });
}

async function restoreHealth() {
  if (!storage()?.get) return;
  const saved = await storage().get(HEALTH_KEY).catch(() => null);
  if (saved && typeof saved === "object" && !Array.isArray(saved)) {
    backgroundSyncHealth.set(backgroundHealth(saved));
  }
}

function setHealth(event, now = Date.now()) {
  const next = backgroundHealth(backgroundSyncHealth.get(), event, now, intervalMs());
  next.nextRunAt = next.enabled ? nextNativeTick(now) : null;
  backgroundSyncHealth.set(next);
  healthWrite = healthWrite.catch(() => {}).then(() => storage()?.set?.(HEALTH_KEY, next));
  void healthWrite.catch(() => {});
  return next;
}

// ToolBox has one session per tool. Calling start again *changes* its restore
// flags, so all ownership transfers run in the same queue as RSS timer changes.
const transient = { restoreAfterProcessDeath: false, restoreAfterReboot: false };
let temporaryId = null;
let pendingNotices = 0;
const needsLease = () => aiJobs.get().length > 0 && settingsState.get().aiBackground === true && !runtimeClosing.get();
const aiLabels = { today: "今日合并", bulk: "全部未读整理", summary: "文章摘要", board: "看板分析", digest: "长文", interval: "时段报告" };

async function releaseTemporary() {
  if (!temporaryId) return;
  try { await api().stop(temporaryId); }
  catch (error) {
    if (error?.code !== "NOT_FOUND") {
      aiRuntime.set("releaseFailed");
      return;
    }
  }
  temporaryId = null;
}

async function reconcileAi(verify = false) {
  if (runtimeClosing.get()) return releaseTemporary();
  if (continuousSync.get()) {
    aiRuntime.set(aiJobs.get().length && sessionId ? "shared" : needsLease() ? "unavailable" : "idle");
    return;
  }
  if (!needsLease()) {
    // Stopping the last session can destroy the WebView. A different job may
    // have finished during the preceding RPC and queued its own notification.
    if (pendingNotices) return;
    await releaseTemporary();
    if (!temporaryId) aiRuntime.set("idle");
    return;
  }
  try {
    if (verify && temporaryId && !await api().status(temporaryId)) {
      // Respect a manual stop in ToolBox. Do not immediately restart it.
      temporaryId = null;
      aiRuntime.set("unavailable");
      return;
    }
    if (!temporaryId) {
      if (aiRuntime.get() === "unavailable") return;
      aiRuntime.set("starting");
      temporaryId = (await api().start(transient)).sessionId;
      if (runtimeClosing.get()) return releaseTemporary();
    }
    if (!needsLease()) {
      // The event queued while start was pending will notify before release.
      return;
    }
    aiRuntime.set("active");
    if (api().updateActivity) {
      await api().updateActivity({ sessionId: temporaryId, text: `${aiJobs.get().length} 项 AI 任务进行中`,
        detail: "打开 NextFlux 查看或停止", updatedAt: Date.now() }).catch(() => {});
    }
  } catch {
    aiRuntime.set("unavailable");
    if (runtimeForeground.get()) toast.error("仅在 NextFlux 内切页可继续。请检查 ToolBox 后台保障和小工具后台权限。");
  }
}

function queueAi(completed, current, verify = false) {
  // Decide at completion, not after an unrelated native RPC eventually settles.
  const notify = Object.hasOwn(aiLabels, completed) && settingsState.get().aiCompletionAlerts === true && !runtimeForeground.get();
  if (notify) pendingNotices++;
  return trackWork(changeSession(async () => {
    if (notify) {
      try {
        if (current() && !runtimeClosing.get() && !runtimeForeground.get() && settingsState.get().aiCompletionAlerts === true) {
          await toolbox().notifications.post(`ai-${completed}`, `${aiLabels[completed]}已完成`, "打开 NextFlux 查看结果。");
          if (current()) aiNoticeBlocked.set(false);
        }
      } catch { if (current()) aiNoticeBlocked.set(true); }
      finally { pendingNotices--; }
    }
    await reconcileAi(verify);
  }));
}

async function ensureSession() {
  const sessions = await api().listSessions();
  const existing = sessions.find(item => item.sessionId === sessionId) || sessions[0];
  if (existing && !temporaryId && existing.restoreAfterReboot !== false && existing.restoreAfterProcessDeath !== false) {
    sessionId = existing.sessionId;
    return sessionId;
  }
  const session = await api().start({
    restoreAfterProcessDeath: true,
    restoreAfterReboot: true,
  });
  sessionId = session.sessionId;
  temporaryId = null;
  return sessionId;
}

async function refreshTimer() {
  if (!sessionId) return null;
  const interval = intervalMs();
  observedInterval = String(settingsState.get().syncInterval ?? "");
  const revision = ++timerRevision;
  registeredTimer = null;
  nativeTimerEffective.set(false);
  const write = timerWrite.catch(() => {}).then(async () => {
    if (revision !== timerRevision) return null;
    try {
      await api().setTimer(TIMER_KEY, interval);
    } catch (error) {
      // Only the latest choice may report failure or invalidate the session.
      if (revision !== timerRevision) return null;
      throw error;
    }
    if (revision !== timerRevision) return null;
    registeredTimer = { interval, anchor: Date.now() };
    nativeTimerEffective.set(true);
    if (backgroundSyncHealth.get().enabled) setHealth();
    return interval;
  });
  timerWrite = write;
  return write;
}

async function verifyNativeSession() {
  if (!continuousSync.get() || !sessionId) { nativeTimerEffective.set(false); return false; }
  const revision = sessionRevision;
  const timer = timerRevision;
  const id = sessionId;
  try {
    const current = await api().status(id);
    if (revision !== sessionRevision || timer !== timerRevision || sessionId !== id) return false;
    if (!current) {
      sessionId = null;
      if (aiJobs.get().length) aiRuntime.set("unavailable");
      interrupted("后台会话已结束，前台同步会继续。");
      return false;
    }
    return true;
  } catch {
    if (revision === sessionRevision && timer === timerRevision && id === sessionId) {
      // A later tick can verify the existing native timer again.
      interrupted("暂时无法确认后台会话，前台同步会继续。", true);
    }
    return false;
  }
}

async function runBackgroundSync(reason) {
  if (!continuousSync.get() || runtimeClosing.get()) return false;
  if (backgroundRun) return backgroundRun;
  const scheduled = claimAutoSync({ background: true });
  if (!scheduled) {
    // An offline or already-covered tick still advances the native timer.
    if (reason === "timer" && backgroundSyncHealth.get().nextRunAt !== nextNativeTick()) {
      setHealth();
      await correctEstimate();
    }
    return false;
  }
  const revision = sessionRevision;
  const stillCurrent = () => revision === sessionRevision && continuousSync.get() && !runtimeClosing.get();
  const attemptAt = Date.now();
  setHealth({ type: "attempt", reason }, attemptAt);
  backgroundRun = (async () => {
    let result;
    try {
      result = await scheduled;
    } catch (error) {
      if (!stillCurrent()) return false;
      if (["SYNC_PREEMPTED", "ACCOUNT_CHANGED", "CANCELLED", "ERR_CANCELED", "SESSION_ENDED"].includes(error?.code) || error?.name === "AbortError") {
        setHealth({ type: "deferred", message: error?.code === "SYNC_PREEMPTED" ? "后台同步已让位给明确的前台操作。" : "本次后台同步已取消。" });
        return false;
      }
      const updatedAt = Date.now();
      const detail = failureDetail(error);
      setHealth({ type: "failure", message: detail }, updatedAt);
      await publishTaskStatus(`${formatClock(updatedAt)} 同步失败 · 将自动重试`, detail, updatedAt, "failure", stillCurrent);
      return false;
    }
    if (!stillCurrent()) return false;
    if (result?.outcome !== "committed") {
      setHealth({ type: "deferred", message: "本次同步未提交。" });
      return false;
    }
    setHealth({ type: "success" });
    await publishBackgroundStatus(result, stillCurrent);
    if (!stillCurrent()) return false;
    try {
      await checkWatchedFeeds({ ...notificationOptionsForSync(result, false), stillCurrent });
    } catch { /* Notification failures cannot turn a committed sync into a failure. */ }
    return true;
  })().finally(() => { if (revision === sessionRevision) backgroundRun = null; });
  return backgroundRun;
}

async function restoreContinuousSync() {
  invalidateSession();
  await healthWrite.catch(() => {});
  await restoreHealth();
  const enabled = await readEnabledIntent();
  if (!enabled) {
    sessionId = null;
    continuousSync.set(false);
    nativeTimerEffective.set(false);
    setHealth({ type: "stopped" });
    return false;
  }
  continuousSync.set(true);
  await ensureSession();
  await refreshTimer();
  setHealth({ type: "enabled" });
  return true;
}

async function initializeBackgroundWork() {
  if (!initialized) watchAiJobs(queueAi);
  if (!api()) return;
  if (!initialized) {
    initialized = true;
    api().onTimer((event) => {
      const timer = registeredTimer;
      if (!timer || event.key !== TIMER_KEY || !continuousSync.get() || runtimeClosing.get()) return;
      const firedAt = Number.isSafeInteger(event.firedAt) ? event.firedAt : Date.now();
      if (firedAt < timer.anchor) return;
      const work = verifyNativeSession().then((valid) => {
        if (!valid || registeredTimer !== timer || firedAt < timer.anchor || runtimeClosing.get()) return false;
        timer.anchor = firedAt;
        nativeTimerEffective.set(true);
        return runBackgroundSync("timer");
      });
      trackWork(work);
    });
    api().onRestore(() => {
      if (runtimeClosing.get()) return;
      const work = (async () => {
        try {
          if (await changeSession(restoreContinuousSync) && !runtimeClosing.get()) await runBackgroundSync("restore");
        } catch {
          sessionId = null;
          nativeTimerEffective.set(false);
          interrupted("后台定时器恢复失败，前台同步会继续。");
        }
      })();
      trackWork(work);
    });
    settingsState.listen((value, previous) => {
      if (value?.aiBackground !== previous?.aiBackground) {
        if (value.aiBackground === true) aiRuntime.set("idle");
        void queueAi();
      }
      if (value?.aiCompletionAlerts !== previous?.aiCompletionAlerts) aiNoticeBlocked.set(false);
      const nextInterval = String(value?.syncInterval ?? "");
      if (nextInterval === observedInterval) return;
      observedInterval = nextInterval;
      if (!continuousSync.get() || runtimeClosing.get()) return;
      const revision = sessionRevision;
      const work = refreshTimer().then(interval => interval && correctEstimate()).catch(() => {
        if (revision !== sessionRevision) return;
        interrupted("后台同步间隔未更新，前台同步会继续。");
        toast.error("后台同步间隔未更新，请重开后台同步。前台同步不受影响。");
      });
      trackWork(work);
    });
    runtimeForeground.listen((visible) => {
      if (visible && continuousSync.get() && !runtimeClosing.get()) trackWork(verifyNativeSession());
      else if (visible && temporaryId) void queueAi(null, null, true);
    });
  }
  try {
    await restoreContinuousSync();
    // A tool reload can preserve the native session while discarding JS.
    // A transient AI lease must never silently become a sync subscription.
    if (!continuousSync.get() && !temporaryId && settingsState.get().aiBackground === true) {
      const sessions = await api().listSessions().catch(() => []);
      temporaryId = sessions.find(s => s.restoreAfterProcessDeath === false && s.restoreAfterReboot === false)?.sessionId || null;
      if (temporaryId || aiJobs.get().length) await reconcileAi();
    }
  } catch {
    sessionId = null;
    nativeTimerEffective.set(false);
    interrupted("后台定时器未恢复，前台同步会继续。");
  }
}

export function initializeBackground() {
  return trackWork(changeSession(initializeBackgroundWork));
}

export function startContinuousSync() {
  return trackWork(changeSession(startContinuousSyncWork).then(() => {
    // The switch controls the native session. It must be usable while the first
    // network request is still running, including on a slow connection.
    if (continuousSync.get()) trackWork(runBackgroundSync("start"));
  }));
}

async function startContinuousSyncWork() {
  if (!api()) throw new Error("当前 ToolBox 不支持后台同步。");
  invalidateSession();
  try {
    await ensureSession();
    await refreshTimer();
    await writeEnabledIntent(true);
    continuousSync.set(true);
    setHealth({ type: "enabled" });
    await reconcileAi();
  } catch {
    try {
      await api().cancelTimer(TIMER_KEY);
    } catch { /* Ignore cleanup failures after a failed start. */ }
    continuousSync.set(false);
    if (sessionId || temporaryId) await relinquishSync();
    invalidateSession();
    setHealth({ type: "stopped" });
    throw new Error("后台同步启动失败。请开启 ToolBox 后台保障和小工具后台运行权限。");
  }
}

export function stopContinuousSync() {
  return trackWork(changeSession(stopContinuousSyncWork));
}

async function relinquishSync() {
  if (sessionId && pendingNotices && !needsLease() && !runtimeClosing.get()) {
    // The timer is already cancelled. Let the final queued notice close it.
    temporaryId = sessionId;
    sessionId = null;
    return;
  }
  if (needsLease()) {
    try {
      temporaryId = (await api().start(transient)).sessionId;
      sessionId = null;
      await reconcileAi();
      return;
    } catch { aiRuntime.set("unavailable"); }
  }
  const id = sessionId || temporaryId;
  const sessions = id ? [{ sessionId: id }] : await api().listSessions().catch(() => []);
  sessionId = temporaryId = null;
  for (const session of sessions) {
    try { await api().stop(session.sessionId); }
    catch (error) {
      if (error?.code !== "NOT_FOUND") {
        temporaryId = session.sessionId;
        aiRuntime.set("releaseFailed");
        throw error;
      }
    }
  }
  if (!needsLease()) aiRuntime.set("idle");
}

async function stopContinuousSyncWork() {
  if (!api()) return;
  await writeEnabledIntent(false);
  continuousSync.set(false);
  invalidateSession();
  await timerWrite.catch(() => {});
  let cleanupError = null;
  try {
    await api().cancelTimer(TIMER_KEY);
  } catch (error) {
    if (error?.code !== "NOT_FOUND") cleanupError = error;
  }
  try { await relinquishSync(); } catch (error) { cleanupError ||= error; }
  setHealth({ type: "stopped" });
  if (cleanupError) throw cleanupError;
}

export async function flushBackgroundWork() {
  await Promise.allSettled([timerWrite, backgroundRun, ...eventWork]);
  await healthWrite;
}

export { runBackgroundSync };
