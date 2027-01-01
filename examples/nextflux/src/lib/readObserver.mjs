// Intersection establishes exposure. Only a forward scroll may consume it:
// layout changes and virtual row disposal also produce non-intersecting entries.
export function createReadObserver({ getRoot, onRead, threshold = 0.2, Observer = globalThis.IntersectionObserver }) {
  const records = new Map();
  const visible = new Set();
  let root, observer, lastTop = 0;

  function consume(element) {
    const article = records.get(element);
    if (!article) return;
    records.delete(element);
    visible.delete(element);
    observer.unobserve(element);
    onRead(article);
  }

  // Capture runs before Virtuoso's scroll handler can recycle the previous
  // viewport, even when one fling exceeds the entire overscan buffer.
  function onScroll(event) {
    if (event.target !== root || root !== getRoot() || !root.isConnected) return;
    const top = Math.max(0, root.scrollTop);
    const delta = top - lastTop;
    lastTop = top;
    if (delta <= 0 || !root.clientHeight || !visible.size) return;
    const edge = root.getBoundingClientRect().top + root.clientTop;
    const crossed = [];
    for (const element of visible) {
      if (!root.contains(element)) continue;
      const rect = element.getBoundingClientRect();
      const bottom = rect.bottom - edge;
      if (rect.height > 0 && bottom <= 0 && bottom + delta > 0) crossed.push(element);
    }
    for (const element of crossed) consume(element);
  }

  function disconnect() {
    root?.removeEventListener?.("scroll", onScroll, true);
    observer?.disconnect();
    observer = null;
    visible.clear();
  }

  function refresh() {
    const next = getRoot?.() ?? null;
    if (next === root && observer) return;
    disconnect();
    root = next;
    if (!records.size || (getRoot && !root)) return;
    lastTop = Math.max(0, root?.scrollTop || 0);
    const current = new Observer((entries) => {
      if (observer !== current || (getRoot && getRoot() !== root)) return;
      for (const entry of entries) {
        const { target, rootBounds, boundingClientRect: rect } = entry;
        if (!records.has(target)) continue;
        if (!rootBounds || rootBounds.height === 0 || target.isConnected === false) {
          visible.delete(target);
        } else if (entry.isIntersecting) {
          if (entry.intersectionRatio == null || entry.intersectionRatio >= threshold) visible.add(target);
        } else if (root?.addEventListener) {
          visible.delete(target);
        } else if (visible.has(target) && (rect.bottom ?? rect.top) < rootBounds.top) {
          // Standalone observers without an element scroller use IO alone.
          consume(target);
        }
      }
    }, { root, threshold: [0, threshold] });
    observer = current;
    root?.addEventListener?.("scroll", onScroll, { capture: true, passive: true });
    for (const element of records.keys()) observer.observe(element);
  }

  return {
    observe(element, article) {
      if (!element || typeof Observer !== "function") return () => {};
      if (records.get(element)?.id !== article.id) visible.delete(element);
      records.set(element, article);
      const previous = observer;
      refresh();
      if (previous && previous === observer) observer.observe(element);
      return () => {
        if (records.get(element) !== article) return;
        records.delete(element);
        visible.delete(element);
        observer?.unobserve(element);
      };
    },
    refresh,
    reset() { disconnect(); refresh(); },
    dispose() { disconnect(); records.clear(); root = null; },
  };
}
