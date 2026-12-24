import "./index.css";
import "./compact-controls.css";
import { initializePreferences, flushPreferences } from "./toolbox/preferences.js";
import { installLinkHandling } from "./toolbox/actions.js";
import { runtimeForeground, runtimeClosing, hostPerformanceMode, hostPerformanceTier } from "./toolbox/foreground.js";
import { bindAiAccount } from "./toolbox/ai-jobs.js";
import { installTouchPressCompat } from "./toolbox/touch-press.js";

// Before anything renders, so the first tap on any button is covered.
installTouchPressCompat();

let startupStage = "连接 ToolBox";

async function boot() {
  if (!window.ToolBox) throw new Error("请在 ToolBox 中导入并打开此小工具。");
  await window.ToolBox.ready();
  const validPerformanceTiers = new Set(["full", "frosted", "light", "extreme"]);
  window.ToolBox.runtime.onStateChanged((snapshot) => {
    runtimeClosing.set(snapshot.closing);
    runtimeForeground.set(snapshot.foreground && !snapshot.closing);
    const tier = validPerformanceTiers.has(snapshot.performanceTier)
      ? snapshot.performanceTier
      : (snapshot.performanceMode ? "light" : "full");
    hostPerformanceTier.set(tier);
    hostPerformanceMode.set(tier === "light" || tier === "extreme");
  });
  window.ToolBox.runtime.registerFlushHandler(async () => {
    // Stores must read the restored preference engine, including during early exit.
    await initializePreferences();
    const [{ flushSyncWork }, { flushBackgroundWork }, { flushBoardHistory }, { flushBoardWork }, { flushReadingPosition }, { flushToday }, { flushBacklog }, { flushSummaries }] = await Promise.all([
      import("./stores/syncStore.js"), import("./toolbox/background.js"), import("./toolbox/board/historyStore.js"),
      import("./toolbox/board/boardStore.js"), import("./stores/readingPosition.js"), import("./stores/todayStore.js"),
      import("./toolbox/backlog/storage.mjs"), import("./stores/aiStore.js"),
    ]);
    // Abort AI work and save its checkpoint while the existing sync writers
    // drain; closing must not wait for a provider to finish generating text.
    const settle = (tasks) => Promise.allSettled(tasks.map((task) => Promise.resolve().then(() => task())));
    const work = await settle([flushReadingPosition, flushBoardWork, flushBoardHistory, flushSyncWork, flushBackgroundWork, flushToday, flushBacklog, flushSummaries]);
    // The final RSS commit may enqueue history work during that first drain.
    // Drain it again before preferences, even when another cleanup failed.
    work.push(...await settle([flushBoardHistory]));
    work.push(...await settle([flushPreferences]));
    const failure = work.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  });
  startupStage = "恢复设置";
  await initializePreferences();
  startupStage = "恢复登录信息";
  const { restoreAuth, authState } = await import("./stores/authStore.js");
  await restoreAuth();
  bindAiAccount(authState);
  const { initializeArticleCache } = await import("./db/storage.js");
  const auth = authState.get();
  if (auth.userId) {
    startupStage = "恢复阅读缓存";
    const startedAt = performance.now();
    const splashStatus = document.getElementById("splash-status");
    const onProgress = ({ stage, count } = {}) => {
      if (!splashStatus || performance.now() - startedAt < 250) return;
      if (stage === "migrate") {
        splashStatus.textContent = count > 0
          ? `正在升级本地阅读索引（已处理 ${count} 篇）…`
          : "正在升级本地阅读索引…";
      }
    };
    await initializeArticleCache({ serverUrl: auth.serverUrl, userId: String(auth.userId) }, { onProgress });
    // The history journal owns its recoverable error state. A failed report
    // recovery must still let the reader open its already restored articles.
    try {
      const { initializeBoardHistory } = await import("./toolbox/board/historyStore.js");
      void initializeBoardHistory().catch(() => {});
    } catch { /* The history screen offers recovery without blocking reading. */ }
    if (!window.location.hash || window.location.hash === "#") {
      window.location.replace(`${window.location.pathname}${window.location.search}#/today`);
    }
  }
  startupStage = "打开阅读界面";
  installLinkHandling();
  await import("./render.jsx");
  // A full-text test cut short last time left its rule on the server.
  if (auth.userId) {
    Promise.all([import("./toolbox/fulltext-adapter/rollbacks.js"), import("./api/miniflux.js")])
      .then(([{ replayRollbacks }, { default: api }]) => replayRollbacks({ auth: authState.get(), api }))
      .catch(() => {});
  }
}
boot().catch((error) => {
  document.getElementById("splash-screen")?.remove();
  const root = document.getElementById("root");
  const box = document.createElement("section");
  box.className = "toolbox-start-error";
  const title = document.createElement("h1");
  title.textContent = "NextFlux 暂时无法打开";
  const text = document.createElement("p");
  const cacheErrors = {
    UNSUPPORTED: "当前环境不支持阅读缓存，请检查 Android System WebView 后重试。",
    CACHE_INVALID: "阅读缓存无法恢复。请保留数据，重开工具再试。",
    CACHE_COMMIT_UNCERTAIN: "暂时无法确认缓存是否已保存。请重开工具恢复已保存的数据。",
    ACCOUNT_CHANGED: "登录信息与阅读缓存不符，请换回原账号重试。",
    CACHE_WORKER_ERROR: "阅读缓存启动失败，请更新 Android System WebView 后重试。",
    CACHE_WORKER_MESSAGE_ERROR: "无法读取缓存处理结果，请重开工具再试。",
  };
  const safeCodes = new Set([
    ...Object.keys(cacheErrors), "INVALID_REQUEST", "INVALID_SESSION", "WRONG_ORIGIN", "NOT_MAIN_FRAME",
    "NOT_DECLARED", "PERMISSION_DENIED", "SYSTEM_PERMISSION_DENIED", "BUSY", "QUOTA_EXCEEDED",
    "CANCELLED", "SESSION_ENDED", "NOT_FOUND", "DUPLICATE_TASK", "NETWORK_BLOCKED",
    "NETWORK_UNAVAILABLE", "NETWORK_TIMEOUT", "INTERNAL_ERROR",
  ]);
  const safeNames = new Set(["TypeError", "RangeError", "SyntaxError", "SecurityError", "NotSupportedError", "QuotaExceededError"]);
  const code = safeCodes.has(error?.code) ? error.code : safeNames.has(error?.name) ? error.name : "UNKNOWN";
  let advice = "请保留现有数据，重开工具再试。";
  if (code === "PERMISSION_DENIED") {
    advice = startupStage === "恢复登录信息"
      ? "请在小工具权限中开启安全存储后重试。"
      : "请在小工具权限中检查存储和安全存储后重试。";
  } else if (code === "SYSTEM_PERMISSION_DENIED") {
    advice = "请在系统设置中检查 ToolBox 权限后重试。";
  } else if (code === "NOT_DECLARED" || (code === "UNSUPPORTED" && startupStage !== "恢复阅读缓存")) {
    advice = "版本不兼容，请更新 ToolBox 和 NextFlux 后重试。";
  } else if (code === "QUOTA_EXCEEDED" || code === "QuotaExceededError") {
    advice = "存储额度不足，请检查小工具的存储用量后重试。";
  } else if (startupStage === "恢复阅读缓存" && cacheErrors[code]) {
    advice = cacheErrors[code];
  }
  text.textContent = !window.ToolBox
    ? "请在 ToolBox 中导入并打开此小工具。"
    : `${startupStage}失败（${code}）。${advice}`;
  const retry = document.createElement("button");
  retry.textContent = "重试";
  retry.onclick = () => location.reload();
  box.append(title, text, retry);
  root.replaceChildren(box);
});
