import { useCallback, useEffect, useRef } from "react";
import { registerBackHandler } from "@/toolbox/systemBack.js";
import { ratioForThreshold, recordSurfaceCommit, resolveSurfaceTuning } from "@/toolbox/gesture-runtime.mjs";
import { subscribeGestureReset } from "./gestureLifecycle.js";

export function reducedMotion() {
  return document.documentElement.dataset.reduceMotion === "true"
    || window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
}

const panelStack = [];

// Only explicit dismissals wait for the exit. A navigation or completed operation
// can unmount the layer immediately without a late callback closing its successor.
export function usePanelMotion(open, onClose, { drawer = false, onBack } = {}) {
  const panel = useRef(null);
  const drag = useRef(null);
  const exit = useRef(null);
  const backRef = useRef(null);

  const dismiss = useCallback(() => {
    const node = panel.current;
    if (!node || exit.current) return;
    if (!node.animate || reducedMotion()) {
      onClose();
      return;
    }
    drag.current = null;
    const options = { duration: 200, easing: "cubic-bezier(.32,0,.65,.38)", fill: "forwards" };
    const transform = drawer ? "translateX(calc(-100% - 30px))" : "translateY(calc(100% + 48px + var(--safe-bottom)))";
    let slide;
    let fade = null;
    let finished;
    try {
      slide = node.animate([{ transform: getComputedStyle(node).transform }, { transform }], options);
      if (node.parentElement?.animate) {
        fade = node.parentElement.animate([
          { backgroundColor: getComputedStyle(node.parentElement).backgroundColor },
          { backgroundColor: "transparent" },
        ], options);
      }
      finished = Promise.resolve(slide.finished);
    } catch {
      try { slide?.cancel(); } catch { /* animation already torn down */ }
      try { fade?.cancel(); } catch { /* animation already torn down */ }
      onClose();
      return;
    }
    let timer = 0;
    const token = {
      dispose() {
        if (exit.current !== token) return false;
        exit.current = null;
        clearTimeout(timer);
        try { slide.cancel(); } catch { /* animation already torn down */ }
        try { fade?.cancel(); } catch { /* animation already torn down */ }
        node.inert = false;
        return true;
      },
      finish() {
        if (exit.current !== token) return;
        exit.current = null;
        clearTimeout(timer);
        if (node.isConnected) onClose();
        // Cancel only after React has unmounted the node. Canceling a
        // fill:forwards exit animation first snaps the sheet (and veil)
        // back on screen for a frame, which reads as a flicker.
        requestAnimationFrame(() => requestAnimationFrame(() => {
          try { slide.cancel(); } catch { /* animation already torn down */ }
          try { fade?.cancel(); } catch { /* animation already torn down */ }
          if (node.isConnected) node.inert = false;
        }));
      },
    };
    exit.current = token;
    node.style.transform = "";
    node.style.transition = "";
    node.inert = true;
    timer = setTimeout(token.finish, options.duration + 180);
    finished.then(token.finish, token.finish);
  }, [drawer, onClose]);

  useEffect(() => {
    if (!open) return undefined;
    const unsubReset = subscribeGestureReset(() => exit.current?.finish());
    return () => {
      unsubReset();
      exit.current?.dispose();
      drag.current = null;
    };
  }, [open]);

  const beginDrag = (kind, id, clientY) => {
    const node = panel.current;
    if (!node || exit.current || drag.current) return;
    const now = performance.now();
    drag.current = { kind, id, y: clientY, lastY: clientY, lastTime: now, velocity: 0 };
  };
  const moveDrag = (id, clientY) => {
    const motion = drag.current;
    if (!motion || motion.id !== id) return;
    const now = performance.now();
    const dt = Math.max(1, now - motion.lastTime);
    motion.velocity = (clientY - motion.lastY) / dt;
    motion.lastY = clientY;
    motion.lastTime = now;
    if (reducedMotion()) return;
    const y = Math.max(0, clientY - motion.y);
    const node = panel.current;
    if (!node) return;
    node.style.transition = "none";
    node.style.transform = `translate3d(0,${y}px,0)`;
  };
  const endDrag = (id, clientY, cancelled) => {
    const motion = drag.current;
    if (!motion || motion.id !== id) return;
    drag.current = null;
    const node = panel.current;
    if (!node) return;
    const distance = Math.max(0, clientY - motion.y);
    const threshold = resolveSurfaceTuning("sheetDismiss").sheetDismissThreshold(node.clientHeight);
    if (!cancelled && distance > threshold) {
      recordSurfaceCommit("sheetDismiss", {
        ratio: ratioForThreshold(distance, threshold),
        velocity: motion.velocity,
      });
      dismiss();
    } else {
      node.style.transition = reducedMotion() ? "none" : "transform 320ms var(--sp-press-release)";
      node.style.transform = "";
    }
  };

  useEffect(() => {
    if (!open) return undefined;
    const handle = panel.current?.querySelector(".sheetHandle");
    if (!handle) return undefined;
    const resetDrag = () => {
      const motion = drag.current;
      if (!motion) return;
      endDrag(motion.id, motion.y, true);
    };
    const onTouchStart = (event) => {
      if (event.touches.length !== 1) {
        resetDrag();
        return;
      }
      const touch = event.changedTouches[0];
      if (!touch) return;
      // A single new contact can reuse the ID of an interrupted drag.
      resetDrag();
      if (exit.current || event.target.closest?.("button")) return;
      if (event.cancelable) event.preventDefault();
      beginDrag("touch", touch.identifier, touch.clientY);
    };
    const onTouchMove = (event) => {
      const motion = drag.current;
      if (!motion || motion.kind !== "touch") return;
      if (!event.touches.length) {
        resetDrag();
        return;
      }
      const touch = [...event.changedTouches].find((item) => item.identifier === motion.id);
      if (!touch) return;
      if (event.cancelable) event.preventDefault();
      moveDrag(motion.id, touch.clientY);
    };
    const onTouchEnd = (event) => {
      const motion = drag.current;
      if (!motion || motion.kind !== "touch") return;
      const touch = [...event.changedTouches].find((item) => item.identifier === motion.id);
      if (!touch) return;
      endDrag(motion.id, touch.clientY, false);
    };
    const onTouchCancel = (event) => {
      const motion = drag.current;
      if (!motion || motion.kind !== "touch") return;
      const touch = [...event.changedTouches].find((item) => item.identifier === motion.id);
      if (!touch) return;
      endDrag(motion.id, touch.clientY, true);
    };
    const unsubReset = subscribeGestureReset(resetDrag);
    handle.addEventListener("touchstart", onTouchStart, { passive: false });
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", onTouchEnd);
    window.addEventListener("touchcancel", onTouchCancel);
    return () => {
      unsubReset();
      handle.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchCancel);
      resetDrag();
    };
  }, [open, dismiss]);

  useEffect(() => {
    backRef.current = () => {
      if (!exit.current) (onBack || dismiss)();
    };
  }, [dismiss, onBack]);

  useEffect(() => {
    if (!open) return undefined;
    const token = {};
    panelStack.push(token);
    const back = () => backRef.current?.();
    const unreg = registerBackHandler(back, drawer ? 10 : 20);
    const key = (event) => {
      if (panelStack[panelStack.length - 1] !== token) return;
      if (event.key !== "Escape" || event.isComposing || document.querySelector("dialog[open], [data-nf-popover='open']")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) back();
    };
    window.addEventListener("keydown", key, true);
    return () => {
      const idx = panelStack.lastIndexOf(token);
      if (idx >= 0) panelStack.splice(idx, 1);
      unreg();
      window.removeEventListener("keydown", key, true);
    };
  }, [open, drawer]);

  const release = (event) => {
    const motion = drag.current;
    if (!motion || motion.kind !== "pointer" || motion.id !== event.pointerId) return;
    endDrag(motion.id, event.clientY, event.type !== "pointerup");
  };

  const grip = {
    onPointerDown(event) {
      if (event.pointerType === "touch") return;
      if (!event.isPrimary || event.button !== 0 || exit.current || event.target.closest("button")) return;
      if (drag.current) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      beginDrag("pointer", event.pointerId, event.clientY);
    },
    onPointerMove(event) {
      const motion = drag.current;
      if (!motion || motion.kind !== "pointer" || motion.id !== event.pointerId) return;
      moveDrag(motion.id, event.clientY);
    },
    onPointerUp(event) { release(event); },
    onPointerCancel(event) { release(event); },
    onLostPointerCapture(event) { release(event); },
  };

  return { panel, dismiss, grip };
}
