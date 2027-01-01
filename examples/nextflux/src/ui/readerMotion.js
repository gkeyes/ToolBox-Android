// A single progress value (0 = reading, 1 = list) drives both surfaces.
// The list remains mounted at its scroll position throughout the transition.
// Keep the underlying list transform-only (no group opacity) so WebView skips
// allocating a full-screen offscreen alpha buffer for the Virtuoso scroller.
export function listFrame(progress) {
  return {
    transform: `translate3d(${(progress - 1) * 20}%,0,0)`,
  };
}

let movingCount = 0;
const moveListeners = new Set();

export function isReaderMoving() {
  return movingCount > 0;
}

export function afterReaderMove(fn) {
  if (typeof fn !== "function") return () => {};
  if (!isReaderMoving()) {
    try { fn(); } catch { /* mirror flushMoveListeners: one bad listener must not break callers */ }
    return () => {};
  }
  moveListeners.add(fn);
  return () => moveListeners.delete(fn);
}

function flushMoveListeners() {
  if (movingCount > 0 || !moveListeners.size) return;
  const pending = [...moveListeners];
  moveListeners.clear();
  for (const fn of pending) {
    try { fn(); } catch { /* listener errors must not strand later tasks */ }
  }
}

function beginMoving() {
  movingCount += 1;
  if (typeof document !== "undefined") document.documentElement.dataset.nfMoving = "true";
}
function endMoving() {
  movingCount = Math.max(0, movingCount - 1);
  if (!movingCount) {
    if (typeof document !== "undefined") delete document.documentElement.dataset.nfMoving;
    flushMoveListeners();
  }
}

// Acquire an idempotent movement token so concurrent slides/gestures never
// prematurely clear dataset.nfMoving or strand queued listeners.
export function acquireMoving() {
  beginMoving();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    endMoving();
  };
}

const entrances = new WeakMap();

// Re-grab a moving reader at its painted position, including during the push.
export function grabReader(pane) {
  const offset = pane.getBoundingClientRect().left;
  entrances.get(pane)?.();
  return offset;
}

export function slideReader(pane, start, end, duration) {
  const list = pane.previousElementSibling;
  const options = { duration, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "both" };
  const frame = (progress) => ({ transform: `translate3d(${progress * 100}%,0,0)` });
  const releaseMoving = acquireMoving();
  let front;
  let back;
  let finished;
  try {
    front = pane.animate([frame(start), frame(end)], options);
    back = list?.animate([listFrame(start), listFrame(end)], options);
    finished = Promise.resolve(front.finished);
  } catch {
    try { front?.cancel(); } catch { /* animation already torn down */ }
    try { back?.cancel(); } catch { /* animation already torn down */ }
    releaseMoving();
    return { cancel() {}, finished: Promise.resolve() };
  }
  let cancelled = false;
  let guard = setTimeout(() => {
    if (end === 0) cancel();
    else finishMoving();
  }, duration + 160);
  const finishMoving = () => {
    clearTimeout(guard);
    releaseMoving();
  };
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    if (entrances.get(pane) === cancel) entrances.delete(pane);
    try { front.cancel(); } catch { /* animation already torn down */ }
    try { back?.cancel(); } catch { /* animation already torn down */ }
    finishMoving();
  };
  // The resting list has no transform, so fixed descendants and glass layers
  // don't keep an extra containing block while the reader is idle.
  if (end === 0) {
    entrances.set(pane, cancel);
    finished.then(cancel, cancel);
  } else {
    finished.then(finishMoving, finishMoving);
  }
  return { cancel, finished };
}
