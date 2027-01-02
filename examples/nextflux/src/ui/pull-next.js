// Pull-to-Next-Unread controller for the reader's .articleScroll / .nextRow.
// A gesture is only eligible when it starts at the true bottom of the article
// (or directly on .nextRow). A fling that merely ends at the bottom in the same
// gesture therefore cannot accidentally switch articles.

import { subscribeGestureReset } from "./gestureLifecycle.js";

const TAP_SLOP = 8;
const DEADZONE = 16;
const MAX_PULL = 88;
const RESISTANCE = 0.7;
const COMMIT_DISTANCE = 80;
const PULLBACK_CANCEL = 12;
const CLICK_BLOCK_MS = 450;

function rubberBand(raw) {
  const over = Math.max(0, raw - DEADZONE);
  return MAX_PULL * (1 - 1 / ((over * RESISTANCE) / MAX_PULL + 1));
}

function overlayOpen() {
  const layers = document.querySelectorAll(".sheetVeil, .lightbox, dialog[open], [role='dialog'][aria-modal='true']");
  for (const el of layers) {
    if (el.closest("[data-exiting='true'], [data-nextflux-released]")) continue;
    const style = window.getComputedStyle(el);
    if (style.visibility === "hidden" || style.pointerEvents === "none" || style.display === "none") continue;
    return true;
  }
  return false;
}

function hasSelection() {
  return Boolean(window.getSelection?.()?.toString());
}

function hasHorizontalScrollableAncestor(target, boundary) {
  let node = target;
  while (node && node !== boundary && node.nodeType === 1) {
    if (node.matches?.("pre, table, input, textarea, select, [role='slider']")) return true;
    if (node.scrollWidth > node.clientWidth + 4) {
      const overflowX = getComputedStyle(node).overflowX;
      if (overflowX === "auto" || overflowX === "scroll") return true;
    }
    node = node.parentElement;
  }
  return false;
}

