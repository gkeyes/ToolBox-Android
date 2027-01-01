import { runtimeForeground } from "@/toolbox/foreground.js";

// Reset active gesture/drag state on every host or WebView lifecycle boundary.
// Android WebView can swallow touchend/touchcancel when switching apps without
// firing blur or visibilitychange, so subscribing to runtimeForeground too
// ensures stale touch:0 state never hijacks the first touch after resuming.
export function subscribeGestureReset(handler) {
  if (typeof handler !== "function") return () => {};
  const reset = () => {
    try { handler(); } catch { /* cleanup listeners must never break lifecycle */ }
  };
  const unsubFg = runtimeForeground.listen(() => reset());
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", reset);
    document.addEventListener("freeze", reset);
  }
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", reset);
    window.addEventListener("pageshow", reset);
    window.addEventListener("blur", reset);
    window.addEventListener("contextmenu", reset);
  }
  return () => {
    unsubFg?.();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", reset);
      document.removeEventListener("freeze", reset);
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", reset);
      window.removeEventListener("pageshow", reset);
      window.removeEventListener("blur", reset);
      window.removeEventListener("contextmenu", reset);
    }
  };
}
