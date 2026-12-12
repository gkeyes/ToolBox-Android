(function () {
  "use strict";

  const API_ROOT = "https://api.github.com";
  const API_VERSION = "2026-03-10";
  // Keep in sync with manifest.json "version" (checked by watcher-reliability tests).
  const TOOL_VERSION = "1.2.0";
  const USER_AGENT = `ToolBox-GitHub-Actions-Watcher/${TOOL_VERSION}`;
  const STORAGE_KEY = "github-actions-watcher-state-v1";
  const TOKEN_KEY = "github-actions-watcher-token";
  const POLL_TIMER = "github-actions-watcher-poll";
  const CLOCK_TIMER = "github-actions-watcher-clock";
  const CLOCK_INTERVAL_MS = 10_000;
  const TERMINAL_HOLD_MS = 120_000;
  const model = window.GitHubWatcherModel;
  const reliability = window.GitHubWatcherReliability;
  const REQUEST_TIMEOUT_MS = 15_000;
  const POLL_DEADLINE_MS = 60_000;
  let activePoll = null;
  let timingWork = null;
  let nextTimingAt = 0;
  let discoveryQueue = [];
  let lastDiscoveryAt = 0;
  let lastActiveSweepAt = 0;
  let lastFrontPageAt = 0;
  let activeCursor = 0;
  // Anonymous quota is 60 requests/hour: alternate polls only re-read tracked runs.
  let anonymousPollCount = 0;
  // Anonymous full polls have one list page: alternate front page and discovery queue.
  let lastAnonymousListRead = null;
  // Requests actually spent by the last anonymous full and light polls. Large runs
  // page their jobs (100 per request), so the interval adapts to the measured cost.
  const ANONYMOUS_HOURLY_BUDGET = 50;
  const anonymousCost = { full: 3, light: 1 };
  let requestCount = 0;
  // Consecutive secondary-limit responses without Retry-After back off exponentially.
  let secondaryLimitStrikes = 0;
  let generation = 0;
  const discoveryVisited = new Set();
  let clockSessionId = null;
  let legacyActivityHost = null;
  let activitySequence = 0;
  let bootPromise = null;
  let resumeInFlight = null;
  let restorePending = false;
  const terminalPosts = new Map();
  const unavailableRuns = new Map();

  async function bounded(value, lease, timeout = 20_000) {
    if (lease) return lease.wait(value, timeout);
    const operation = new reliability.Lease(timeout);
    try { return await operation.wait(value); } finally { operation.invalidate(); }
  }

  function retireWork() {
    generation += 1;
    state.liveInFlight = false;
    discoveryVisited.clear();
    terminalPosts.clear();
    unavailableRuns.clear();
    activePoll?.invalidate();
    timingWork?.invalidate();
    activePoll = null;
    timingWork = null;
    state.pollInFlight = false;
    state.pollStartedAt = null;
    discoveryQueue = [];
    lastDiscoveryAt = 0;
    lastActiveSweepAt = 0;
    lastFrontPageAt = 0;
    lastAnonymousListRead = null;
    anonymousCost.full = 3;
    anonymousCost.light = 1;
    secondaryLimitStrikes = 0;
    clockSessionId = null;
  }

  const state = {
    ready: false,
    busy: false,
    monitoring: false,
    sessionId: null,
    liveActive: false,
    repository: null,
    workflows: [],
    branches: [],
    branchCatalogComplete: false,
    discoveryRuns: [],
    config: null,
    runs: [],
    jobsByRun: {},
    timingModels: {},
    progressByRun: {},
    trackedRunKeys: [],
    terminalStates: {},
    watchStartedAt: null,
    lastPollAt: null,
    lastAttemptAt: null,
    lastNotificationAt: null,
    nextPollAt: null,
    rateRemaining: null,
    rateResetAt: null,
    warning: null,
    warningMessage: "",
    hasToken: false,
    token: null,
    tokenError: "",
    pollInFlight: false,
    pollStartedAt: null,
    liveInFlight: false
  };

  const $ = (id) => document.getElementById(id);
  const toolbox = () => window.ToolBox;
  let toastTimer = null;
  let foregroundClock = null;
  let runtimeForeground = false;
  let runtimeClosing = false;
  let pollCompletion = null;
  const backgroundClockWork = new Set();
  const userActions = new Set();
  let dirtyRevision = 0;
  let savedRevision = 0;
  let writeInFlight = null;
  let lastSavedSnapshot = null;
  let liveSignature = null;
  let loadingView = { visible: false, title: "", detail: "" };
  function trackUserAction(run) {
    if (runtimeClosing) return;
    const work = Promise.resolve().then(run);
    userActions.add(work);
    void work.finally(() => userActions.delete(work)).catch(() => {});
  }
  // Presentation-only preferences never change background tracking or timing keys.
  const viewState = { selectedRunKey: null, detailsRunKey: null, jobsSignature: null, activeSignature: null, recentSignature: null, historyExpanded: false };


  function cleanText(value) {
    return String(value ?? "")
      .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      ;
  }

  function headerValue(headers, name) {
    const target = name.toLowerCase();
    for (const [key, value] of Object.entries(headers || {})) {
      if (key.toLowerCase() === target) return String(value);
    }
    return null;
  }

  function createError(kind, message, status) {
    const error = new Error(message);
    error.kind = kind;
    error.status = status;
    return error;
  }

  function errorLabel(error) {
    if (error?.kind === "invalid_token") return error.message?.includes("未保存") ? error.message : "Token 无效，请检查后重试";
    if (error?.kind === "permission") return "Token 缺少目标仓库的 Actions: read 权限";
    if (error?.kind === "not_found") return "仓库不存在，或当前 Token 无权读取";
    if (error?.kind === "rate_limit") return "GitHub API 额度已用尽，正在等待恢复";
    if (error?.kind === "offline") return "网络暂时不可用，后台守望会继续重试";
    if (error?.code) return `${error.code}: ${error.message || "调用失败"}`;
    return cleanText(error?.message || error || "未知错误");
  }

  function showToast(message) {
    if (!runtimeForeground) return;
    const node = $("toast");
    node.textContent = cleanText(message);
    node.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { node.hidden = true; }, 2800);
  }

  function setLoading(visible, title, detail) {
    loadingView = { visible, title: title || loadingView.title, detail: detail || loadingView.detail };
    if (!runtimeForeground) return;
    $("loading-overlay").hidden = !visible;
    if (title) $("loading-title").textContent = title;
    if (detail) $("loading-detail").textContent = detail;
  }

  function setBusy(value) {
    state.busy = value;
    if (!runtimeForeground) return;
    // Busy only locks setup and session controls; viewing controls on the
    // dashboard keep their own state (refresh also waits for an in-flight poll).
    document.querySelectorAll("#setup-screen button, #stop-watching").forEach((button) => {
      button.disabled = value || button.dataset.forceDisabled === "true";
    });
    $("refresh-now").disabled = value || state.pollInFlight || (state.rateRemaining === 0 && state.rateResetAt > Date.now());
    $("branch-select").disabled = value || document.querySelector('input[name="branch-mode"]:checked')?.value === "all";
    updateStartButton();
  }

  function formatClock(value) {
    if (!Number.isFinite(value)) return "--";
    return new Intl.DateTimeFormat("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    }).format(new Date(value));
  }

  function formatStatusClock(value) {
    if (!Number.isFinite(value)) return "--:--";
    return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value));
  }

  function formatDuration(milliseconds, compact = false) {
    if (!Number.isFinite(milliseconds) || milliseconds < 0) return "--";
    const totalSeconds = Math.floor(milliseconds / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (compact) {
      if (hours) return `${hours}时${minutes}分`;
      if (minutes) return `${minutes}分${seconds}秒`;
      return `${seconds}秒`;
    }
    return [hours, minutes, seconds].map((value) => String(value).padStart(2, "0")).join(":");
  }

  function runStatus(run) {
    return run?.status === "completed" ? run.conclusion : run?.status;
  }

  function resultLabel(run) {
    const value = runStatus(run);
    const labels = {
      in_progress: "运行中",
      queued: "排队中",
      waiting: "等待中",
      pending: "等待中",
      requested: "已请求",
      success: "成功",
      failure: "失败",
      timed_out: "超时",
      cancelled: "已取消",
      skipped: "已跳过",
      neutral: "中立",
      action_required: "需要处理",
      stale: "已过期"
    };
    return labels[value] || "已结束";
  }

  function isActiveRun(run) {
    return model.ACTIVE_STATUSES.has(run?.status);
  }

  function configWorkflowName(run) {
    return state.config?.workflowNames?.[String(run.workflow_id)] || run.name || run.display_title || "GitHub Actions";
  }

  function timingKey(run) {
    return `${run.workflow_id}:${run.head_branch || ""}:${run.event || ""}`;
  }

  function persistableJobs() {
    const keep = new Set(state.runs.filter(isActiveRun).map(model.runKey));
    const primary = chooseDisplayedRun();
    if (primary) keep.add(model.runKey(primary));
    return Object.fromEntries(Object.entries(state.jobsByRun).filter(([key]) => keep.has(key)));
  }

  function persistableRuns() {
    const unique = new Map();
    for (const run of [...state.runs.filter(isActiveRun), ...state.runs]) {
      unique.set(model.runKey(run), run);
    }
    return [...unique.values()];
  }

  function persistableState() {
    return {
        repository: state.repository,
        workflows: state.workflows,
        branches: state.branches,
        branchCatalogComplete: state.branchCatalogComplete,
        config: state.config,
        monitoring: state.monitoring,
        sessionId: state.sessionId,
        liveActive: state.liveActive,
        runs: persistableRuns(),
        jobsByRun: persistableJobs(),
        timingModels: state.timingModels,
        progressByRun: state.progressByRun,
        trackedRunKeys: state.trackedRunKeys,
        terminalStates: state.terminalStates,
        watchStartedAt: state.watchStartedAt,
        lastPollAt: state.lastPollAt,
        lastAttemptAt: state.lastAttemptAt,
        lastNotificationAt: state.lastNotificationAt,
        nextPollAt: state.nextPollAt,
        rateRemaining: state.rateRemaining,
        rateResetAt: state.rateResetAt
    };
  }

  async function persist(required = false) {
    if (!state.ready) return;
    dirtyRevision += 1;
    try {
      while (savedRevision < dirtyRevision) {
        if (!writeInFlight) {
          const work = (async () => {
            while (savedRevision < dirtyRevision) {
              const revision = dirtyRevision;
              const snapshot = persistableState();
              const serialized = JSON.stringify(snapshot);
              // Clock ticks and quiet polls often change nothing durable; skip the write.
              if (serialized !== lastSavedSnapshot) {
                await toolbox().storage.set(STORAGE_KEY, snapshot);
                lastSavedSnapshot = serialized;
              }
              savedRevision = revision;
            }
          })();
          writeInFlight = work;
          void work.finally(() => { if (writeInFlight === work) writeInFlight = null; }).catch(() => {});
        }
        await writeInFlight;
      }
    } catch (error) {
      if (required) throw error;
      state.warningMessage = `状态保存失败：${errorLabel(error)}`;
    }
  }

  function restoreObject(saved) {
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return;
    if (saved.repository && typeof saved.repository === "object") state.repository = saved.repository;
    if (Array.isArray(saved.workflows)) state.workflows = saved.workflows;
    if (Array.isArray(saved.branches)) state.branches = saved.branches;
    state.branchCatalogComplete = saved.branchCatalogComplete === true;
    if (saved.config && typeof saved.config === "object") state.config = saved.config;
    state.monitoring = saved.monitoring === true;
    state.sessionId = typeof saved.sessionId === "string" ? saved.sessionId : null;
    state.liveActive = saved.liveActive === true;
    if (Array.isArray(saved.runs)) state.runs = saved.runs;
    if (saved.jobsByRun && typeof saved.jobsByRun === "object") state.jobsByRun = saved.jobsByRun;
    if (saved.timingModels && typeof saved.timingModels === "object") state.timingModels = saved.timingModels;
    if (saved.progressByRun && typeof saved.progressByRun === "object") state.progressByRun = saved.progressByRun;
    if (Array.isArray(saved.trackedRunKeys)) state.trackedRunKeys = saved.trackedRunKeys;
    if (saved.terminalStates && typeof saved.terminalStates === "object") state.terminalStates = saved.terminalStates;
    state.watchStartedAt = Number.isFinite(saved.watchStartedAt) ? saved.watchStartedAt : null;
    state.lastPollAt = Number.isFinite(saved.lastPollAt) ? saved.lastPollAt : null;
    state.lastAttemptAt = Number.isFinite(saved.lastAttemptAt) ? saved.lastAttemptAt : null;
    state.lastNotificationAt = Number.isFinite(saved.lastNotificationAt) ? saved.lastNotificationAt : null;
    state.nextPollAt = Number.isFinite(saved.nextPollAt) ? saved.nextPollAt : null;
    state.rateRemaining = Number.isFinite(saved.rateRemaining) ? saved.rateRemaining : null;
    state.rateResetAt = Number.isFinite(saved.rateResetAt) ? saved.rateResetAt : null;
    // Older versions saved raw GitHub objects and never pruned per-run maps.
    state.runs = state.runs.map(model.slimRun);
    state.jobsByRun = Object.fromEntries(Object.entries(state.jobsByRun)
      .filter(([, jobs]) => Array.isArray(jobs)).map(([key, jobs]) => [key, jobs.map(model.slimJob)]));
    pruneRunState();
  }

  // Drop per-run data for runs no longer listed; nothing can display or update them again.
  function pruneRunState() {
    const runKeys = new Set(state.runs.map(model.runKey));
    const timingKeys = new Set(state.runs.map(timingKey));
    const keep = (map, keys) => Object.fromEntries(Object.entries(map).filter(([key]) => keys.has(key)));
    state.progressByRun = keep(state.progressByRun, runKeys);
    state.jobsByRun = keep(state.jobsByRun, runKeys);
    state.terminalStates = keep(state.terminalStates, runKeys);
    state.timingModels = keep(state.timingModels, timingKeys);
    state.trackedRunKeys = state.trackedRunKeys.filter((key) => runKeys.has(key));
  }

  async function loadToken() {
    try {
      const saved = await toolbox().storage.secure.get(TOKEN_KEY);
      state.token = typeof saved === "string" && saved.trim() ? saved.trim() : null;
      state.tokenError = "";
    } catch (error) {
      state.token = null;
      state.tokenError = ["PERMISSION_DENIED", "NOT_DECLARED"].includes(error?.code)
        ? "无法读取已保存 Token：请在小工具权限中开启安全存储后重新打开"
        : "无法读取已保存 Token，请稍后重新打开重试";
    }
    state.hasToken = Boolean(state.token);
    renderTokenState();
  }

  function renderTokenState() {
    $("token-state").textContent = state.tokenError || (state.hasToken
      ? "已安全保存 Token；下次打开自动复用，留空无需重填"
      : "公共仓库可不填；Token 保存一次即可复用");
    $("token-input").placeholder = state.hasToken ? "已保存，留空继续使用；填写可替换" : "私有仓库或快速刷新时使用";
    $("clear-token").hidden = !state.hasToken;
  }

  async function saveEnteredToken() {
    const token = $("token-input").value.trim();
    if (!token) return false;
    // Verify the new token before it can replace a working saved one. /rate_limit
    // does not consume quota and answers 401 for a mistyped or revoked token.
    const previousRate = { remaining: state.rateRemaining, resetAt: state.rateResetAt };
    const restoreRate = () => {
      state.rateRemaining = previousRate.remaining;
      state.rateResetAt = previousRate.resetAt;
    };
    state.rateRemaining = null;
    state.rateResetAt = null;
    try {
      await apiRequest(`${API_ROOT}/rate_limit`, token);
    } catch (error) {
      restoreRate();
      if (error?.kind === "invalid_token") {
        throw createError("invalid_token", "Token 无效，未保存；已保存的 Token 保持不变", error.status);
      }
      throw error;
    }
    const verifiedRate = { remaining: state.rateRemaining, resetAt: state.rateResetAt };
    try {
      await toolbox().storage.secure.set(TOKEN_KEY, token);
    } catch (error) {
      restoreRate();
      state.tokenError = error?.code === "PERMISSION_DENIED"
        ? "Token 未保存：请在小工具权限中开启安全存储后重试"
        : "Token 未保存：安全存储写入失败，请重试";
      renderTokenState();
      throw createError("secure_storage", state.tokenError);
    }
    state.token = token;
    state.hasToken = true;
    state.tokenError = "";
    state.rateRemaining = verifiedRate.remaining;
    state.rateResetAt = verifiedRate.resetAt;
    $("token-input").value = "";
    renderTokenState();
    await persist();
    return true;
  }

  function updateRateState(headers) {
    const remainingHeader = headerValue(headers, "x-ratelimit-remaining");
    const resetHeader = headerValue(headers, "x-ratelimit-reset");
    const remaining = remainingHeader === null ? Number.NaN : Number(remainingHeader);
    const resetSeconds = resetHeader === null ? Number.NaN : Number(resetHeader);
    if (Number.isFinite(remaining)) state.rateRemaining = remaining;
    if (Number.isFinite(resetSeconds) && resetSeconds > 0) state.rateResetAt = resetSeconds * 1000;
  }

  async function apiRequest(url, tokenOverride, lease) {
    lease?.assert();
    const target = new URL(url);
    if (target.origin !== API_ROOT || target.username || target.password) throw createError("github", "GitHub API 地址无效");
    const headers = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": API_VERSION,
      "User-Agent": USER_AGENT
    };
    const token = tokenOverride === undefined ? state.token : tokenOverride;
    if (token === state.token && state.rateRemaining === 0 && state.rateResetAt && Date.now() < state.rateResetAt) {
      throw createError("rate_limit", "GitHub API rate limit exceeded", 403);
    }
    if (token) headers.Authorization = `Bearer ${token}`;
    let response;
    try {
      requestCount += 1;
      response = await bounded(toolbox().network.request({
        url,
        method: "GET",
        headers,
        timeoutMs: REQUEST_TIMEOUT_MS,
      }), lease);
    } catch (error) {
      if (error?.code) throw error;
      throw createError("offline", "GitHub API 网络请求失败");
    }
    lease?.assert();
    updateRateState(response.headers);
    const remainingHeader = headerValue(response.headers, "x-ratelimit-remaining");
    const responseRemaining = remainingHeader === null ? Number.NaN : Number(remainingHeader);
    const retryAfterSeconds = model.parseRetryAfter(headerValue(response.headers, "retry-after"));
    const failure = model.classifyApiStatus(response.status, responseRemaining, retryAfterSeconds, errorMessage(response));
    if (failure === "invalid_token") throw createError(failure, "GitHub Token 无效", response.status);
    if (failure === "rate_limit") {
      // Polls stay blocked until rateResetAt. Retry-After is authoritative; the hourly
      // x-ratelimit-reset applies only when this response reports 0 remaining. Otherwise
      // it is a secondary limit: wait at least 1 minute, doubling on repeated hits.
      const resetSeconds = Number(headerValue(response.headers, "x-ratelimit-reset"));
      const primaryResetAt = responseRemaining === 0 && Number.isFinite(resetSeconds) ? resetSeconds * 1000 : 0;
      let blockedUntil;
      if (retryAfterSeconds !== null) {
        blockedUntil = Date.now() + Math.ceil(retryAfterSeconds * 1000);
      } else if (primaryResetAt > Date.now()) {
        blockedUntil = primaryResetAt;
      } else {
        blockedUntil = Date.now() + 60_000 * 2 ** Math.min(secondaryLimitStrikes, 4);
        secondaryLimitStrikes += 1;
      }
      state.rateRemaining = 0;
      state.rateResetAt = blockedUntil;
      throw createError(failure, "GitHub API rate limit exceeded", response.status);
    }
    if (failure === "permission") throw createError(failure, "GitHub Actions read permission required", response.status);
    if (failure === "not_found") throw createError(failure, "Repository or Actions resource not found", response.status);
    if (failure) throw createError(failure, `GitHub API 返回 ${response.status}`, response.status);
    secondaryLimitStrikes = 0;
    if (!response.body) return {};
    try {
      return { data: JSON.parse(response.body), headers: response.headers };
    } catch (_error) {
      throw createError("github", "GitHub API 返回了无法解析的数据", response.status);
    }
  }

  function errorMessage(response) {
    if (!response.status || response.status < 400 || !response.body) return "";
    try {
      return String(JSON.parse(response.body)?.message || "");
    } catch (_error) {
      return String(response.body).slice(0, 500);
    }
  }

  async function fetchPaged(firstUrl, collectionKey, tokenOverride, lease, maxPages = 20) {
    const items = [];
    let url = firstUrl;
    const visited = new Set();
    while (url) {
      if (visited.has(url)) throw createError("github", "GitHub 分页链接发生循环");
      if (visited.size >= maxPages) throw createError("github", "分页尚未完整读取，请缩小查询范围后重试");
      visited.add(url);
      const response = await apiRequest(url, tokenOverride, lease);
      lease?.assert();
      const pageItems = collectionKey ? response.data?.[collectionKey] : response.data;
      if (!Array.isArray(pageItems)) throw createError("github", `GitHub 响应缺少 ${collectionKey || "列表"}`);
      items.push(...pageItems);
      url = model.parseNextLink(headerValue(response.headers, "link"));

    }
    return items;
  }

  function repoUrl(path) {
    return `${API_ROOT}/repos/${encodeURIComponent(state.config?.owner || state.repository?.owner)}/${encodeURIComponent(state.config?.repo || state.repository?.repo)}${path}`;
  }

  async function readRepository() {
    if (!state.ready || state.busy) return;
    let parsed;
    try {
      parsed = model.parseRepositoryLink($("repo-input").value);
    } catch (error) {
      showToast(error.message);
      return;
    }
    setBusy(true);
    setLoading(true, "读取仓库", "正在验证仓库、workflow、分支和近期构建");
    try {
      await saveEnteredToken();
      const base = `${API_ROOT}/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`;
      const repositoryResponse = await apiRequest(base);
      const workflows = await fetchPaged(`${base}/actions/workflows?per_page=100`, "workflows", undefined);
      // Setup only needs branch candidates, not the repository's entire build history.
      const runs = (await apiRequest(`${base}/actions/runs?per_page=100`)).data.workflow_runs || [];
      let repositoryBranches = [];
      let branchCatalogComplete = false;
      try {
        repositoryBranches = await fetchPaged(`${base}/branches?per_page=100`, null, undefined);
        branchCatalogComplete = true;
      } catch (_error) {
        repositoryBranches = [];
      }
      const activeWorkflows = workflows.filter((workflow) => workflow.state === "active");
      if (!activeWorkflows.length) throw createError("github", "仓库没有启用中的 GitHub Actions workflow");
      const repo = repositoryResponse.data;
      const previousRepository = String(state.repository?.fullName || state.config?.fullName || "").toLowerCase();
      state.repository = {
        owner: parsed.owner,
        repo: parsed.repo,
        fullName: cleanText(repo.full_name || parsed.fullName),
        defaultBranch: cleanText(repo.default_branch || "main"),
        private: repo.private === true,
        description: cleanText(repo.description || "")
      };
      // A watch setup (branch, mode, workflows) belongs to its repository; a different one starts from its own defaults.
      if (!state.monitoring && state.config && String(state.config.fullName || "").toLowerCase() !== state.repository.fullName.toLowerCase()) {
        state.config = null;
      }
      // A manually typed branch also belongs to the previous repository: startWatching() prefers it over the
      // branch picker, so leaving it would silently watch that branch name in the new repository.
      if (previousRepository !== state.repository.fullName.toLowerCase()) $("branch-manual").value = "";
      state.workflows = activeWorkflows.map((workflow) => ({
        id: Number(workflow.id),
        name: cleanText(workflow.name || workflow.path || "Workflow"),
        path: cleanText(workflow.path || "")
      }));
      state.discoveryRuns = runs;
      state.branches = model.branchCandidates(state.repository.defaultBranch, repositoryBranches, runs);
      state.branchCatalogComplete = branchCatalogComplete;
      state.warning = null;
      state.warningMessage = "";
      renderTokenState();
      renderSetup();
      showToast(`已读取 ${state.workflows.length} 个 workflow`);
    } catch (error) {
      showToast(errorLabel(error));
    } finally {
      setLoading(false);
      setBusy(false);
    }
  }

  function renderWorkflowChoices() {
    const list = $("workflow-list");
    list.replaceChildren();
    const selected = new Set((state.config?.selectedWorkflowIds || []).map(Number));
    for (const workflow of state.workflows) {
      const label = document.createElement("label");
      label.className = "workflow-row";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.name = "workflow";
      input.value = String(workflow.id);
      input.checked = selected.has(workflow.id);
      input.addEventListener("change", updateStartButton);
      const copy = document.createElement("span");
      copy.className = "workflow-copy";
      const name = document.createElement("strong");
      name.textContent = workflow.name;
      const path = document.createElement("span");
      path.textContent = workflow.path;
      copy.append(name, path);
      label.append(input, copy);
      list.append(label);
    }
  }

  function renderBranchChoices() {
    const select = $("branch-select");
    const options = $("branch-options");
    options.replaceChildren();
    const chosen = state.config?.branch || state.repository?.defaultBranch || "main";
    const branches = state.branches.includes(chosen) ? state.branches : [chosen, ...state.branches];
    select.value = chosen;
    $("branch-selected-text").textContent = chosen;
    setBranchPickerOpen(false);
    for (const branch of branches) {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "branch-option";
      option.value = branch;
      option.textContent = branch;
      option.setAttribute("aria-pressed", String(branch === chosen));
      option.addEventListener("click", () => {
        select.value = branch;
        $("branch-selected-text").textContent = branch;
        $("branch-manual").value = "";
        options.querySelectorAll("button").forEach((item) => {
          item.setAttribute("aria-pressed", String(item.value === branch));
        });
        setBranchPickerOpen(false);
        select.focus();
        updateStartButton();
      });
      options.append(option);
    }
    $("branch-count").textContent = state.branchCatalogComplete
      ? `下拉列表已读取 ${state.branches.length} 个仓库分支`
      : `下拉列表含默认及近期构建分支，其他分支可手动输入`;
    const mode = state.config?.branchMode || "branch";
    document.querySelectorAll('input[name="branch-mode"]').forEach((input) => {
      input.checked = input.value === mode;
    });
    $("branch-select").disabled = mode === "all";
    $("branch-manual").disabled = mode === "all";
  }

  function setBranchPickerOpen(open) {
    $("branch-options").hidden = !open;
    $("branch-select").setAttribute("aria-expanded", String(open));
  }

  function renderSetup() {
    document.body.dataset.monitoring = String(state.monitoring && state.ready);
    $("setup-screen").hidden = state.monitoring;
    $("watch-screen").hidden = !state.monitoring;
    if (!state.repository || !state.workflows.length) {
      $("selection-surface").hidden = true;
      return;
    }
    $("selection-surface").hidden = false;
    $("repository-name").textContent = state.repository.fullName;
    const privacy = state.repository.private ? "私有仓库" : "公开仓库";
    $("repository-detail").textContent = [privacy, state.repository.defaultBranch, state.repository.description].filter(Boolean).join(" · ");
    renderWorkflowChoices();
    renderBranchChoices();
    updateStartButton();
  }

  function selectedWorkflowIds() {
    return [...document.querySelectorAll('input[name="workflow"]:checked')].map((input) => Number(input.value));
  }

  function updateStartButton() {
    const button = $("start-watching");
    if (!button) return;
    const mode = document.querySelector('input[name="branch-mode"]:checked')?.value || "branch";
    const branch = $("branch-manual")?.value.trim() || $("branch-select")?.value || "";
    const disabled = state.busy || selectedWorkflowIds().length === 0 || (mode === "branch" && !branch);
    button.dataset.forceDisabled = disabled ? "true" : "false";
    button.disabled = disabled;
  }

  function currentPollInterval() {
    const active = state.runs.some(isActiveRun);
    const base = model.pollInterval(state.hasToken, active);
    if (state.hasToken) return base;
    // Polls alternate full/light: keep (full + light) requests per pair under the hourly budget.
    const pairCost = anonymousCost.full + anonymousCost.light;
    return Math.max(base, Math.ceil(pairCost * 3_600_000 / 2 / ANONYMOUS_HOURLY_BUDGET));
  }

  async function configureTimers(lease) {
    if (!state.monitoring || runtimeClosing) return;
    lease?.assert();
    const owner = generation, session = state.sessionId;
    const current = () => owner === generation && session === state.sessionId && state.monitoring && !runtimeClosing;
    const started = state.pollStartedAt || Date.now();
    const delay = reliability.nextDelay(started, currentPollInterval(), Date.now(),
      state.rateRemaining === 0 ? state.rateResetAt || 0 : 0);
    await bounded(toolbox().background.setTimer(POLL_TIMER, delay), lease, 5_000);
    lease?.assert();
    if (!current()) return;
    state.nextPollAt = Date.now() + delay;
    // The independent native clock is also a watchdog. Do not reset it every poll.
    if (clockSessionId !== state.sessionId) {
      await bounded(toolbox().background.setTimer(CLOCK_TIMER, CLOCK_INTERVAL_MS), lease, 5_000);
      lease?.assert();
      if (current()) clockSessionId = session;
    }
  }

  async function ensureSession() {
    if (state.sessionId) {
      const status = await bounded(toolbox().background.status(state.sessionId), null, 5_000);
      if (status) return state.sessionId;
    }
    const session = await toolbox().background.start({
      restoreAfterProcessDeath: true,
      restoreAfterReboot: true
    });
    state.sessionId = session.sessionId;
    return state.sessionId;
  }

  async function releaseRuntimeResources() {
    let firstError = null;
    for (const key of [POLL_TIMER, CLOCK_TIMER]) {
      try {
        await bounded(toolbox().background.cancelTimer(key), null, 5_000);
      } catch (error) {
        if (error?.code !== "NOT_FOUND" && !firstError) firstError = error;
      }
    }
    if (state.liveActive && state.sessionId) {
      try {
        await bounded(toolbox().notifications.live.end(state.sessionId), null, 5_000);
      } catch (error) {
        if (error?.code !== "NOT_FOUND" && !firstError) firstError = error;
      }
    }
    if (state.sessionId) {
      try {
        await bounded(toolbox().background.stop(state.sessionId), null, 5_000);
      } catch (error) {
        if (error?.code !== "NOT_FOUND" && !firstError) firstError = error;
      }
    }
    return firstError;
  }

  async function startWatching() {
    if (state.busy || !state.repository) return;
    const workflowIds = selectedWorkflowIds();
    const branchMode = document.querySelector('input[name="branch-mode"]:checked')?.value || "branch";
    const branch = $("branch-manual").value.trim() || $("branch-select").value;
    if (!workflowIds.length || (branchMode === "branch" && !branch)) {
      showToast("请选择至少一个 workflow 和分支范围");
      return;
    }
    retireWork();
    setBusy(true);
    setLoading(true, "启动守望", "正在创建可恢复的后台环境");
    try {
      state.config = {
        owner: state.repository.owner,
        repo: state.repository.repo,
        fullName: state.repository.fullName,
        selectedWorkflowIds: workflowIds,
        workflowNames: Object.fromEntries(state.workflows.map((workflow) => [String(workflow.id), workflow.name])),
        branchMode,
        branch: branchMode === "branch" ? branch : ""
      };
      state.runs = model.selectedRuns(state.discoveryRuns, workflowIds, branchMode, branch).map(model.slimRun);
      state.lastAttemptAt = state.lastPollAt = state.nextPollAt = null;
      state.monitoring = true;
      liveSignature = null;
      state.watchStartedAt = Date.now();
      state.trackedRunKeys = state.discoveryRuns.filter(isActiveRun).map(model.runKey);
      state.terminalStates = {};
      pruneRunState();
      state.warning = null;
      state.warningMessage = "";
      await ensureSession();
      await updateBackgroundStatus();
      await configureTimers();
      await persist(true);
      renderAll();
      startForegroundClock();
      await pollGitHub(true);
    } catch (error) {
      await releaseRuntimeResources();
      state.monitoring = false;
      stopForegroundClock();
      state.sessionId = null;
      state.liveActive = false;
      showToast(`启动失败：${errorLabel(error)}`);
      renderAll();
    } finally {
      setLoading(false);
      setBusy(false);
    }
  }

  async function fetchJobs(run, lease) {
    const key = model.runKey(run);
    const jobs = await fetchPaged(
      repoUrl(`/actions/runs/${run.id}/attempts/${Number(run.run_attempt) || 1}/jobs?per_page=100`),
      "jobs", undefined, lease, 10
    );
    lease?.assert();
    state.jobsByRun[key] = jobs.map(model.slimJob);
    const terminal = state.terminalStates[key];
    if (run.status === "completed" && terminal) {
      terminal.jobsSynced = jobs.every((job) => job.status === "completed"
        && (job.steps || []).every((step) => step.status === "completed"));
    }
    return jobs;
  }

  function finalJobsPending(run) {
    if (run.status !== "completed") return false;
    const key = model.runKey(run);
    return !state.terminalStates[key]?.jobsSynced || !Array.isArray(state.jobsByRun[key]);
  }

  async function ensureTimingModel(run, lease) {
    const key = timingKey(run);
    if (state.timingModels[key]) return state.timingModels[key];
    try {
      const candidates = (await apiRequest(repoUrl(`/actions/workflows/${run.workflow_id}/runs?status=success&per_page=10&branch=${encodeURIComponent(run.head_branch || "")}`), undefined, lease)).data.workflow_runs || [];
      const samples = model.selectHistoricalRuns(candidates, run).slice(0, 3);
      const sampleJobs = {};
      for (const sample of samples) {
        sampleJobs[model.runKey(sample)] = await fetchPaged(
          repoUrl(`/actions/runs/${sample.id}/attempts/${Number(sample.run_attempt) || 1}/jobs?per_page=100`),
          "jobs", undefined, lease, 5
        );
      }
      lease?.assert();
      state.timingModels[key] = model.buildTimingModel(samples, sampleJobs);
    } catch (error) {
      lease?.assert();
      if (["rate_limit", "offline"].includes(error?.kind) || error?.code) throw error;
      state.timingModels[key] = model.buildTimingModel([], {});
    }
    return state.timingModels[key];
  }

  function calculateEstimate(run, now = Date.now(), saveProgress = true) {
    // A ticking notification is not a new GitHub response. Freeze estimates once stale.
    if (state.lastPollAt && now - state.lastPollAt > Math.max(45_000, currentPollInterval() * 2)) now = state.lastPollAt;
    const key = model.runKey(run);
    const timing = state.timingModels[timingKey(run)] || null;
    const jobs = finalJobsPending(run) ? [] : state.jobsByRun[key] || [];
    const previous = state.progressByRun[key] || 0;
    const estimate = model.estimateRunProgress(run, jobs, timing, now, previous);
    if (saveProgress) state.progressByRun[key] = estimate.progress;
    return estimate;
  }

  function trackDiscoveredRuns(runs) {
    const tracked = new Set(state.trackedRunKeys);
    for (const run of runs) {
      const createdAt = Date.parse(run.created_at || "") || 0;
      if (isActiveRun(run) || createdAt >= (state.watchStartedAt || Date.now())) tracked.add(model.runKey(run));
    }
    state.trackedRunKeys = [...tracked];
  }

  function watchedRuns() {
    const tracked = new Set(state.trackedRunKeys);
    return state.runs.filter((run) => tracked.has(model.runKey(run)));
  }

  function chooseDisplayedRun() {
    const now = Date.now();
    const eligible = watchedRuns().filter((run) => {
      if (isActiveRun(run)) return true;
      const terminal = state.terminalStates[model.runKey(run)];
      return terminal && terminal.holdUntil > now;
    });
    return model.choosePrimaryRun(eligible);
  }

  function registerTerminalRuns() {
    const now = Date.now();
    for (const run of watchedRuns()) {
      const key = model.runKey(run);
      if (run.status === "completed" && !state.terminalStates[key]) {
        state.terminalStates[key] = { holdUntil: now + TERMINAL_HOLD_MS, posted: false, jobsSynced: false };
      }
    }
  }

  function acceptRuns(runs, lease) {
    lease.assert();
    const selected = model.selectedRuns(runs, state.config.selectedWorkflowIds, state.config.branchMode, state.config.branch)
      .map(model.slimRun);
    state.runs = reliability.mergeRuns(state.runs, selected);
    trackDiscoveredRuns(selected);
    registerTerminalRuns();
    // Keep active/unannounced runs, plus a bounded recent-history view.
    state.runs = state.runs.filter((run, index) => index < 100 || isActiveRun(run) ||
      (state.terminalStates[model.runKey(run)] && !state.terminalStates[model.runKey(run)].posted));
    pruneRunState();
  }

  function queueDiscovery() {
    if (discoveryQueue.length) return;
    const now = Date.now();
    if (now - lastDiscoveryAt < (state.hasToken ? 60_000 : 300_000)) return;
    const branch = state.config.branchMode === "branch" ? `&branch=${encodeURIComponent(state.config.branch)}` : "";
    const since = new Date(Math.max(0, lastDiscoveryAt ? lastDiscoveryAt - 120_000 : now - 86_400_000)).toISOString();
    discoveryVisited.clear();
    // Each successful page advances a cursor. Never walk an unbounded history in one cycle.
    discoveryQueue = state.config.selectedWorkflowIds.map((id) =>
      repoUrl(`/actions/workflows/${id}/runs?per_page=100&created=${encodeURIComponent(">=" + since)}${branch}`));
    lastDiscoveryAt = now;
    if (now - lastActiveSweepAt >= (state.hasToken ? 600_000 : 1_800_000)) {
      const statuses = ["in_progress", "queued", "waiting", "pending", "requested"];
      discoveryQueue.push(...statuses.map((status) => repoUrl(`/actions/runs?status=${status}&per_page=100${branch}`)));
      lastActiveSweepAt = now;
    }
  }

  function learnTimingLater() {
    const run = state.runs.find((item) => isActiveRun(item) && !state.timingModels[timingKey(item)]);
    if (!run || timingWork || Date.now() < nextTimingAt || !state.hasToken || state.warning) return;
    const lease = new reliability.Lease(25_000);
    timingWork = lease;
    nextTimingAt = Date.now() + 300_000;
    // Optional ETA learning has a separate deadline and never holds the polling lock.
    ensureTimingModel(run, lease).catch(() => {}).finally(() => {
      if (timingWork === lease) timingWork = null;
      lease.invalidate();
    });
  }

  async function pollGitHub(manual) {
    if (!state.monitoring || runtimeClosing) return;
    if (state.pollInFlight) {
      if (activePoll && !activePoll.remaining()) activePoll.invalidate(reliability.timeoutError());
      return;
    }
    if (state.rateResetAt && state.rateRemaining === 0 && Date.now() < state.rateResetAt) {
      state.warning = "rate_limit";
      state.warningMessage = `额度将在 ${formatClock(state.rateResetAt)} 恢复`;
      // No GitHub request was made. Preserve the timer deadline and the prior outcome.
      state.nextPollAt = Math.max(state.nextPollAt || 0, state.rateResetAt);
      renderDashboard();
      return;
    }
    const lease = new reliability.Lease(POLL_DEADLINE_MS);
    let finishPoll;
    const completion = new Promise((resolve) => { finishPoll = resolve; });
    pollCompletion = completion;
    activePoll = lease;
    state.pollInFlight = true;
    state.lastAttemptAt = state.pollStartedAt = Date.now();
    renderDashboard();
    let detailError = null;
    // Anonymous quota is 60/hour. Every other automatic anonymous poll only re-reads
    // tracked runs; discovery and job details wait for the next full poll.
    const lightPoll = !state.hasToken && !manual && (anonymousPollCount++ % 2 === 1);
    const requestsBefore = requestCount;
    let skipExtras = false;
    let pollCompleted = false;
    let attempted = false;
    let refreshed = false;
    const readRuns = (url) => {
      attempted = true;
      return apiRequest(url, undefined, lease);
    };
    const recordSnapshot = () => {
      refreshed = true;
      state.lastPollAt = Date.now();
    };
    try {
      // Current run IDs first: completion cannot disappear behind a newer history page.
      const tracked = state.runs.filter((run) => (unavailableRuns.get(run.id) || 0) <= Date.now() &&
        (isActiveRun(run) || finalJobsPending(run) && !state.terminalStates[model.runKey(run)]?.posted));
      const ordered = tracked.length ? [...tracked.slice(activeCursor % tracked.length), ...tracked.slice(0, activeCursor % tracked.length)] : [];
      const batch = ordered.slice(0, state.hasToken ? 6 : 1);
      activeCursor += batch.length;
      // A light poll with nothing to re-read still discovers new runs.
      skipExtras = lightPoll && batch.length > 0;
      for (const run of batch) {
        let latest;
        try {
          latest = (await readRuns(repoUrl(`/actions/runs/${run.id}`))).data;
        } catch (error) {
          lease.assert();
          if (error?.status !== 404) throw error;
          // A deleted/inaccessible run must not starve every other tracked run.
          unavailableRuns.set(run.id, Date.now() + 300_000);
          detailError = error;
          continue;
        }
        if (Number(latest?.id) !== Number(run.id) || !latest?.status) throw createError("github", "GitHub 响应缺少目标构建");
        acceptRuns([latest], lease);
        recordSnapshot();
        state.warning = null;
        state.warningMessage = "";
        await bounded(updateLiveNotification(), lease, 5_000);
        await bounded(processTerminalResults(), lease, 5_000);
      }
      // Always refresh the front page periodically, even if old cursors are still
      // draining. Otherwise a large backlog could hide builds started more recently.
      let freshPageReads = 0;
      if (!skipExtras) queueDiscovery();
      // With a single anonymous page, a due front page must not starve the discovery
      // queue: after a front-page read, the next full poll reads a queued page instead.
      const yieldToDiscovery = !state.hasToken && discoveryQueue.length > 0 && lastAnonymousListRead === "front";
      if (!skipExtras && !yieldToDiscovery && Date.now() - lastFrontPageAt >= (state.hasToken ? 60_000 : 300_000) && lease.remaining() > 5_000) {
        const branch = state.config.branchMode === "branch" ? `&branch=${encodeURIComponent(state.config.branch)}` : "";
        const front = (await readRuns(repoUrl(`/actions/runs?per_page=100${branch}`))).data;
        if (!Array.isArray(front?.workflow_runs)) throw createError("github", "GitHub 响应缺少构建列表");
        acceptRuns(front.workflow_runs, lease);
        recordSnapshot();
        lastFrontPageAt = state.lastPollAt;
        freshPageReads = 1;
        lastAnonymousListRead = "front";
      }
      const pageBudget = skipExtras ? 0 : (state.hasToken ? 4 : 1) - freshPageReads;
      const failedPages = new Set();
      for (let page = 0; page < pageBudget && discoveryQueue.length && lease.remaining() > 5_000; page += 1) {
        const url = discoveryQueue[0];
        if (failedPages.has(url)) break;
        let response;
        try {
          response = await readRuns(url);
        } catch (error) {
          lease.assert();
          if (error?.code || ["rate_limit", "offline", "invalid_token"].includes(error?.kind)) throw error;
          // A failing cursor (e.g. a deleted workflow) must not pin the queue head or keep
          // the anonymous front page skipped: drop it when gone, otherwise retry it last.
          discoveryQueue.shift();
          if (![404, 410].includes(error?.status)) discoveryQueue.push(url);
          failedPages.add(url);
          lastAnonymousListRead = "discovery";
          detailError = error;
          continue;
        }
        if (!Array.isArray(response.data?.workflow_runs)) throw createError("github", "GitHub 响应缺少构建列表");
        acceptRuns(response.data.workflow_runs, lease);
        discoveryQueue.shift();
        discoveryVisited.add(url);
        lastAnonymousListRead = "discovery";
        const next = model.parseNextLink(headerValue(response.headers, "link"));
        if (next && !discoveryVisited.has(next) && !discoveryQueue.includes(next)) discoveryQueue.push(next);
        recordSnapshot();
      }
      lease.assert();
      if (!refreshed && detailError) throw detailError;
      if (refreshed) {
        state.warning = null;
        state.warningMessage = "";
      }
      // Publish the authoritative run state before slower job-detail requests.
      await bounded(updateLiveNotification(), lease, 5_000);
      await bounded(processTerminalResults(), lease, 5_000);
      const primary = chooseDisplayedRun();
      const jobs = [...new Map([primary, ...batch, ...state.runs.filter(isActiveRun)].filter(Boolean)
        .map((run) => [run.id, state.runs.find((current) => current.id === run.id) || run])).values()]
        .filter((run) => isActiveRun(run) || finalJobsPending(run)).slice(0, skipExtras ? 0 : state.hasToken ? 6 : 1);
      for (const run of jobs) {
        if (lease.remaining() < 5_000) break;
        try { await fetchJobs(run, lease); }
        catch (error) { lease.assert(); detailError = error; break; }
      }
      lease.assert();
      state.rateResetAt = state.rateRemaining === 0 ? state.rateResetAt : null;
      if (detailError) state.warningMessage = `部分构建或任务详情稍后重试：${errorLabel(detailError)}`;
      await bounded(updateLiveNotification(), lease, 5_000);
      pollCompleted = true;
    } catch (error) {
      if (activePoll !== lease || !state.monitoring || runtimeClosing) return;
      state.warning = ["rate_limit", "invalid_token", "permission", "not_found"].includes(error?.kind) ? error.kind : "offline";
      state.warningMessage = errorLabel(error);
      if (manual) showToast(errorLabel(error));
    } finally {
      try {
        if (activePoll === lease) {
          // Retire before cleanup; cleanup is bounded separately and cannot mutate a new run.
          lease.invalidate();
          // A poll cut short by an error only raises the estimate, never lowers it.
          const spent = requestCount - requestsBefore, kind = skipExtras ? "light" : "full";
          if (!state.hasToken && spent > 0 && (pollCompleted || spent > anonymousCost[kind])) anonymousCost[kind] = spent;
          // A failing workflow is still a successful observation. Only a real
          // run/list check owns an outcome, not an idle tick or a stale cache.
          const outcome = attempted ? (pollCompleted && refreshed ? "success" : "failure") : null;
          const completedAt = Date.now();
          const cleanup = new reliability.Lease(8_000);
          let report;
          try {
            if (state.monitoring && !runtimeClosing) {
              state.nextPollAt = null;
              await configureTimers(cleanup);
            }
          } catch {
            if (activePoll === lease && state.monitoring && !runtimeClosing) {
              // If only the watchdog failed, keep the accepted poll timer. If only
              // the watchdog survives, let it retry without bypassing the quota.
              let note = "定时器未启用，请手动刷新";
              if (state.nextPollAt) {
                note = "辅助时钟未启用，仍会按计划刷新";
              } else if (state.sessionId && clockSessionId === state.sessionId) {
                state.nextPollAt = Math.max(Date.now() + currentPollInterval(),
                  state.rateRemaining === 0 ? state.rateResetAt || 0 : 0);
                note = "定时器安排失败，将由后台时钟重试";
              }
              if (!state.warningMessage.includes(note)) state.warningMessage = [state.warningMessage, note].filter(Boolean).join(" · ");
            }
          } finally {
            cleanup.invalidate();
            if (activePoll === lease) {
              if (outcome) report = updateBackgroundStatus(outcome, completedAt);
              activePoll = null;
              state.pollInFlight = false;
              state.pollStartedAt = null;
              // Storage/notification errors must never retain the polling lock.
              bounded(persist(), null, 5_000).catch(() => {});
              renderDashboard();
              if (state.monitoring && !runtimeClosing) learnTimingLater();
            }
          }
          // Flush waits for the report, but a slow activity RPC never owns the poll lock.
          await report;
        }
      } finally {
        finishPoll();
        if (pollCompletion === completion) pollCompletion = null;
      }
    }
  }

  function liveRequestFor(run) {
    const warning = ["rate_limit", "offline"].includes(state.warning) ? state.warning : null;
    if (!run) {
      const updatedAt = state.lastPollAt || state.lastAttemptAt || state.watchStartedAt || Date.now();
      const refreshed = Boolean(state.lastPollAt);
      return {
        sessionId: state.sessionId,
        title: "GitHub 构建守望",
        primaryText: refreshed ? `${formatStatusClock(updatedAt)} 已刷新` : "等待首次刷新",
        secondaryText: warning ? (state.warningMessage || "网络异常，稍后自动重试") : "暂无活动构建",
        shortText: refreshed ? "已刷新" : "守望中",
        updatedAt,
        accentColor: warning ? "#F59E0B" : "#0A84FF",
        tone: warning ? "warning" : "neutral"
      };
    }
    const estimate = calculateEstimate(run);
    const summary = model.buildNotificationSummary(state.config.fullName, run, estimate, warning);
    if (!warning && (!state.lastPollAt || Date.now() - state.lastPollAt > Math.max(45_000, currentPollInterval() * 2))) {
      summary.primaryText = `${summary.progress}% · 同步已延迟`;
      summary.tone = "warning";
      summary.color = "#F59E0B";
    }
    return {
      sessionId: state.sessionId,
      title: cleanText(summary.title),
      primaryText: cleanText(summary.primaryText),
      shortText: cleanText(summary.shortText),
      updatedAt: state.lastPollAt || state.watchStartedAt || Date.now(),
      progress: summary.progress,
      accentColor: summary.color,
      tone: summary.tone
    };
  }

  function backgroundStatusFor(outcome, updatedAt) {
    const run = chooseDisplayedRun();
    if (outcome === "failure") {
      return {
        primaryText: `${formatStatusClock(updatedAt)} 刷新异常`,
        secondaryText: cleanText(state.warningMessage || "GitHub 状态暂时不可用")
      };
    }
    if (!state.lastPollAt) {
      return { primaryText: "守望已启动 · 等待首次刷新", secondaryText: state.config?.fullName || "" };
    }
    if (!run) {
      return { primaryText: `${formatStatusClock(updatedAt)} 已刷新 · 暂无活动构建`, secondaryText: state.config?.fullName || "" };
    }
    const workflow = configWorkflowName(run);
    if (run.status === "completed") {
      return {
        primaryText: `${formatStatusClock(updatedAt)} 已刷新 · ${workflow} ${resultLabel(run)}`,
        secondaryText: `#${run.run_number || run.id} · ${run.head_branch || "未知分支"}`
      };
    }
    return {
      primaryText: `${formatStatusClock(updatedAt)} 已刷新 · 有构建运行中`,
      secondaryText: `${workflow} · #${run.run_number || run.id}`
    };
  }

  async function updateBackgroundStatus(outcome, updatedAt = Date.now()) {
    const background = toolbox()?.background;
    if (runtimeClosing || !state.monitoring || !state.sessionId || typeof background?.updateActivity !== "function") return;
    const sessionId = state.sessionId, owner = generation, sequence = ++activitySequence;
    const current = () => owner === generation && sequence === activitySequence && sessionId === state.sessionId &&
      state.monitoring && !runtimeClosing;
    const deadline = new reliability.Lease(5_000);
    const send = (request) => deadline.wait(background.updateActivity(request));
    try {
      const status = backgroundStatusFor(outcome, updatedAt);
      const detail = [status.secondaryText, outcome === "success" && state.warningMessage].filter(Boolean).join(" · ");
      const base = { sessionId, text: cleanText(status.primaryText), detail: cleanText(detail), updatedAt };
      if (!outcome || background === legacyActivityHost) {
        await send(base);
        return;
      }
      const request = { ...base, outcome };
      if (Number.isSafeInteger(state.nextPollAt) && state.nextPollAt > updatedAt) request.nextRunAt = state.nextPollAt;
      try {
        await send(request);
      } catch (error) {
        // Older hosts accept only the four original keys. Cache a successful
        // fallback, never replay a timed-out, superseded or retired report.
        if (error?.code !== "INVALID_REQUEST" || !current() || !deadline.remaining()) return;
        await send(base);
        if (current()) legacyActivityHost = background;
      }
    } catch (_) {
      // Host activity reporting is best effort; polling remains independent.
    } finally {
      deadline.invalidate();
    }
  }

  async function updateLiveNotification() {
    if (runtimeClosing || !state.monitoring || !state.sessionId || state.liveInFlight) return;
    const run = chooseDisplayedRun();
    state.liveInFlight = true;
    const ownerGeneration = generation;
    const current = () => ownerGeneration === generation && state.monitoring && !runtimeClosing;
    try {
      const request = liveRequestFor(run);
      const signature = JSON.stringify(request);
      if (state.liveActive && signature === liveSignature) return;
      if (state.liveActive) {
        try {
          await bounded(toolbox().notifications.live.update(request), null, 5_000);
        } catch (error) {
          if (!current()) return;
          if (!["NOT_FOUND", "INVALID_SESSION"].includes(error?.code)) throw error;
          await bounded(toolbox().notifications.live.start(request), null, 5_000);
        }
      } else {
        await bounded(toolbox().notifications.live.start(request), null, 5_000);
      }
      if (current()) {
        state.liveActive = true;
        state.lastNotificationAt = Date.now();
        liveSignature = signature;
      }
    } catch (error) {
      if (current()) state.warningMessage = `实时展示失败：${errorLabel(error)}`;
    } finally {
      if (ownerGeneration === generation) state.liveInFlight = false;
    }
  }

  async function processTerminalResults() {
    // A clock callback may resume after stop while awaiting a live-notification RPC.
    // Do not begin a result-notification side effect for a stopped generation.
    if (runtimeClosing || !state.monitoring) return;
    const ownerGeneration = generation;
    for (const run of watchedRuns()) {
      if (ownerGeneration !== generation || !state.monitoring || runtimeClosing) return;
      const key = model.runKey(run);
      const terminal = state.terminalStates[key];
      if (!terminal || terminal.posted || terminalPosts.has(key)) continue;
      const postOwner = {};
      terminalPosts.set(key, postOwner);
      const workflow = configWorkflowName(run);
      const title = `${workflow} · ${resultLabel(run)}`;
      const body = `${state.config.fullName} · ${run.head_branch || "未知分支"} · ${String(run.head_sha || "").slice(0, 7)}`;
      try {
        await bounded(toolbox().notifications.post(`github-watch-result-${run.id}-${run.run_attempt || 1}`, cleanText(title), cleanText(body)), null, 5_000);
        if (ownerGeneration !== generation || !state.monitoring) return;
        terminal.posted = true;
      } catch (error) {
        if (ownerGeneration === generation && state.monitoring) state.warningMessage = `结果通知失败：${errorLabel(error)}`;
      } finally {
        if (terminalPosts.get(key) === postOwner) terminalPosts.delete(key);
      }
    }
  }

  async function clockTick(background) {
    if (runtimeClosing || !state.monitoring) return;
    if (!background) {
      if (runtimeForeground) renderDashboardClock();
      return;
    }
    if (activePoll && !activePoll.remaining()) activePoll.invalidate(reliability.timeoutError());
    if (!state.pollInFlight && (!state.nextPollAt || state.nextPollAt <= Date.now())) pollGitHub(false);

    const active = state.runs.filter(isActiveRun);
    for (const run of active) calculateEstimate(run);
    renderDashboard();
    if (active.length || Object.values(state.terminalStates).some((terminal) => !terminal.posted)) {
      await updateLiveNotification();
      await processTerminalResults();
      await bounded(persist(), null, 5_000).catch(() => {});
    }
  }

  async function stopWatching() {
    if (state.busy || !state.monitoring) return;
    state.monitoring = false;
    stopForegroundClock();
    retireWork();
    setBusy(true);
    setLoading(true, "停止守望", "正在清理后台时钟和实时展示");
    try {
      const cleanupError = await releaseRuntimeResources();
      state.monitoring = false;
      state.sessionId = null;
      state.liveActive = false;
      state.nextPollAt = null;
      state.warning = null;
      state.warningMessage = "";
      await bounded(persist(true), null, 5_000);
      showToast(cleanupError ? `守望已停止；部分清理失败：${errorLabel(cleanupError)}` : "守望已停止，后台资源已清理");
    } catch (error) {
      showToast(`停止失败：${errorLabel(error)}`);
    } finally {
      // The watch is already off even when the final save fails; show the setup screen so it is not stuck.
      renderAll();
      setLoading(false);
      setBusy(false);
    }
  }

  function emptyNode(message) {
    const node = document.createElement("p");
    node.className = "empty-state";
    node.textContent = message;
    return node;
  }

  function stateDot(value) {
    const dot = document.createElement("span");
    dot.className = "state-dot";
    dot.dataset.state = value || "idle";
    dot.setAttribute("aria-hidden", "true");
    return dot;
  }

  // Display aliases only: retain GitHub names unchanged for estimates and debugging.
  function friendlyName(value) {
    const raw = cleanText(value);
    const name = raw.replace(/@[0-9a-f]{40,64}\b/gi, "");
    const aliases = [
      [/^Set up job$/i, "准备构建环境"],
      [/^Complete job$/i, "完成任务"],
      [/^Post (?:Run )?gradle\/actions\/setup-gradle$/i, "Gradle 环境收尾"],
      [/^Post (?:Run )?actions\/setup-java$/i, "Java 环境收尾"],
      [/^Post (?:Run )?actions\/checkout$/i, "清理工作目录"],
      [/^(?:Run )?actions\/upload-artifact(?:@[^\s]+)?$/i, "上传构建产物"],
      [/^(?:Run )?actions\/download-artifact(?:@[^\s]+)?$/i, "下载构建产物"],
      [/^(?:Run )?actions\/checkout(?:@[^\s]+)?$/i, "获取仓库代码"],
      [/^(?:Run )?actions\/setup-java(?:@[^\s]+)?$/i, "准备 Java 环境"],
      [/^(?:Run )?actions\/setup-node(?:@[^\s]+)?$/i, "准备 Node.js 环境"],
      [/^(?:Run )?gradle\/actions\/setup-gradle(?:@[^\s]+)?$/i, "准备 Gradle 环境"]
    ];
    return aliases.find(([pattern]) => pattern.test(name))?.[1] || name.replace(/^Run\s+/i, "") || "未命名步骤";
  }

  function displayedRun() {
    const selected = state.runs.find((run) => model.runKey(run) === viewState.selectedRunKey && isActiveRun(run));
    return selected || chooseDisplayedRun() || model.choosePrimaryRun(state.runs.filter(isActiveRun));
  }

  function visibleJobs(run) {
    return !run || finalJobsPending(run) ? [] : state.jobsByRun[model.runKey(run)] || [];
  }

  function failedStep(jobs) {
    const failed = (item) => ["failure", "timed_out", "action_required"].includes(item?.conclusion);
    for (const job of jobs) {
      const step = (job.steps || []).find(failed);
      if (step) return { label: "失败步骤", name: step.name || job.name };
    }
    const job = jobs.find(failed);
    return job ? { label: "失败任务", name: job.name } : null;
  }

  async function openGitHub(run = displayedRun()) {
    const owner = state.config?.owner || state.repository?.owner || state.config?.fullName?.split("/")[0];
    const repo = state.config?.repo || state.repository?.repo || state.config?.fullName?.split("/")[1];
    if (!owner || !repo) return showToast("请先连接仓库");
    // Construct a fixed-origin URL; never execute an arbitrary URL from API data.
    const base = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions`;
    const id = String(run?.id || "");
    const url = /^\d+$/.test(id) ? `${base}/runs/${id}` : base;
    try {
      await toolbox().browser.open(url);
    } catch (error) {
      showToast(error?.code === "PERMISSION_DENIED" || error?.code === "NOT_DECLARED"
        ? "请在小工具权限中开启浏览器访问后重试" : `打开失败：${errorLabel(error)}`);
    }
  }

  function renderActiveRuns(primary) {
    const active = state.runs.filter(isActiveRun).filter((run) => model.runKey(run) !== (primary && model.runKey(primary)));
    $("active-section").hidden = active.length === 0;
    $("active-count").textContent = `${active.length} 个`;
    const signature = JSON.stringify(active.map((run) => [model.runKey(run), run.status, run.name, run.head_branch]));
    if (signature === viewState.activeSignature) return;
    viewState.activeSignature = signature;
    const list = $("active-runs");
    list.replaceChildren();
    for (const run of active) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "run-card";
      const title = document.createElement("span");
      title.className = "run-card-title";
      const name = document.createElement("strong");
      name.textContent = configWorkflowName(run);
      const branch = document.createElement("span");
      branch.textContent = run.head_branch || "未知分支";
      title.append(name, branch);
      const result = document.createElement("span");
      result.className = "result-label";
      result.dataset.result = runStatus(run) || "idle";
      result.textContent = resultLabel(run);
      card.append(title, result);
      card.addEventListener("click", () => {
        viewState.selectedRunKey = model.runKey(run);
        $("active-section").open = false;
        renderDashboard();
        $("watch-title").setAttribute("tabindex", "-1");
        $("watch-title").focus({ preventScroll: true });
        $("hero-card").scrollIntoView({ block: "start" });
      });
      list.append(card);
    }
  }

  function renderJobs(run) {
    const list = $("job-list");
    const jobs = visibleJobs(run);
    const runKey = run ? model.runKey(run) : "";
    if (viewState.detailsRunKey !== runKey) {
      viewState.detailsRunKey = runKey;
      $("build-details").open = false;
      $("technical-details").open = false;
    }
    const steps = jobs.flatMap((job) => job.steps || []);
    const completed = steps.filter((step) => step.status === "completed").length;
    $("jobs-summary").textContent = jobs.length ? `${jobs.length} 个任务 · ${completed}/${steps.length} 步` : "暂无步骤";
    const raw = $("raw-names").checked;
    const signature = JSON.stringify([runKey, run?.status, finalJobsPendingSafe(run), jobs, raw]);
    if (signature === viewState.jobsSignature) return;
    viewState.jobsSignature = signature;
    const expansion = new Map([...list.children].map((details) => [details.dataset.jobKey, details.open]));
    list.replaceChildren();
    if (!jobs.length) {
      list.append(emptyNode(!run ? "有新构建时，步骤会显示在这里。"
        : finalJobsPending(run) ? "构建已结束，正在同步最终步骤。"
        : run.status === "queued" ? "正在排队，等待运行器接手。" : "尚未获取到执行步骤，可稍后刷新。"));
      return;
    }
    for (const job of jobs) {
      const details = document.createElement("details");
      const key = `${runKey}:${job.id}`;
      details.dataset.jobKey = key;
      details.open = expansion.get(key) === true;
      const summary = document.createElement("summary");
      const name = document.createElement("strong");
      name.textContent = raw ? cleanText(job.name || "未命名任务") : friendlyName(job.name || "未命名任务");
      const status = document.createElement("span");
      status.className = "result-label";
      status.dataset.result = runStatus(job) || "idle";
      status.textContent = resultLabel(job);
      const chevron = document.createElement("span");
      chevron.className = "chevron";
      chevron.setAttribute("aria-hidden", "true");
      summary.append(stateDot(runStatus(job)), name, status, chevron);
      const stepsList = document.createElement("ol");
      stepsList.className = "step-list";
      for (const step of job.steps || []) {
        const row = document.createElement("li");
        row.className = "step-row";
        row.dataset.state = runStatus(step) || "idle";
        const stepName = document.createElement("span");
        const original = cleanText(step.name || `步骤 ${step.number || ""}`);
        stepName.textContent = raw ? original : friendlyName(original);
        stepName.title = original;
        const duration = document.createElement("span");
        const actual = model.durationMs(step.started_at, step.completed_at);
        duration.textContent = actual === null ? resultLabel(step) : formatDuration(actual, true);
        row.setAttribute("aria-label", `${original}，${resultLabel(step)}，${duration.textContent}`);
        row.append(stateDot(runStatus(step)), stepName, duration);
        stepsList.append(row);
      }
      details.append(summary, stepsList);
      list.append(details);
    }
  }

  function finalJobsPendingSafe(run) {
    return run ? finalJobsPending(run) : false;
  }

  function renderRecentRuns() {
    const recent = state.runs.filter((run) => run.status === "completed").slice(0, 10);
    const signature = JSON.stringify([recent, viewState.historyExpanded]);
    if (signature === viewState.recentSignature) return;
    viewState.recentSignature = signature;
    const list = $("recent-runs");
    list.replaceChildren();
    const toggle = $("toggle-history");
    toggle.hidden = recent.length <= 3;
    toggle.textContent = viewState.historyExpanded ? "收起" : `查看全部 ${recent.length} 条`;
    toggle.setAttribute("aria-expanded", String(viewState.historyExpanded));
    if (!recent.length) {
      list.append(emptyNode("完成的构建会保留在这里。"));
      return;
    }
    for (const run of recent.slice(0, viewState.historyExpanded ? 10 : 3)) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "recent-row";
      const main = document.createElement("span");
      main.className = "recent-main";
      const title = document.createElement("strong");
      title.textContent = configWorkflowName(run);
      const meta = document.createElement("span");
      const timestamp = Date.parse(run.created_at || "");
      const date = Number.isFinite(timestamp) ? new Intl.DateTimeFormat("zh-CN", {
        month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false
      }).format(new Date(timestamp)) : "时间未知";
      const elapsed = model.durationMs(run.run_started_at || run.created_at, run.updated_at);
      meta.textContent = `#${run.run_number || run.id} · ${date}${elapsed === null ? "" : ` · ${formatDuration(elapsed, true)}`}`;
      row.title = `${configWorkflowName(run)} · ${run.head_branch || "未知分支"}`;
      row.setAttribute("aria-label", `${row.title}，${resultLabel(run)}，在 GitHub 查看`);
      main.append(title, meta);
      const result = document.createElement("span");
      result.className = "result-label";
      result.dataset.result = runStatus(run) || "idle";
      result.textContent = resultLabel(run);
      row.append(stateDot(runStatus(run)), main, result);
      row.addEventListener("click", () => openGitHub(run));
      list.append(row);
    }
  }

  function renderWarning() {
    const banner = $("network-banner");
    if (!state.warning && !state.warningMessage) {
      banner.hidden = true;
      return;
    }
    banner.hidden = false;
    const messages = {
      rate_limit: state.rateResetAt ? `GitHub API 限流，${formatClock(state.rateResetAt)} 后自动恢复` : "GitHub API 限流，正在等待恢复",
      offline: "网络暂时不可用，后台会按计划继续重试",
      invalid_token: "Token 无效；请停止守望并更新 Token",
      permission: "Token 缺少 Actions: read 权限",
      not_found: "仓库不可见，或 Token 无权读取"
    };
    $("network-message").textContent = state.warningMessage || messages[state.warning] || "同步状态异常";
  }

  function renderHero(run) {
    const estimate = run ? calculateEstimate(run) : null;
    const presentation = model.statePresentation(run);
    const fullName = state.config?.fullName || "";
    const jobs = visibleJobs(run);
    const steps = jobs.flatMap((job) => job.steps || []);
    const failure = failedStep(jobs);
    const terminal = run?.status === "completed";
    const active = run?.status === "in_progress";
    $("hero-card").dataset.tone = presentation.tone;
    $("hero-card").dataset.stale = String(Boolean(state.warning));
    $("watch-title").textContent = fullName.split("/").slice(1).join("/") || fullName || "等待构建";
    $("run-repository").textContent = fullName.split("/")[0] || "GitHub";
    $("hero-state").textContent = presentation.label;
    $("hero-state").dataset.state = run ? runStatus(run) || "idle" : "idle";
    $("run-workflow").textContent = run ? configWorkflowName(run) : "正在关注所选工作流";
    $("current-step").textContent = failure ? `${failure.label}：${friendlyName(failure.name)}`
      : terminal ? (run.conclusion === "success" ? "构建完成" : presentation.label)
      : active ? friendlyName(estimate.step || estimate.job || "正在准备构建")
      : run ? "等待运行器接手，开始后会自动更新" : "有新构建时会自动跟进";
    $("stage-dot").dataset.state = failure ? "failure" : run ? runStatus(run) || "idle" : "idle";
    $("step-count").textContent = steps.length ? `${steps.filter((step) => step.status === "completed").length}/${steps.length} 步已结束` : "";
    $("meta-repository").textContent = fullName;
    $("meta-workflow").textContent = run ? configWorkflowName(run) : "--";
    $("run-branch").textContent = run?.head_branch || (state.config?.branchMode === "all" ? "全部分支" : state.config?.branch || "--");
    $("run-sha").textContent = run?.head_sha || "--";
    $("meta-run").textContent = run ? `#${run.run_number || run.id} · 第 ${run.run_attempt || 1} 次尝试` : "--";
    renderHeroProgress(run, estimate);
  }

  function renderHeroProgress(run, estimate) {
    const terminal = run?.status === "completed";
    const presentation = model.statePresentation(run);
    const progress = estimate?.progress || 0;
    $("progress-fill").style.width = `${progress}%`;
    $("progress-ring").setAttribute("aria-valuenow", String(progress));
    $("progress-ring").setAttribute("aria-valuetext", run ? `${progress}% · ${presentation.label}` : "等待构建");
    $("progress-value").textContent = run ? `${progress}%` : "--";
    $("progress-caption").textContent = terminal ? "本次已结束" : "预估进度";
    $("elapsed-time").textContent = estimate ? formatDuration(estimate.elapsedMs, true) : "--";
    $("remaining-label").textContent = terminal ? "构建结果" : "预计剩余";
    if (terminal) {
      $("remaining-time").textContent = resultLabel(run);
    } else if (estimate?.remainingMs !== null && estimate?.remainingMs !== undefined) {
      $("remaining-time").textContent = `约 ${formatDuration(estimate.remainingMs, true)}`;
    } else {
      $("remaining-time").textContent = estimate?.overrunMs > 0 ? "比平时稍久" : "待估算";
    }
    $("sample-caption").textContent = !estimate?.sampleCount
      ? "进度按步骤估算，不等于实际耗时百分比；历史样本不足，暂不估计剩余时间。"
      : `进度与剩余时间参考最近 ${estimate.sampleCount} 次同类成功构建，仅供参考。`;
  }

  function renderDashboard() {
    if (!runtimeForeground || !state.monitoring) return;
    renderRuntimeChip();
    const run = displayedRun();
    renderHero(run);
    renderWarning();
    renderActiveRuns(run);
    renderJobs(run);
    renderRecentRuns();
    renderPollClock();
  }

  function renderDashboardClock() {
    if (!runtimeForeground || !state.monitoring) return;
    const run = displayedRun();
    renderHeroProgress(run, run ? calculateEstimate(run, Date.now(), false) : null);
    renderPollClock();
  }

  function renderPollClock() {
    const interval = currentPollInterval();
    const tokenLabel = state.hasToken ? "认证" : "匿名";
    const rate = Number.isFinite(state.rateRemaining) ? ` · 剩余额度 ${state.rateRemaining}` : "";
    const now = Date.now();
    let countdown;
    if (state.pollInFlight) {
      countdown = `正在刷新 · ${formatDuration(Math.max(0, now - state.pollStartedAt), true)}`;
    } else if (!state.nextPollAt) {
      countdown = state.lastAttemptAt ? "未安排自动刷新 · 可手动刷新" : "等待首次刷新";
    } else if (state.nextPollAt <= now) {
      countdown = `刷新已延迟 ${formatDuration(now - state.nextPollAt, true)} · 可手动刷新`;
    } else {
      const waitingForQuota = state.rateRemaining === 0 && state.rateResetAt > now;
      const label = waitingForQuota ? "额度恢复后刷新" : state.warning ? "下次重试" : "自动刷新";
      countdown = `${label} · ${formatDuration(Math.ceil((state.nextPollAt - now) / 1000) * 1000, true)}`;
    }
    $("poll-countdown").textContent = countdown + (discoveryQueue.length ? ` · 新构建扫描中（${discoveryQueue.length} 页待查）` : "");
    $("refresh-now").disabled = state.busy || state.pollInFlight || (state.rateRemaining === 0 && state.rateResetAt > now);
    $("poll-caption").textContent = state.lastPollAt
      ? `上次同步 ${formatClock(state.lastPollAt)} · ${tokenLabel}轮询 ${formatDuration(interval, true)}${rate}`
      : `等待首次同步 · ${tokenLabel}轮询 ${formatDuration(interval, true)}`;
    $("poll-caption").title = `最后尝试 ${formatClock(state.lastAttemptAt)} · 最后成功 ${formatClock(state.lastPollAt)} · 通知更新 ${formatClock(state.lastNotificationAt)}`;
  }

  function renderRuntimeChip() {
    const chip = $("runtime-chip");
    if (!state.ready) {
      chip.textContent = "宿主不可用";
      chip.dataset.state = "error";
    } else if (state.monitoring) {
      chip.textContent = state.warning ? "守望异常" : "后台守望中";
      chip.dataset.state = state.warning ? "warning" : "active";
    } else if (state.repository) {
      chip.textContent = "待启动";
      chip.dataset.state = "idle";
    } else {
      chip.textContent = "未配置";
      chip.dataset.state = "idle";
    }
  }

  function renderAll() {
    if (!runtimeForeground) return;
    renderRuntimeChip();
    renderSetup();
    if (state.monitoring) renderDashboard();
    setBusy(state.busy);
    setLoading(loadingView.visible, loadingView.title, loadingView.detail);
  }

  async function reconcileSession() {
    if (!state.monitoring) return;
    const sessions = await toolbox().background.listSessions();
    const existing = sessions.find((session) => session.sessionId === state.sessionId) || sessions[0];
    state.sessionId = existing?.sessionId || null;
    await ensureSession();
    await configureTimers();
  }

  async function boot() {
    renderAll();
    if (!toolbox()?.ready || !model) {
      $("host-caption").textContent = "ToolBox 宿主 API 不可用";
      renderRuntimeChip();
      return;
    }
    try {
      const ready = await toolbox().ready();
      state.ready = true;
      toolbox().runtime.onStateChanged((snapshot) => {
        runtimeClosing = snapshot.closing;
        runtimeForeground = snapshot.foreground && !snapshot.closing;
        if (runtimeForeground) {
          renderAll();
          if (state.monitoring) startForegroundClock();
        } else {
          stopForegroundClock();
          if (runtimeClosing) {
            activePoll?.invalidate();
            timingWork?.invalidate();
          }
        }
        if (!runtimeClosing && restorePending) resumeRestore();
      });
      toolbox().runtime.registerFlushHandler(async () => {
        await Promise.allSettled([bootPromise, pollCompletion, resumeInFlight, ...backgroundClockWork, ...userActions]);
        await persist(true);
      });
      $("host-caption").textContent = `ToolBox ${ready.hostVersion} · API ${ready.apiVersion}`;
      const saved = await toolbox().storage.get(STORAGE_KEY);
      restoreObject(saved);
      await loadToken();
      if (state.repository) $("repo-input").value = `https://github.com/${state.repository.fullName}`;
      if (state.monitoring) {
        await reconcileSession();
        renderAll();
        await pollGitHub(false);
      }
    } catch (error) {
      state.ready = false;
      $("host-caption").textContent = errorLabel(error);
    }
    renderAll();
  }

  $("load-repository").addEventListener("click", () => trackUserAction(readRepository));
  $("repo-input").addEventListener("keydown", (event) => {
    if (event.key === "Enter") trackUserAction(readRepository);
  });
  $("save-token").addEventListener("click", () => trackUserAction(async () => {
    if (!state.ready || state.busy) return;
    setBusy(true);
    try {
      const saved = await saveEnteredToken();
      showToast(saved ? "Token 已安全保存，下次打开自动复用" : state.hasToken ? "将继续使用已保存的 Token" : "请先输入 Token");
    } catch (error) {
      showToast(errorLabel(error));
    } finally {
      setBusy(false);
    }
  }));
  $("clear-token").addEventListener("click", () => trackUserAction(async () => {
    if (!state.ready || state.busy) return;
    setBusy(true);
    try {
      await toolbox().storage.secure.remove(TOKEN_KEY);
      state.token = null;
      state.hasToken = false;
      state.tokenError = "";
      state.rateRemaining = null;
      state.rateResetAt = null;
      $("token-input").value = "";
      renderTokenState();
      await persist();
      showToast("已清除保存的 Token");
    } catch (error) {
      showToast(errorLabel(error));
    } finally {
      setBusy(false);
    }
  }));
  $("change-repository").addEventListener("click", () => {
    state.repository = null;
    state.workflows = [];
    state.branches = [];
    state.branchCatalogComplete = false;
    state.discoveryRuns = [];
    state.config = null;
    $("repo-input").value = "";
    $("branch-manual").value = "";
    renderAll();
    persist().catch((error) => showToast(errorLabel(error)));
    $("repo-input").focus();
  });
  document.querySelectorAll('input[name="branch-mode"]').forEach((input) => {
    input.addEventListener("change", () => {
      const all = input.value === "all" && input.checked;
      $("branch-select").disabled = all;
      $("branch-manual").disabled = all;
      setBranchPickerOpen(false);
      updateStartButton();
    });
  });
  $("branch-select").addEventListener("click", () => {
    setBranchPickerOpen($("branch-options").hidden);
  });
  $("branch-picker").addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      setBranchPickerOpen(false);
      $("branch-select").focus();
    }
    if (event.key === "ArrowDown" && event.target === $("branch-select")) {
      event.preventDefault();
      setBranchPickerOpen(true);
      $("branch-options").querySelector('[aria-pressed="true"]')?.focus();
    }
  });
  document.addEventListener("click", (event) => {
    if (!$("branch-picker").contains(event.target)) setBranchPickerOpen(false);
  });
  $("branch-manual").addEventListener("input", updateStartButton);
  $("start-watching").addEventListener("click", () => trackUserAction(startWatching));
  $("refresh-now").addEventListener("click", () => trackUserAction(() => pollGitHub(true)));
  $("stop-watching").addEventListener("click", () => trackUserAction(stopWatching));
  $("open-github").addEventListener("click", () => openGitHub());
  $("raw-names").addEventListener("change", () => renderJobs(displayedRun()));
  $("toggle-history").addEventListener("click", () => {
    viewState.historyExpanded = !viewState.historyExpanded;
    renderRecentRuns();
  });

  if (toolbox()?.background?.onTimer) {
    toolbox().background.onTimer((event) => {
      if (runtimeClosing) return;
      if (event.key === POLL_TIMER) void pollGitHub(false);
      if (event.key === CLOCK_TIMER) {
        const work = clockTick(true);
        backgroundClockWork.add(work);
        void work.finally(() => backgroundClockWork.delete(work)).catch(() => {});
      }
    });
  }
  function resumeRestore() {
      if (runtimeClosing || resumeInFlight || !restorePending) return;
      restorePending = false;
      resumeInFlight = (async () => {
        await bootPromise;
        if (!state.ready || !state.monitoring) return;
        if (runtimeClosing) { restorePending = true; return; }
        if (state.pollInFlight) return;
        clockSessionId = null;
        await bounded(reconcileSession(), null, 10_000);
        if (runtimeClosing) { restorePending = true; return; }
        await pollGitHub(false);
      })().catch((error) => {
        if (runtimeClosing) restorePending = true;
        state.warning = "offline";
        state.warningMessage = `恢复后同步失败：${errorLabel(error)}`;
        renderAll();
      }).finally(() => {
        resumeInFlight = null;
        if (restorePending && !runtimeClosing) resumeRestore();
      });
  }
  if (toolbox()?.background?.onRestore) {
    toolbox().background.onRestore(() => {
      restorePending = true;
      resumeRestore();
    });
  }

  function startForegroundClock() {
    if (!runtimeForeground || !state.monitoring) return;
    clockTick(false);
    if (!foregroundClock) foregroundClock = setInterval(() => clockTick(false), 1000);
  }

  function stopForegroundClock() {
    if (!foregroundClock) return;
    clearInterval(foregroundClock);
    foregroundClock = null;
  }

  // Test hook: only tests define window.__TOOLBOX_TEST__ before loading this script,
  // so production never exposes internals or changes startup.
  const testHook = window.__TOOLBOX_TEST__;
  if (testHook) {
    ({ renderDashboard, renderDashboardClock, renderAll, showToast } = {
      renderDashboard, renderDashboardClock, renderAll, showToast, ...testHook.stubs });
    testHook.api = {
      state, model, viewState, renderDashboard, renderAll, chooseDisplayedRun, friendlyName, pollGitHub, clockTick, retireWork, processTerminalResults, liveRequestFor,
      saveEnteredToken, persist, restoreObject, acceptRuns, readRepository, stopWatching, userAgent: USER_AGENT,
      ageFrontPage: () => { lastFrontPageAt = 0; },
      setForeground: (value) => { runtimeForeground = value; },
      expire: () => activePoll?.invalidate(reliability.timeoutError()),
      pendingPages: () => discoveryQueue.length, pollInterval: () => currentPollInterval(),
    };
  }
  if (testHook?.boot !== false) bootPromise = boot();
})();
