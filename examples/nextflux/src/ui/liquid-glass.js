// Production-hardened v2.3 Liquid Glass SVG feDisplacementMap rim refraction.
// Uses incremental addedNodes observation, runtimeForeground suspend, exact
// ::before face insets (0px offset), 4-tier perf gating, and immediate Canvas2D
// Skia backing-store release.

import { runtimeForeground } from "@/toolbox/foreground.js";
import { isReaderMoving } from "./readerMotion.js";

const NS = "http://www.w3.org/2000/svg";
const MIN_REGION = 1024;
const MAX_REGION = 2048;
const SPARE_MAPS = 4;

const TARGETS = [
  { selector: ".v2Bar .glassOrb", inset: 3, edge: 14, scale: 22 },
  { selector: ".v2Bar .glassPill", inset: { top: 3, right: 0, bottom: 3, left: 0 }, edge: 15, scale: 23 },
  { selector: ".v2Bar .scopeTitle", inset: { top: 3, right: 0, bottom: 3, left: 0 }, edge: 15, scale: 23 },
  { selector: ".v2Bar .searchInputWrap", inset: { top: 3, right: 0, bottom: 3, left: 0 }, edge: 15, scale: 23 },
  { selector: ".v2Bar .authorPill", inset: { top: 3, right: 0, bottom: 3, left: 0 }, edge: 13, scale: 20 },
  { selector: ".toolWrap .dock.glass", inset: 0, edge: 16, scale: 25 },
  { selector: ".toolWrap .speechBar.glass", inset: 0, edge: 14, scale: 21 },
];

const regionFor = (win) => Math.min(
  MAX_REGION,
  Math.max(MIN_REGION, Math.ceil(Math.max(win?.innerWidth || 0, win?.innerHeight || 0))),
);

export function lensSupported(win = window) {
  return Boolean(win.CSS?.supports?.("backdrop-filter", "url(#lg) blur(2px)"));
}

function resolveInset(inset) {
  if (typeof inset === "number") return { top: inset, right: inset, bottom: inset, left: inset };
  return { top: inset?.top || 0, right: inset?.right || 0, bottom: inset?.bottom || 0, left: inset?.left || 0 };
}

function edgeMap(doc, width, height, radius, edgeBand) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const canvas = doc.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const image = ctx.createImageData(w, h);
  const r = Math.min(radius, w / 2, h / 2);
  const edge = Math.min(edgeBand, Math.max(6, r || edgeBand), w / 2, h / 2);
  new Uint32Array(image.data.buffer).fill(
    new Uint32Array(new Uint8ClampedArray([128, 128, 128, 255]).buffer)[0],
  );
  const band = Math.ceil(Math.max(edge, r));
  for (let y = 0; y < h; y++) {
    const inner = y >= band && y < h - band;
    for (let x = 0; x < w; x++) {
      if (inner && x === band) x = Math.max(band, w - band);
      const px = x + 0.5;
      const py = y + 0.5;
      const cx = Math.min(Math.max(px, r), w - r);
      const cy = Math.min(Math.max(py, r), h - r);
      let nx = px - cx;
      let ny = py - cy;
      let depth;
      const corner = Math.hypot(nx, ny);
      if (corner > 0) {
        depth = r - corner;
        nx /= corner;
        ny /= corner;
      } else {
        depth = px; nx = -1; ny = 0;
        if (w - px < depth) { depth = w - px; nx = 1; ny = 0; }
        if (py < depth) { depth = py; nx = 0; ny = -1; }
        if (h - py < depth) { depth = h - py; nx = 0; ny = 1; }
      }
      const k = depth < edge ? (1 - Math.max(depth, 0) / edge) ** 2 : 0;
      if (!k) continue;
      const i = (y * w + x) * 4;
      image.data[i] = 128 - nx * k * 127;
      image.data[i + 1] = 128 - ny * k * 127;
    }
  }
  ctx.putImageData(image, 0, 0);
  const url = canvas.toDataURL();
  canvas.width = 0;
  canvas.height = 0;
  return url;
}

let activeController = null;

export function setLiquidGlassEnabled(enabled) {
  activeController?.setEnabled?.(Boolean(enabled));
}