export function attachPullNext({ row, scroller = null, getCopy, canPull = () => true, canStartPull = () => true, onCommit }) {
  if (!row) return () => {};
  const root = scroller || row;

  let state = "idle";
  let startX = 0;
  let startY = 0;
  let moved = false;
  let onRow = false;
  let peakDy = 0;
  let currentDy = 0;
  let blockClickUntil = 0;
  let blockClickTarget = null;
  let startTarget = null;
  let docClick = null;
  let momentumUntil = 0;
  let lastScrollAt = 0;
  let lastScrollTop = null;

  const isReducedMotion = () =>
    document.documentElement.dataset.reduceMotion === "true" ||
    window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;

  const atBottom = () => {
    if (!scroller) return true;
    return scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 6;
  };

  const clickIsBlocked = (target) => {
    if (performance.now() >= blockClickUntil) return false;
    const scope = blockClickTarget;
    return !scope || scope === target || Boolean(scope.contains?.(target));
  };

  const clearClickBlock = () => {
    blockClickUntil = 0;
    blockClickTarget = null;
    if (docClick) document.removeEventListener("click", docClick, true);
    docClick = null;
  };

  const armClickBlock = (target = startTarget, ms = CLICK_BLOCK_MS) => {
    blockClickUntil = performance.now() + ms;
    blockClickTarget = target === row || row.contains?.(target) ? row : target;
    if (docClick) return;
    docClick = (event) => {
      if (clickIsBlocked(event.target)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (performance.now() >= blockClickUntil) {
        clearClickBlock();
      }
    };
    document.addEventListener("click", docClick, true);
  };

  const paint = (visual, progress, armed, animate) => {
    const copy = getCopy?.();
    const reduce = isReducedMotion();
    const ease = animate && !reduce ? "transform 340ms var(--sp-press-release)" : "none";
    const shift = reduce ? 0 : visual;
    if (copy) {
      copy.style.transition = ease;
      copy.style.transform = shift > 0.2 ? `translate3d(0,${(-shift * 0.4).toFixed(2)}px,0)` : "";
    }
    const scale = armed && !reduce ? 1.015 : 1;
    row.style.transition = ease;
    row.style.transform = (shift > 0.2 || scale !== 1)
      ? `translate3d(0,${(-shift * 0.5).toFixed(2)}px,0) scale(${scale})`
      : "";
    row.style.setProperty("--pull-p", progress.toFixed(3));
    row.classList.toggle("pull", armed);
    const eyebrow = row.querySelector(".nextRowEyebrow");
    if (eyebrow) {
      const label = armed
        ? "松手进入下一篇"
        : progress > 0
          ? "继续上拉 · 蓄力切换"
          : "继续上拉或点击 · 下一篇未读";
      if (eyebrow.textContent !== label) eyebrow.textContent = label;
    }
  };

  const reset = (animate = true) => {
    state = "idle";
    onRow = false;
    peakDy = 0;
    currentDy = 0;
    paint(0, 0, false, animate);
  };

  const onInterrupt = (suppress = true) => {
    if (!suppress) clearClickBlock();
    if (state === "idle") return;
    if (suppress) armClickBlock();
    reset(false);
  };

  const onScroll = () => {
    const now = performance.now();
    const top = scroller ? scroller.scrollTop : 0;
    if (lastScrollAt && now - lastScrollAt < 80 && lastScrollTop !== top) {
      momentumUntil = now + 120;
    }
    lastScrollAt = now;
    lastScrollTop = top;
    if (state === "pulling" || state === "armed") onInterrupt();
  };

  const onScrollEnd = () => {
    momentumUntil = 0;
    lastScrollAt = 0;
    lastScrollTop = null;
  };

  const onTouchStart = (e) => {
    if (e.touches.length !== 1) {
      onInterrupt();
      return;
    }
    // A fresh contact must clear any unfinished pull before the new target
    // is tested, otherwise even an ineligible target can inherit the pull.
    onInterrupt(false);
    const touch = e.changedTouches[0];
    if (!touch || !canPull() || !canStartPull() || overlayOpen()) return;
    const target = e.target;
    const nearestRow = target?.closest?.(".nextRow") || null;
    const onNextRow = Boolean(row && (target === row || nearestRow === row));
    if (!onNextRow) {
      if (scroller) {
        if (!atBottom() || performance.now() < momentumUntil) return;
        if (hasSelection()) return;
        if (target?.closest?.("pre, table, input, textarea, select, [role='slider'], a, button")) return;
        if (hasHorizontalScrollableAncestor(target, scroller)) return;
      }
    } else if (hasSelection()) {
      return;
    }
    startTarget = onNextRow ? row : target;
    startX = touch.clientX;
    startY = touch.clientY;
    moved = false;
    onRow = onNextRow;
    peakDy = 0;
    currentDy = 0;
    state = "tracking";
  };

  const onTouchMove = (e) => {
    if (state === "idle") return;
    if (e.touches.length !== 1 || !canPull()) {
      onInterrupt();
      return;
    }
    if (overlayOpen()) {
      onInterrupt();
      return;
    }
    if (scroller && !onRow && !atBottom()) {
      onInterrupt();
      return;
    }
    const touch = e.touches[0];
    const dx = touch.clientX - startX;
    const dy = startY - touch.clientY;
    if (Math.hypot(dx, dy) > TAP_SLOP) moved = true;
    if (!moved) return;
    if (Math.abs(dx) > Math.abs(dy) * 0.9 || dy <= 0) {
      if (state === "pulling" || state === "armed") armClickBlock();
      reset(true);
      return;
    }
    if (e.cancelable) e.preventDefault();
    if (state === "tracking") {
      if (dy <= DEADZONE) return;
      state = "pulling";
    }
    const visual = rubberBand(dy);
    currentDy = dy;
    peakDy = Math.max(peakDy, dy);
    const progress = Math.min(1, visual / (MAX_PULL * 0.7));
    const armed = currentDy >= COMMIT_DISTANCE && peakDy - currentDy < PULLBACK_CANCEL;
    if (armed && state !== "armed") state = "armed";
    if (!armed && state === "armed") state = "pulling";
    paint(visual, progress, armed, false);
  };

  const onTouchEnd = (e) => {
    if (state === "idle") return;
    const ready = state === "armed" && currentDy >= COMMIT_DISTANCE && peakDy - currentDy < PULLBACK_CANCEL;
    if (moved) {
      armClickBlock();
      if (e.cancelable) e.preventDefault();
    }
    const commit = ready && canPull() && !overlayOpen();
    if (!commit) return reset(true);
    // Keep the final finger position through capture. Only a rejected turn springs back.
    state = "idle";
    onCommit(() => reset(true));
  };

  const onTouchCancel = () => {
    if (state === "idle") return;
    if (moved) armClickBlock();
    reset(false);
  };

  const onClickCapture = (e) => {
    if (!canPull() || (e.detail && clickIsBlocked(e.target) && performance.now() < blockClickUntil)) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const unsubReset = subscribeGestureReset(() => {
    onInterrupt(false);
    onScrollEnd();
  });
  root.addEventListener("touchstart", onTouchStart, { passive: true });
  root.addEventListener("touchmove", onTouchMove, { passive: false });
  root.addEventListener("touchend", onTouchEnd, { passive: false });
  root.addEventListener("touchcancel", onTouchCancel, { passive: true });
  root.addEventListener("click", onClickCapture, { capture: true });
  if (scroller) {
    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("scrollend", onScrollEnd, { passive: true });
  }
  window.addEventListener("resize", onInterrupt);
  window.addEventListener("hashchange", onInterrupt);

  return () => {
    unsubReset();
    root.removeEventListener("touchstart", onTouchStart);
    root.removeEventListener("touchmove", onTouchMove);
    root.removeEventListener("touchend", onTouchEnd);
    root.removeEventListener("touchcancel", onTouchCancel);
    root.removeEventListener("click", onClickCapture, { capture: true });
    if (scroller) {
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("scrollend", onScrollEnd);
    }
    window.removeEventListener("resize", onInterrupt);
    window.removeEventListener("hashchange", onInterrupt);
    clearClickBlock();
    reset(false);
  };
}

// Keep only the outgoing pixels, never a second active reader. The incoming
// reader can use either the prefetched replay or the worker's first batch.
export function turnArticle(scroller, id, open, restore) {
  const root = document.documentElement;
  const pane = scroller.closest(".nf-pane-reader");
  const navigate = () => {
    if (!scroller.isConnected || overlayOpen() || !open()) {
      restore();
      return false;
    }
    return true;
  };
  if (!pane || !document.startViewTransition || root.dataset.reduceMotion === "true"
    || root.dataset.nfPerf === "true"
    || root.dataset.nfPerfTier === "extreme" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    navigate();
    return;
  }

  let transition;
  let resume;
  let interrupted = false;
  const interrupt = () => {
    interrupted = true;
    resume?.();
    transition?.skipTransition();
  };
  const unsubscribe = subscribeGestureReset(interrupt);
  const events = ["resize", "pointerdown", "hashchange", "toolboxback", "keydown"];
  for (const type of events) window.addEventListener(type, interrupt, true);
  const cleanup = () => {
    resume?.();
    unsubscribe();
    for (const type of events) window.removeEventListener(type, interrupt, true);
    delete root.dataset.nfTurn;
  };

  root.dataset.nfTurn = "true";
  try {
    transition = document.startViewTransition(async () => {
      if (interrupted) return restore();
      if (!navigate()) return interrupt();
      await new Promise(resolve => {
        const ready = () => {
          const next = pane.querySelector(".articleScroll");
          if (next === scroller) return;
          if (!next || Number(next.dataset.readerId) !== Number(id)) return interrupt();
          if (next.querySelector('[data-reading-ready="true"], .v2Empty h3')) resume();
        };
        const observer = new MutationObserver(ready);
        // A slow store or failed worker must never freeze the view indefinitely.
        const timer = setTimeout(interrupt, 300);
        resume = () => {
          clearTimeout(timer);
          observer.disconnect();
          resume = null;
          resolve();
        };
        observer.observe(pane, { subtree: true, childList: true, attributeFilter: ["data-reading-ready"] });
        ready();
      });
    });
  } catch {
    cleanup();
    navigate();
    return;
  }
  transition.ready.catch(() => {});
  transition.finished.then(cleanup, cleanup);
}
