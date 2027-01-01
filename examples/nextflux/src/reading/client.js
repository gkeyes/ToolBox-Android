import { runtimeForeground } from "../toolbox/foreground.js";

let nextTaskId = 0;

const DEFAULT_IDLE_MS = 30000;
const DEFAULT_MAX_OPERATIONS = 48;
const FRAME_BUDGET_MS = 4;
const FIRST_BATCH_OPERATIONS = 96;
const FIRST_BATCH_BUDGET_MS = 8;

const defaultSchedule = (callback) => requestAnimationFrame(callback);
const defaultUnschedule = (handle) => cancelAnimationFrame(handle);
const defaultNow = () => performance.now();
const defaultCreateReadingWorker = () => new Worker(new URL("./worker.js", import.meta.url), { type: "module" });

function emptyReadingStats() {
  return {
    workerCreates: 0, workerReuses: 0, workerTerminations: 0, idleRecycles: 0,
    workerCrashes: 0, tasksStarted: 0, tasksCompleted: 0, tasksCancelled: 0, tasksFailed: 0,
  };
}

export function createReadingEngine({
  createWorker = defaultCreateReadingWorker,
  idleMs = DEFAULT_IDLE_MS,
  persistent = true,
  foreground = null,
  schedule = defaultSchedule,
  unschedule = defaultUnschedule,
  now = defaultNow,
} = {}) {
  const stats = emptyReadingStats();
  const tasks = new Map();
  let worker = null;
  let activeTask = null;
  let idleTimer = null;
  let disposed = false;

  function clearIdle() {
    if (idleTimer != null) clearTimeout(idleTimer);
    idleTimer = null;
  }

  function detach(target) {
    target?.removeEventListener?.("message", onMessage);
    target?.removeEventListener?.("error", onWorkerFailure);
    target?.removeEventListener?.("messageerror", onWorkerFailure);
  }

  function terminateWorker(recycled = false) {
    clearIdle();
    if (!worker) return;
    const dying = worker;
    worker = null;
    detach(dying);
    try { dying.terminate(); } catch { /* already gone */ }
    stats.workerTerminations += 1;
    if (recycled) stats.idleRecycles += 1;
  }

  function scheduleIdleRecycle() {
    clearIdle();
    if (!persistent || disposed || !worker || tasks.size > 0) return;
    const delay = typeof idleMs === "function" ? idleMs() : idleMs;
    if (!Number.isFinite(delay) || delay < 0) return;
    if (delay === 0 || foreground?.get?.() === false) { terminateWorker(true); return; }
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (!worker || tasks.size > 0) return;
      terminateWorker(true);
    }, delay);
    idleTimer?.unref?.();
  }

  function ensureWorker() {
    clearIdle();
    if (worker) { stats.workerReuses += 1; return worker; }
    const created = createWorker();
    worker = created;
    stats.workerCreates += 1;
    created?.addEventListener?.("message", onMessage);
    created?.addEventListener?.("error", onWorkerFailure);
    created?.addEventListener?.("messageerror", onWorkerFailure);
    return created;
  }

  function onMessage({ data }) {
    const task = tasks.get(data?.id);
    if (!task) return;
    task.receive(data);
  }

  function onWorkerFailure(event) {
    event?.preventDefault?.();
    if (!worker) return;
    stats.workerCrashes += 1;
    const dying = worker;
    worker = null;
    clearIdle();
    detach(dying);
    try { dying.terminate(); } catch { /* already gone */ }
    stats.workerTerminations += 1;
    const dropped = [...tasks.values()];
    tasks.clear();
    activeTask = null;
    for (const task of dropped) task.fail(undefined, true);
  }

  const unsubscribeForeground = foreground?.listen?.((visible) => {
    if (!visible && tasks.size === 0) terminateWorker(true);
  });

  function start(config = {}) {
    if (disposed) throw new Error("Reading engine disposed");
    const id = ++nextTaskId;
    activeTask?.cancel();
    stats.tasksStarted += 1;
    const {
      apply, onMetadata, onBatch, onDone, onError, shouldPause,
      immediateFirstBatch = false, maxOperations, firstBatchOperations = FIRST_BATCH_OPERATIONS,
      firstBatchMs = FIRST_BATCH_BUDGET_MS,
    } = config;

    let operations = [], cursor = 0, done = false, incoming = [], requestedNext = false;
    let frame = null, cancelled = false, finished = false, paused = false, firstBatch = true;
    const isPaused = () => Boolean(shouldPause?.());
    const scheduleMount = () => {
      if (frame == null && !cancelled && !finished) frame = schedule(mount);
    };

    function requestNext() {
      if (cancelled || finished || done || requestedNext || incoming.length || !worker) return;
      requestedNext = true;
      worker.postMessage({ type: "reading:next", id });
    }

    function adopt(batch) {
      operations = batch.operations;
      cursor = 0;
      done = batch.done;
      // Pipeline the next worker batch while this one mounts on screen.
      if (!done && !isPaused()) requestNext();
    }

    function release() {
      finished = true;
      if (frame != null) { unschedule(frame); frame = null; }
      tasks.delete(id);
      if (activeTask === task) activeTask = null;
      if (persistent) scheduleIdleRecycle();
      else terminateWorker();
    }

    function complete() {
      if (cancelled || finished) return;
      stats.tasksCompleted += 1;
      release();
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
        : (explicitLimit == null ? DEFAULT_MAX_OPERATIONS : explicitLimit);
      const budget = immediate ? firstBatchMs : FRAME_BUDGET_MS;
      const startedAt = now();
      let count = 0;
      try {
        for (;;) {
          if (cursor >= operations.length) {
            if (done) { complete(); return; }
            if (incoming.length) { adopt(incoming.shift()); continue; }
            break;
          }
          if (count >= limit) break;
          if (count > 0 && now() - startedAt >= budget) break;
          apply(operations[cursor++]);
          count += 1;
        }
        onBatch?.();
        if (cursor >= operations.length && done) { complete(); return; }
        if (isPaused()) { paused = true; return; }
        if (cursor >= operations.length) {
          // Current batch is exhausted. Adopt a pipelined batch immediately;
          // otherwise ask the worker (no-op when a request is already in
          // flight) and continue as soon as it arrives.
          if (incoming.length) scheduleMount();
          else requestNext();
          return;
        }
        scheduleMount();
      } catch { task.fail(); }
    }

    const task = {
      id,
      resume() {
        if (cancelled || finished || !paused || isPaused()) return;
        paused = false;
        scheduleMount();
      },
      cancel() {
        if (cancelled || finished) return;
        cancelled = true;
        stats.tasksCancelled += 1;
        if (frame != null) { unschedule(frame); frame = null; }
        tasks.delete(id);
        if (activeTask === task) activeTask = null;
        if (persistent) {
          try { worker?.postMessage({ type: "reading:cancel", id }); } catch { /* worker already closed */ }
          scheduleIdleRecycle();
        } else terminateWorker();
      },
      fail(message, workerGone = false) {
        if (cancelled || finished) return;
        cancelled = true;
        stats.tasksFailed += 1;
        if (frame != null) { unschedule(frame); frame = null; }
        tasks.delete(id);
        if (activeTask === task) activeTask = null;
        if (!workerGone) {
          if (persistent) scheduleIdleRecycle();
          else terminateWorker();
        }
        onError?.(new Error(message || "正文加载失败，请返回列表重试，或复制链接阅读。"));
      },
      receive(data) {
        if (cancelled || finished) return;
        if (data?.type === "reading:error") { task.fail(data.message); return; }
        if (data?.type !== "reading:batch") return;
        requestedNext = false;
        if (data.metadata) onMetadata?.(data.metadata);
        const batch = {
          operations: Array.isArray(data.operations) ? data.operations : [],
          done: Boolean(data.done),
        };
        // A pipelined batch may arrive before the current one is fully mounted.
        if (cursor < operations.length) { incoming.push(batch); return; }
        adopt(batch);
        const mountNow = firstBatch && immediateFirstBatch && !isPaused();
        if (mountNow) mount(); else scheduleMount();
      },
    };

    tasks.set(id, task);
    activeTask = task;
    try {
      const activeWorker = ensureWorker();
      activeWorker.postMessage({ type: "reading:start", id, html: config.html, baseUrl: config.baseUrl, title: config.title });
    } catch { task.fail(); }
    return task;
  }

  return {
    start,
    stats: () => ({
      ...stats,
      workerAlive: Boolean(worker),
      activeTask: activeTask ? activeTask.id : null,
      pendingTasks: tasks.size,
    }),
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const task of [...tasks.values()]) task.cancel();
      tasks.clear();
      activeTask = null;
      unsubscribeForeground?.();
      terminateWorker();
    },
  };
}

