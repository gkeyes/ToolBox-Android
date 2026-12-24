let nextTaskId = 0;

// All DOM work is bounded by both a time budget and an operation cap. Waiting
// for the next pull until this batch is mounted gives the worker backpressure.
export function startProgressiveReading({ html, baseUrl, title, apply, onMetadata, onBatch, onDone, onError, shouldPause, immediateFirstBatch = false, maxOperations = 48 }, {
  createWorker = () => new Worker(new URL("./worker.js", import.meta.url), { type: "module" }),
  schedule = (callback) => requestAnimationFrame(callback),
  unschedule = (handle) => cancelAnimationFrame(handle),
  now = () => performance.now(),
} = {}) {
  const id = ++nextTaskId;
  let worker, frame, cancelled = false, paused = false, operations = [], cursor = 0, done = false;
  const fail = (message) => {
    if (cancelled) return;
    cancel();
    onError(new Error(message || "正文加载失败，请返回列表重试，或复制链接阅读。"));
  };
  const mount = () => {
    frame = null;
    if (cancelled) return;
    const start = now();
    const operationLimit = typeof maxOperations === "function" ? maxOperations() : maxOperations;
    let count = 0;
    try {
      while (cursor < operations.length && count < operationLimit && (count === 0 || now() - start < 4)) {
        apply(operations[cursor++]);
        count += 1;
      }
      onBatch?.();
      if (cursor === operations.length && done) { worker.terminate(); onDone?.(); }
      else if (shouldPause?.()) paused = true;
      else if (cursor < operations.length) frame = schedule(mount);
      else { operations = []; cursor = 0; worker.postMessage({ type: "reading:next", id }); }
    } catch { fail(); }
  };
  let firstBatch = true;
  const message = ({ data }) => {
    if (cancelled || data.id !== id) return;
    if (data.type === "reading:error") { fail(data.message); return; }
    if (data.type !== "reading:batch") return;
    if (data.metadata) onMetadata?.(data.metadata);
    operations = data.operations;
    cursor = 0;
    done = data.done;
    const mountNow = firstBatch && immediateFirstBatch && !shouldPause?.();
    firstBatch = false;
    if (mountNow) mount();
    else frame = schedule(mount);
  };
  function cancel() {
    cancelled = true;
    if (frame != null) unschedule(frame);
    worker?.removeEventListener("message", message);
    worker?.removeEventListener("error", failed);
    worker?.removeEventListener("messageerror", failed);
    worker?.terminate();
    operations = [];
  }
  const failed = (event) => { event.preventDefault?.(); fail(); };
  try {
    worker = createWorker();
    worker.addEventListener("message", message);
    worker.addEventListener("error", failed);
    worker.addEventListener("messageerror", failed);
    worker.postMessage({ type: "reading:start", id, html, baseUrl, title });
  } catch { fail(); }
  return { id, cancel, resume() {
    if (cancelled || !paused || shouldPause?.()) return;
    paused = false;
    frame = schedule(mount);
  } };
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
