import { useEffect } from "react";
import { toast } from "sonner";
import { subscribeGestureReset } from "./gestureLifecycle.js";
import { ratioForThreshold, recordSurfaceCommit, resolveSurfaceTuning } from "@/toolbox/gesture-runtime.mjs";

const BACK_VIEWS = new Set(["search"]);
const DRAWER_VIEWS = new Set(["today", "all", "board", "feed", "category", "starred"]);

function motionDisabled() {
  if (typeof document === "undefined") return true;
  const root = document.documentElement;
  return root.dataset.reduceMotion === "true"
    || root.dataset.nfPerf === "true"
    || root.dataset.nfPerfTier === "extreme"
    || window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
}

function overlayOpen() {
  const layers = document.querySelectorAll(".sheetVeil, .veil, .lightbox, dialog[open], [role='dialog'][aria-modal='true']");
  for (const el of layers) {
    if (el.closest("[data-exiting='true'], [data-nextflux-released]")) continue;
    const style = window.getComputedStyle(el);
    if (style.visibility === "hidden" || style.pointerEvents === "none" || style.display === "none") continue;
    return true;
  }
  return false;
}

function hasHorizontalScrollableAncestor(target, boundary) {
  let node = target;
  while (node && node !== boundary && node.nodeType === 1) {
    if (node.matches?.("pre, table, input, textarea, select, [role='slider']")) return true;
    // Vertical scrollers compute overflow-x: auto per CSS Overflow; a single
    // wide child must never disable swipe-to-open-sidebar across the whole list.
    if (
      !node.matches?.("[data-virtuoso-scroller], .v2ListBody, .boardScroll, .searchScroll, .articleScroll")
      && node.scrollWidth > node.clientWidth + 4
    ) {
      const overflowX = window.getComputedStyle(node).overflowX;
      if (overflowX === "auto" || overflowX === "scroll") return true;
    }
    node = node.parentElement;
  }
  return false;
}

