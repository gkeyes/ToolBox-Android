import { useMemo, useSyncExternalStore } from "react";
import { resolveArticleListStyle } from "@/lib/articleListStyle.mjs";
import { reducedMotion } from "./usePanelMotion.js";

const wide = window.matchMedia("(min-width: 720px)");
function subscribeWidth(notify) {
  wide.addEventListener("change", notify);
  return () => wide.removeEventListener("change", notify);
}
const isWide = () => wide.matches;

export function useCardMode(style) {
  const expanded = useSyncExternalStore(subscribeWidth, isWide);
  return style === "cards" || resolveArticleListStyle(style, expanded ? "expanded" : "compact") === "cards";
}

// React 19 ref cleanup unobserves recycled Virtuoso rows. Remember article IDs,
// not DOM nodes, so scrolling back or closing the reader never replays a row.
export function useListMotion(scope) {
  return useMemo(() => {
    const seen = new Set();
    let observer;
    const skip = () => reducedMotion() || document.documentElement.dataset.nfPerf === "true";
    return (node) => {
      if (!node || !window.IntersectionObserver) return;
      const key = node.dataset.rowKey;
      if (seen.has(key) || skip()) return;
      observer ??= new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const row = entry.target;
          if (!entry.isIntersecting || !row.isConnected) continue;
          observer.unobserve(row);
          const id = row.dataset.rowKey;
          if (seen.has(id)) continue;
          seen.add(id);
        }
      }, { rootMargin: "0px 0px 40px" });
      observer.observe(node);
      return () => observer.unobserve(node);
    };
  }, [scope]);
}