let sharedReadingEngine = null;

function getSharedReadingEngine() {
  if (!sharedReadingEngine) {
    sharedReadingEngine = createReadingEngine({
      createWorker: defaultCreateReadingWorker,
      idleMs: DEFAULT_IDLE_MS,
      persistent: true,
      foreground: runtimeForeground,
    });
  }
  return sharedReadingEngine;
}

export function getReadingWorkerStats() {
  if (!sharedReadingEngine) {
    return { ...emptyReadingStats(), workerAlive: false, activeTask: null, pendingTasks: 0 };
  }
  return sharedReadingEngine.stats();
}

export function startProgressiveReading(config, deps = {}) {
  const { engine, createWorker, ...rest } = deps;
  if (engine) return engine.start(config);
  if (createWorker) {
    return createReadingEngine({ ...rest, createWorker, persistent: false }).start(config);
  }
  return getSharedReadingEngine().start(config);
}

export function createHighlightQueue({
  createWorker = () => new Worker(new URL("../lib/highlight-worker.js", import.meta.url), { type: "module" }),
  schedule = (callback) => setTimeout(callback, 0),
  unschedule = (handle) => clearTimeout(handle),
  idleMs = 10000,
  foreground,
} = {}) {
  let worker, active, scheduled, idleTimer = null, disposed = false, nextId = 0;
  const pending = [];
  const clearIdle = () => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = null;
  };
  const terminateWorker = () => {
    clearIdle();
    if (!worker) return;
    worker.removeEventListener("message", receive);
    worker.removeEventListener("error", failed);
    worker.removeEventListener("messageerror", failed);
    worker.terminate();
    worker = null;
  };
  const scheduleIdleTerminate = () => {
    clearIdle();
    if (disposed || !worker || active || pending.length) return;
    const delay = typeof idleMs === "function" ? idleMs() : idleMs;
    if (!Number.isFinite(delay) || delay < 0) return;
    if (delay === 0 || foreground?.get?.() === false) { terminateWorker(); return; }
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (!active && !pending.length) terminateWorker();
    }, delay);
    idleTimer?.unref?.();
  };
  const unsubForeground = foreground?.listen?.((visible) => {
    if (!visible && !active && !pending.length) terminateWorker();
  });
  const pump = () => {
    scheduled = null;
    if (disposed || active) return;
    active = pending.shift();
    if (!active) { scheduleIdleTerminate(); return; }
    clearIdle();
    try {
      if (!worker) {
        worker = createWorker();
        worker.addEventListener("message", receive);
        worker.addEventListener("error", failed);
        worker.addEventListener("messageerror", failed);
      }
      worker.postMessage({ type: "highlight:run", id: active.id, code: active.code, language: active.language });
    } catch { failed(); }
  };
  const queuePump = () => { if (!disposed && !active && scheduled == null && pending.length) scheduled = schedule(pump); };
  const receive = ({ data }) => {
    if (disposed || !active || data.id !== active.id) return;
    const task = active;
    active = null;
    if (!task.cancelled && data.type === "highlight:result") task.publish(data.html);
    if (pending.length) queuePump();
    else scheduleIdleTerminate();
  };
  const failed = () => { terminateWorker(); active = null; queuePump(); };
  return {
    enqueue(code, language, publish) {
      if (disposed) return () => {};
      clearIdle();
      const task = { id: ++nextId, code, language, publish, cancelled: false };
      pending.push(task);
      queuePump();
      return () => {
        task.cancelled = true;
        const index = pending.indexOf(task);
        if (index >= 0) pending.splice(index, 1);
      };
    },
    dispose() {
      disposed = true;
      unsubForeground?.();
      if (scheduled != null) unschedule(scheduled);
      pending.length = 0;
      active = null;
      terminateWorker();
    },
  };
}

// Do not even construct a Shiki worker for offscreen blocks. Leaving the near
// viewport cancels queued work; an in-flight result is discarded by its lease.
export function observeCodeVisibility(element, enqueue, Observer = globalThis.IntersectionObserver) {
  let cancel, completed = false;
  if (!Observer) return () => {}; // readable plaintext remains a safe fallback
  const observer = new Observer((entries) => {
    for (const entry of entries) {
      if (entry.target !== element || completed) continue;
      if (entry.isIntersecting && !cancel) {
        cancel = enqueue(() => { completed = true; observer.disconnect(); });
      } else if (!entry.isIntersecting && cancel) { cancel(); cancel = null; }
    }
  }, { root: element.closest(".article-scroll-area"), rootMargin: "600px 0px" });
  observer.observe(element);
  return () => { observer.disconnect(); cancel?.(); };
}