export function installLiquidGlass({ doc = document, win = window, foreground = runtimeForeground } = {}) {
  if (!lensSupported(win) || typeof win.ResizeObserver !== "function") return null;
  const svg = doc.createElementNS(NS, "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none";
  svg.dataset.nfLens = "";
  doc.body.append(svg);

  const filters = new Map();
  const bound = new Map();
  let nextId = 0;
  let enabled = doc.documentElement?.dataset?.nfPerf !== "true"
    && (!doc.documentElement?.dataset?.nfPerfTier || doc.documentElement.dataset.nfPerfTier === "full");
  let suspended = Boolean(doc.hidden) || foreground?.get?.() === false;
  const transparency = win.matchMedia?.("(prefers-reduced-transparency: reduce)");
  const isActive = () => enabled && !suspended && !transparency?.matches;

  const filterFor = (key, width, height, radius, edgeBand, scale, region) => {
    if (filters.has(key)) return filters.get(key).id;
    const href = edgeMap(doc, width, height, radius, edgeBand);
    if (!href) return null;
    const id = `lg-lens-${nextId++}`;
    const filter = doc.createElementNS(NS, "filter");
    const attrs = {
      id,
      x: -region,
      y: -region,
      width: region * 2 + width,
      height: region * 2 + height,
      filterUnits: "userSpaceOnUse",
      primitiveUnits: "userSpaceOnUse",
      "color-interpolation-filters": "sRGB",
    };
    for (const [k, v] of Object.entries(attrs)) filter.setAttribute(k, String(v));
    const neutral = doc.createElementNS(NS, "feFlood");
    neutral.setAttribute("flood-color", "rgb(128,128,128)");
    neutral.setAttribute("result", "neutral");
    const image = doc.createElementNS(NS, "feImage");
    image.setAttribute("href", href);
    image.setAttribute("x", "0");
    image.setAttribute("y", "0");
    image.setAttribute("width", String(width));
    image.setAttribute("height", String(height));
    image.setAttribute("preserveAspectRatio", "none");
    image.setAttribute("result", "edge");
    const merge = doc.createElementNS(NS, "feMerge");
    merge.setAttribute("result", "map");
    for (const input of ["neutral", "edge"]) {
      const node = doc.createElementNS(NS, "feMergeNode");
      node.setAttribute("in", input);
      merge.append(node);
    }
    const displace = doc.createElementNS(NS, "feDisplacementMap");
    displace.setAttribute("in", "SourceGraphic");
    displace.setAttribute("in2", "map");
    displace.setAttribute("scale", String(scale));
    displace.setAttribute("xChannelSelector", "R");
    displace.setAttribute("yChannelSelector", "G");
    filter.append(neutral, image, merge, displace);
    svg.append(filter);
    filters.set(key, { id, node: filter });
    return id;
  };

  const prune = () => {
    for (const el of bound.keys()) {
      if (!el.isConnected) { resizes.unobserve(el); bound.delete(el); }
    }
    const used = new Set([...bound.values()].map((e) => e.key));
    let spare = [...filters.keys()].filter((k) => !used.has(k)).length - SPARE_MAPS;
    for (const [k, { node }] of filters) {
      if (spare <= 0) break;
      if (!used.has(k)) { node.remove(); filters.delete(k); spare -= 1; }
    }
  };

  const releaseFilters = () => {
    for (const [el, entry] of bound) {
      entry.key = null;
      el.style.removeProperty("--lg-lens");
    }
    for (const { node } of filters.values()) node.remove();
    filters.clear();
  };

  const update = (el) => {
    if (!isActive()) return;
    const entry = bound.get(el);
    if (!entry) return;
    const width = Math.round(el.offsetWidth - entry.inset.left - entry.inset.right);
    const height = Math.round(el.offsetHeight - entry.inset.top - entry.inset.bottom);
    if (width < 12 || height < 12) return;
    const radius = Math.round(Math.min(width / 2, height / 2));
    const region = regionFor(win);
    const key = `${width}x${height}r${radius}e${entry.edge}s${entry.scale}g${region}`;
    if (key === entry.key) return;
    const id = filterFor(key, width, height, radius, entry.edge, entry.scale, region);
    if (!id) return;
    entry.key = key;
    el.style.setProperty("--lg-lens", `url(#${id})`);
  };

  const isMoving = () => isReaderMoving();

  let moveTimer = 0;
  let idleId = 0;
  const scheduleDeferredFlush = () => {
    if (moveTimer || idleId || !isActive()) return;
    moveTimer = win.setTimeout(() => {
      moveTimer = 0;
      if (!isActive()) return;
      if (isMoving()) {
        scheduleDeferredFlush();
        return;
      }
      if (typeof win.requestIdleCallback === "function") {
        idleId = win.requestIdleCallback(() => {
          idleId = 0;
          if (!isActive()) return;
          if (isMoving()) {
            scheduleDeferredFlush();
            return;
          }
          if (!frame) frame = win.requestAnimationFrame(flush);
        }, { timeout: 250 });
      } else if (!frame) {
        frame = win.requestAnimationFrame(flush);
      }
    }, 60);
  };

  let resized = new Set();
  const resizes = new win.ResizeObserver((entries) => {
    if (isMoving()) {
      for (const entry of entries) resized.add(entry.target);
      scheduleDeferredFlush();
      return;
    }
    for (const entry of entries) update(entry.target);
    prune();
  });

  const ALL = TARGETS.map((t) => t.selector).join(", ");
  const bind = (el) => {
    if (bound.has(el)) return;
    const target = TARGETS.find((t) => el.matches(t.selector));
    if (!target) return;
    bound.set(el, {
      inset: resolveInset(target.inset),
      edge: target.edge,
      scale: target.scale,
      key: null,
    });
    resizes.observe(el);
    update(el);
  };
  const bindWithin = (root) => {
    if (root.matches?.(ALL)) bind(root);
    if (root.firstElementChild) for (const el of root.querySelectorAll(ALL)) bind(el);
  };

  let added = new Set();
  let removed = false;
  let frame = 0;
  const flush = () => {
    frame = 0;
    if (!isActive()) { added.clear(); resized.clear(); removed = false; return; }
    if (isMoving()) {
      scheduleDeferredFlush();
      return;
    }
    const roots = added;
    added = new Set();
    const resizedEls = resized;
    resized = new Set();
    if (removed) { removed = false; prune(); }
    for (const root of roots) {
      if (!root.isConnected) continue;
      let parent = roots.size > 1 ? root.parentElement : null;
      while (parent && !roots.has(parent)) parent = parent.parentElement;
      if (!parent) bindWithin(root);
    }
    if (resizedEls.size) {
      for (const el of resizedEls) {
        if (el.isConnected) update(el);
      }
      prune();
    }
  };

  const mutations = new win.MutationObserver((records) => {
    if (!isActive()) return;
    for (const rec of records) {
      if (rec.target === svg) continue;
      for (const n of rec.addedNodes) if (n.nodeType === 1) added.add(n);
      if (!removed) for (const n of rec.removedNodes) { if (n.nodeType === 1) { removed = true; break; } }
    }
    if (added.size || removed) {
      if (isMoving()) scheduleDeferredFlush();
      else if (!frame) frame = win.requestAnimationFrame(flush);
    }
  });

  const scan = () => {
    if (!isActive()) return;
    prune();
    bindWithin(doc.body);
    for (const el of bound.keys()) update(el);
    prune();
  };

  const syncActivity = () => {
    if (isActive()) {
      mutations.observe(doc.body, { childList: true, subtree: true });
      scan();
    } else {
      mutations.disconnect();
      if (frame) { win.cancelAnimationFrame(frame); frame = 0; }
      added.clear();
      resized.clear();
      removed = false;
      releaseFilters();
    }
  };

  const onVis = () => {
    const next = Boolean(doc.hidden) || foreground?.get?.() === false;
    if (next === suspended) return;
    suspended = next;
    syncActivity();
  };
  doc.addEventListener("visibilitychange", onVis);
  transparency?.addEventListener?.("change", syncActivity);
  const unsubFg = foreground?.listen?.((vis) => {
    const next = Boolean(doc.hidden) || !vis;
    if (next === suspended) return;
    suspended = next;
    syncActivity();
  });

  syncActivity();

  const controller = {
    scan,
    setEnabled(next) {
      const value = Boolean(next);
      if (value === enabled) return;
      enabled = value;
      syncActivity();
    },
    dispose() {
      if (activeController === controller) activeController = null;
      doc.removeEventListener("visibilitychange", onVis);
      transparency?.removeEventListener?.("change", syncActivity);
      unsubFg?.();
      mutations.disconnect();
      resizes.disconnect();
      if (frame) win.cancelAnimationFrame(frame);
      if (moveTimer) win.clearTimeout(moveTimer);
      if (idleId && typeof win.cancelIdleCallback === "function") win.cancelIdleCallback(idleId);
      releaseFilters();
      bound.clear();
      svg.remove();
    },
  };
  activeController = controller;
  return controller;
}