// Screen-level swipe back for non-reader views, and right-swipe drawer reveal on Today.
// ReaderView keeps its own right-swipe-back while an article is open.
export function useSwipeBack(stageRef, { route, drawerOpen, nav }) {
  const view = route?.view || "today";
  const articleOpen = route?.articleId != null;
  const routeFeedId = route?.feedId ?? null;
  const routeCategoryId = route?.categoryId ?? null;

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    const canBack = BACK_VIEWS.has(view) && !articleOpen && !drawerOpen;
    const canEdgeOpen = DRAWER_VIEWS.has(view) && !articleOpen && !drawerOpen;
    if (!canBack && !canEdgeOpen) return undefined;

    const previousTouchAction = stage.style.touchAction;
    stage.style.touchAction = "pan-y";

    let gesture = null;
    let resetTimer = 0;
    let suppressClickUntil = 0;

    const clearReset = () => {
      if (resetTimer) {
        clearTimeout(resetTimer);
        resetTimer = 0;
      }
    };
    const clearStage = () => {
      clearReset();
      stage.style.transition = "none";
      stage.style.transform = "";
      stage.style.willChange = "";
    };
    const restore = (immediate) => {
      clearReset();
      if (immediate || motionDisabled()) {
        stage.style.transition = "none";
        stage.style.transform = "";
        stage.style.willChange = "";
        return;
      }
      stage.style.transition = "transform 230ms var(--sp-press-release)";
      stage.style.transform = "translate3d(0,0,0)";
      resetTimer = setTimeout(() => {
        resetTimer = 0;
        stage.style.transition = "none";
        stage.style.transform = "";
        stage.style.willChange = "";
      }, 260);
    };
    const suppressClick = () => {
      suppressClickUntil = performance.now() + 380;
    };
    const abortGesture = (immediate = true) => {
      const moved = gesture?.mode === "back" && gesture.axis === "x";
      gesture = null;
      if (moved) {
        if (!immediate) suppressClick();
        else suppressClickUntil = 0;
        restore(immediate);
      } else {
        if (immediate) suppressClickUntil = 0;
        clearStage();
      }
    };

    const beginGesture = (kind, id, x, y, pointerType = "") => {
      if (drawerOpen || overlayOpen()) return;
      const mode = canEdgeOpen ? "edge" : "back";
      const tuning = resolveSurfaceTuning(mode === "edge" ? "edgeOpen" : "swipeBack");
      if (!Number.isFinite(x)) return;
      if (hasHorizontalScrollableAncestor(eventTarget, stage)) return;

      clearReset();
      stage.style.transition = "none";
      stage.style.transform = "";
      gesture = {
        kind,
        id,
        pointerType,
        mode,
        tuning,
        edgeStart: x <= tuning.systemEdgePx,
        startX: x,
        startY: y,
        lastTime: performance.now(),
        velocity: 0,
        axis: "",
        x: 0,
        peak: 0,
        width: stage.clientWidth || window.innerWidth || 390,
      };
    };

    // Keep the touch target local to the native listener; pointer listeners pass it explicitly.
    let eventTarget = stage;
    const begin = (kind, id, x, y, target, pointerType = "") => {
      const previousTarget = eventTarget;
      eventTarget = target || stage;
      beginGesture(kind, id, x, y, pointerType);
      eventTarget = previousTarget;
    };

    const moveGesture = (id, clientX, clientY, event) => {
      if (!gesture || gesture.id !== id) return;
      if (overlayOpen()) {
        abortGesture(true);
        return;
      }
      const dx = clientX - gesture.startX;
      const dy = clientY - gesture.startY;
      if (!gesture.axis) {
        const tuning = gesture.tuning;
        const lockPx = gesture.edgeStart ? Math.max(tuning.axisLockPx, 18) : tuning.axisLockPx;
        if (Math.max(Math.abs(dx), Math.abs(dy)) < lockPx) return;
        const ratio = gesture.mode === "edge" && gesture.startX > tuning.edgeZone ? 1.35 : 1.25;
        if (dx > 0 && dx > Math.abs(dy) * ratio) {
          gesture.axis = "x";
          if (gesture.kind === "pointer") {
            try {
              stage.setPointerCapture?.(gesture.id);
            } catch { /* Synthetic pointer events have no capturable target. */ }
          }
        } else {
          // Vertical scrolling, left swipe, or tap: leave it to the page.
          gesture = null;
          clearStage();
          return;
        }
      }
      if (gesture.axis !== "x") return;
      if (event?.cancelable) event.preventDefault();

      if (gesture.mode === "back") {
        const nextX = Math.max(0, Math.min(gesture.width, dx));
        const now = performance.now();
        const dt = Math.max(1, now - gesture.lastTime);
        gesture.velocity = (nextX - gesture.x) / dt;
        gesture.lastTime = now;
        gesture.x = nextX;
        gesture.peak = Math.max(gesture.peak, nextX);
        stage.style.transform = `translate3d(${nextX.toFixed(1)}px,0,0)`;
      } else {
        const now = performance.now();
        const dt = Math.max(1, now - gesture.lastTime);
        const nextX = Math.max(0, Math.min(gesture.width, dx));
        gesture.velocity = (nextX - gesture.x) / dt;
        gesture.lastTime = now;
        gesture.x = nextX;
        gesture.peak = Math.max(gesture.peak, nextX);
      }
    };

    const finishGesture = (id, cancelled) => {
      if (!gesture || gesture.id !== id) return;
      if (overlayOpen()) {
        abortGesture(true);
        return;
      }
      const current = gesture;
      gesture = null;
      if (current.mode === "edge") {
        const tuning = current.tuning;
        const freshMove = performance.now() - current.lastTime < 100;
        const nearEdge = current.startX <= tuning.edgeZone;
        const threshold = tuning.edgeMinPx(nearEdge);
        const farEnough = current.x >= threshold;
        const fastFlick = freshMove && current.x >= tuning.fastFlickPx && current.velocity > tuning.edgeFlickVelocity;
        if (!cancelled && current.axis === "x" && (farEnough || fastFlick)) {
          recordSurfaceCommit("edgeOpen", {
            ratio: ratioForThreshold(current.x, threshold),
            velocity: current.velocity,
          });
          clearStage();
          toast.dismiss();
          nav?.openDrawer?.();
        }
        return;
      }
      if (current.axis !== "x") {
        clearStage();
        return;
      }
      suppressClick();
      const tuning = current.tuning;
      const freshMove = performance.now() - current.lastTime < 100;
      const fastFlick = freshMove && current.x > 50 * tuning.scale && current.velocity > tuning.backFlickVelocity;
      const pulledBack = current.peak - current.x >= tuning.fastFlickPx;
      const threshold = tuning.swipeBackCommitPx(current.width);
      const commit = !cancelled && !pulledBack && (current.x > threshold || fastFlick);
      if (commit) {
        recordSurfaceCommit("swipeBack", {
          ratio: ratioForThreshold(current.x, threshold),
          velocity: current.velocity,
        });
        clearStage();
        toast.dismiss();
        nav?.goToday?.();
      } else {
        restore(false);
      }
    };

    const onPointerDown = (event) => {
      if (event.pointerType === "touch") return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      if (gesture) {
        abortGesture(true);
        return;
      }
      if (!event.isPrimary) return;
      begin("pointer", event.pointerId, event.clientX, event.clientY, event.target, event.pointerType || "mouse");
    };
    const onPointerMove = (event) => {
      if (!gesture || gesture.kind !== "pointer" || gesture.id !== event.pointerId) return;
      moveGesture(gesture.id, event.clientX, event.clientY, event);
    };
    const onPointerUp = (event) => {
      if (!gesture || gesture.kind !== "pointer") return;
      finishGesture(event.pointerId, false);
    };
    const onPointerCancel = (event) => {
      if (!gesture || gesture.kind !== "pointer" || gesture.id !== event.pointerId) return;
      const mode = gesture.mode;
      const moved = gesture.axis === "x";
      const id = gesture.id;
      if (id !== event.pointerId) return;
      gesture = null;
      if (mode === "back" && moved) {
        suppressClick();
        restore(false);
      } else {
        clearStage();
      }
    };
    const onLostCapture = (event) => {
      if (!gesture || gesture.kind !== "pointer" || gesture.id !== event.pointerId) return;
      onPointerCancel(event);
    };
    const onTouchStart = (event) => {
      if (event.touches.length !== 1) {
        abortGesture(true);
        return;
      }
      const touch = event.changedTouches[0];
      if (!touch) return;
      abortGesture(true);
      begin("touch", touch.identifier, touch.clientX, touch.clientY, event.target, "touch");
    };
    const onTouchMove = (event) => {
      if (!gesture || gesture.kind !== "touch") return;
      if (!event.touches.length) {
        abortGesture(true);
        return;
      }
      const touch = [...event.changedTouches].find((item) => item.identifier === gesture.id);
      if (!touch) return;
      moveGesture(gesture.id, touch.clientX, touch.clientY, event);
    };
    const onTouchEnd = (event) => {
      if (!gesture || gesture.kind !== "touch") return;
      const touch = [...event.changedTouches].find((item) => item.identifier === gesture.id);
      if (!touch) return;
      finishGesture(gesture.id, false);
    };
    const onTouchCancel = (event) => {
      if (!gesture || gesture.kind !== "touch") return;
      const touch = [...event.changedTouches].find((item) => item.identifier === gesture.id);
      if (!touch) return;
      const current = gesture;
      gesture = null;
      if (current.mode === "back" && current.axis === "x") {
        suppressClick();
        restore(false);
      } else {
        clearStage();
      }
    };
    const onClickCapture = (event) => {
      if (performance.now() >= suppressClickUntil) return;
      event.preventDefault();
      event.stopPropagation();
      suppressClickUntil = 0;
    };

    const onResize = () => abortGesture(true);
    const unsubReset = subscribeGestureReset(() => abortGesture(true));
    stage.addEventListener("pointerdown", onPointerDown);
    stage.addEventListener("pointermove", onPointerMove, { passive: false });
    stage.addEventListener("pointerup", onPointerUp);
    stage.addEventListener("pointercancel", onPointerCancel);
    stage.addEventListener("lostpointercapture", onLostCapture);
    stage.addEventListener("click", onClickCapture, true);
    stage.addEventListener("touchstart", onTouchStart, { passive: false });
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", onTouchEnd);
    window.addEventListener("touchcancel", onTouchCancel);
    // Pointer capture is only taken after the axis locks; a release outside
    // the stage before that must still finish the gesture (mirrors the
    // window-level touch listeners and Sidebar's pointerup/pointercancel).
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("resize", onResize);

    return () => {
      unsubReset();
      stage.removeEventListener("pointerdown", onPointerDown);
      stage.removeEventListener("pointermove", onPointerMove);
      stage.removeEventListener("pointerup", onPointerUp);
      stage.removeEventListener("pointercancel", onPointerCancel);
      stage.removeEventListener("lostpointercapture", onLostCapture);
      stage.removeEventListener("click", onClickCapture, true);
      stage.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchCancel);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("resize", onResize);
      gesture = null;
      clearStage();
      stage.style.touchAction = previousTouchAction;
    };
  }, [stageRef, view, articleOpen, routeFeedId, routeCategoryId, drawerOpen, nav]);
}
