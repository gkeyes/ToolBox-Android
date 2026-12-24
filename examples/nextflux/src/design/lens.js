// Liquid-glass edge refraction for the floating chrome.
//
// The design boards bend whatever is behind a glass capsule near its rim:
// `backdrop-filter: url(#lens) blur(2px) saturate(180%) brightness(1.05)`,
// where the SVG filter is an feDisplacementMap driven by an edge map. The map
// depends on the element's size and corner radius, so this module draws one
// per size (on a canvas, once), keeps it in a hidden <svg>, and points the
// element's `--nf-lens` at it. ios27.css reads `var(--nf-lens, blur(12px))`:
// without this module, or on an engine that can't take url() in
// backdrop-filter, the chrome stays frosted glass.

import { runtimeForeground } from "../toolbox/foreground.js";

const NS = "http://www.w3.org/2000/svg";
const EDGE = 16; // px of rim that bends
const SCALE = 21; // displacement strength, as on the boards (lens 38 × 0.55)
// Keep the filter region large enough to cover the viewport without forcing
// Skia/Chromium to back an 8192x8192 GPU scratch surface per control.
const MIN_REGION = 1024;
const MAX_REGION = 2048;
const SPARE_MAPS = 2; // unused edge maps kept for sizes that come back
const regionFor = (win) => Math.min(
  MAX_REGION,
  Math.max(MIN_REGION, Math.ceil(Math.max(win?.innerWidth || 0, win?.innerHeight || 0))),
);

// What gets a lens, and the inset of the painted disc inside the element
// (the close button paints its 44px disc on ::before, 2px inside a 48px target).
const TARGETS = [
  { selector: '.article-list-header > [data-sidebar="trigger"]' },
  { selector: ".article-list-inline-tabs .tabs__list" },
  { selector: ".article-list-scoped-tabs .tabs__list" },
  { selector: ".article-list-actions" },
  { selector: ".article-list-indicator" },
  { selector: ".action-buttons .reader-dock" },
  { selector: ".action-buttons .reader-speech-slot" },
  { selector: ".action-buttons .reader-topbar-row .nextflux-close-button", inset: 2 },
  { selector: ".nextflux-gallery-share-button" },
  { selector: ".PhotoView-Slider__BannerRight > .PhotoView-Slider__toolbarIcon" },
  // Standalone glass buttons (design/glass-buttons.css). Inside sheets and
  // dialogs a url() filter drops the blur in Chromium, so they stay frosted there.
  { selector: ".button:is(.button--primary, .button--secondary, .button--tertiary, .button--danger):not(.nf-set-row)", outside: ".nextflux-modal-surface, .toolbox-link-dialog, .dropdown__popover, .popover, .reader-speech-slot, .reader-dock, .article-list-actions" },
];

export function lensSupported(win = window) {
  return Boolean(win.CSS?.supports?.("backdrop-filter", "url(#nf) blur(2px)"));
}

// Edge displacement map: mid-grey (no shift) inside, pushing inwards along the
// rim's normal over the last EDGE px, strongest at the edge.
export function edgeMap(doc, width, height, radius) {
  const canvas = doc.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const image = context.createImageData(width, height);
  const edge = Math.min(EDGE, radius || EDGE, height / 2, width / 2);
  // Everything deeper than the rim (and clear of the corners) is neutral grey:
  // fill it in one go and only work out the rim band. Panels are as large as
  // the screen, so walking every pixel cost ~100ms per sheet on a desktop.
  new Uint32Array(image.data.buffer).fill(new Uint32Array(new Uint8ClampedArray([128, 128, 128, 255]).buffer)[0]);
  const band = Math.ceil(Math.max(edge, radius));
  for (let y = 0; y < height; y++) {
    const inner = y >= band && y < height - band;
    for (let x = 0; x < width; x++) {
      if (inner && x === band) x = Math.max(band, width - band);
      const px = x + 0.5;
      const py = y + 0.5;
      // Distance to the rounded-rect edge and the outward normal there.
      const cx = Math.min(Math.max(px, radius), width - radius);
      const cy = Math.min(Math.max(py, radius), height - radius);
      let nx = px - cx;
      let ny = py - cy;
      let depth;
      const corner = Math.hypot(nx, ny);
      if (corner > 0) {
        depth = radius - corner;
        nx /= corner;
        ny /= corner;
      } else {
        // On a straight side: the nearest side gives depth and normal
        // (ties go to the earlier of left, right, top, bottom).
        depth = px; nx = -1; ny = 0;
        if (width - px < depth) { depth = width - px; nx = 1; ny = 0; }
        if (py < depth) { depth = py; nx = 0; ny = -1; }
        if (height - py < depth) { depth = height - py; nx = 0; ny = 1; }
      }
      const k = depth < edge ? (1 - Math.max(depth, 0) / edge) ** 2 : 0;
      if (!k) continue;
      const i = (y * width + x) * 4;
      image.data[i] = 128 - nx * k * 127;
      image.data[i + 1] = 128 - ny * k * 127;
    }
  }
  context.putImageData(image, 0, 0);
  const url = canvas.toDataURL();
  // Release the temporary Canvas2D Skia backing store immediately.
  canvas.width = 0;
  canvas.height = 0;
  return url;
}

let activeLensController = null;
let activeGlassPressController = null;

export function setLensEnabled(enabled) {
  activeLensController?.setEnabled?.(Boolean(enabled));
}

export function setGlassPressEnabled(enabled) {
  activeGlassPressController?.setEnabled?.(Boolean(enabled));
}

export function installLens({ doc = document, win = window, foreground = runtimeForeground } = {}) {
  if (!lensSupported(win) || typeof win.ResizeObserver !== "function") return null;
  const svg = doc.createElementNS(NS, "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none";
  svg.dataset.nfLens = "";
  doc.body.append(svg);

  const filters = new Map(); // geometry key -> { id, node }
  const bound = new Map(); // element -> { inset, key }
  let nextId = 0;
  let enabled = doc.documentElement?.dataset?.nfPerf !== "true"
    && (!doc.documentElement?.dataset?.nfPerfTier || doc.documentElement.dataset.nfPerfTier === "full");
  let suspended = Boolean(doc.hidden) || foreground?.get?.() === false;
  const isActive = () => enabled && !suspended;

  const filterFor = (key, width, height, radius) => {
    if (filters.has(key)) return filters.get(key).id;
    const href = edgeMap(doc, width, height, radius);
    if (!href) return null;
    const id = `nf-lens-${nextId++}`;
    const region = regionFor(win);
    const filter = doc.createElementNS(NS, "filter");
    // The region covers the viewport around the element and the map sits on
    // neutral grey: Chromium leaves any backdrop outside the region unfiltered
    // (losing the blur too), and inside some overlays its filter space doesn't
    // start at the element.
    const attrs = { id, x: -region, y: -region, width: region * 2 + width, height: region * 2 + height, filterUnits: "userSpaceOnUse", primitiveUnits: "userSpaceOnUse", "color-interpolation-filters": "sRGB" };
    for (const [name, value] of Object.entries(attrs)) filter.setAttribute(name, String(value));
    const neutral = doc.createElementNS(NS, "feFlood");
    for (const [name, value] of Object.entries({ "flood-color": "rgb(128,128,128)", result: "neutral" })) neutral.setAttribute(name, String(value));
    const image = doc.createElementNS(NS, "feImage");
    for (const [name, value] of Object.entries({ href, x: 0, y: 0, width, height, preserveAspectRatio: "none", result: "edge" })) image.setAttribute(name, String(value));
    const merge = doc.createElementNS(NS, "feMerge");
    merge.setAttribute("result", "map");
    for (const input of ["neutral", "edge"]) {
      const node = doc.createElementNS(NS, "feMergeNode");
      node.setAttribute("in", input);
      merge.append(node);
    }
    const displace = doc.createElementNS(NS, "feDisplacementMap");
    for (const [name, value] of Object.entries({ in: "SourceGraphic", in2: "map", scale: SCALE, xChannelSelector: "R", yChannelSelector: "G" })) displace.setAttribute(name, String(value));
    // Cache the geometry only. SourceGraphic keeps sampling the moving backdrop.
    filter.append(neutral, image, merge, displace);
    svg.append(filter);
    filters.set(key, { id, node: filter });
    return id;
  };

  // Drop elements that left the page and the oldest maps no element uses any
  // more, so resizing (split screen, font size) doesn't pile up filters.
  const prune = () => {
    for (const element of bound.keys()) {
      if (!element.isConnected) { resizes.unobserve(element); bound.delete(element); }
    }
    // A few unused maps stay: the filter capsule changes width with every
    // tab switch and redrawing its map (a canvas toDataURL) each time cost
    // ~20ms per switch at 4x CPU throttling.
    const used = new Set([...bound.values()].map((entry) => entry.key));
    let spare = [...filters.keys()].filter((key) => !used.has(key)).length - SPARE_MAPS;
    for (const [key, { node }] of filters) {
      if (spare <= 0) break;
      if (!used.has(key)) { node.remove(); filters.delete(key); spare -= 1; }
    }
  };

  const releaseFilters = () => {
    for (const [element, entry] of bound) {
      entry.key = null;
      element.style.removeProperty("--nf-lens");
    }
    for (const { node } of filters.values()) node.remove();
    filters.clear();
  };

  const update = (element) => {
    if (!isActive()) return;
    const entry = bound.get(element);
    if (!entry) return;
    // Layout size, not getBoundingClientRect: a sheet or alert measured while
    // it scales in would get a map smaller than itself, and Chromium leaves the
    // backdrop outside the filter region unfiltered (no blur at all there).
    const width = element.offsetWidth - entry.inset * 2;
    const height = element.offsetHeight - entry.inset * 2;
    if (width < 8 || height < 8) return;
    const style = win.getComputedStyle(element, entry.inset ? "::before" : null);
    const radius = Math.round(Math.min(parseFloat(style.borderTopLeftRadius) || 0, width / 2, height / 2));
    const key = `${width}x${height}r${radius}`;
    if (key === entry.key) return;
    const id = filterFor(key, width, height, radius);
    if (!id) return;
    entry.key = key;
    element.style.setProperty("--nf-lens", `url(#${id})`);
  };

  const resizes = new win.ResizeObserver((entries) => {
    for (const entry of entries) update(entry.target);
    prune();
  });
  const bind = (element) => {
    if (bound.has(element)) return;
    const target = TARGETS.find(({ selector }) => element.matches(selector));
    if (!target || (target.outside && element.closest(target.outside))) return;
    bound.set(element, { inset: target.inset ?? 0, key: null });
    resizes.observe(element);
  };
  const ALL = TARGETS.map(({ selector }) => selector).join(", ");
  // Only the nodes that were added are searched, never the whole document:
  // a long article mounts in many small batches and none of it is chrome.
  const bindWithin = (root) => {
    if (root.matches?.(ALL)) bind(root);
    if (root.firstElementChild) for (const element of root.querySelectorAll(ALL)) bind(element);
  };
  const scan = () => {
    if (!isActive()) return;
    prune();
    bindWithin(doc.body);
    for (const element of bound.keys()) update(element);
    prune();
  };

  let added = new Set();
  let removed = false;
  let frame = 0;
  const flush = () => {
    frame = 0;
    const roots = added;
    added = new Set();
    if (!isActive()) { removed = false; return; }
    if (removed) { removed = false; prune(); }
    for (const root of roots) {
      if (!root.isConnected) continue;
      // React may append both a parent and its children before the next paint.
      let parent = roots.size > 1 ? root.parentElement : null;
      while (parent && !roots.has(parent)) parent = parent.parentElement;
      if (!parent) bindWithin(root);
    }
  };
  const mutations = new win.MutationObserver((records) => {
    if (!isActive()) return;
    for (const record of records) {
      // Filter definitions and text replacements never introduce controls.
      if (record.target === svg) continue;
      for (const node of record.addedNodes) if (node.nodeType === 1) added.add(node);
      if (!removed) for (const node of record.removedNodes) {
        if (node.nodeType === 1) { removed = true; break; }
      }
    }
    if (!frame && (added.size || removed)) frame = win.requestAnimationFrame(flush);
  });

  const syncActivity = () => {
    if (isActive()) {
      mutations.observe(doc.body, { childList: true, subtree: true });
      scan();
    } else {
      mutations.disconnect();
      if (frame) { win.cancelAnimationFrame(frame); frame = 0; }
      added.clear();
      removed = false;
      releaseFilters();
    }
  };
  const onVisibility = () => {
    const nextSuspended = Boolean(doc.hidden) || foreground?.get?.() === false;
    if (nextSuspended === suspended) return;
    suspended = nextSuspended;
    syncActivity();
  };
  doc.addEventListener("visibilitychange", onVisibility);
  const unsubForeground = foreground?.listen?.((visible) => {
    const nextSuspended = Boolean(doc.hidden) || !visible;
    if (nextSuspended === suspended) return;
    suspended = nextSuspended;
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
      if (activeLensController === controller) activeLensController = null;
      doc.removeEventListener("visibilitychange", onVisibility);
      unsubForeground?.();
      mutations.disconnect();
      resizes.disconnect();
      if (frame) win.cancelAnimationFrame(frame);
      releaseFilters();
      bound.clear();
      svg.remove();
    },
  };
  activeLensController = controller;
  return controller;
}

// Press state for the glass buttons: where the finger is (the sheen follows
// it) and a data-nf-pressed flag, from touch as well as pointer events, since
// some Android WebViews deliver no pointer events for a touch.
const PRESSABLE = ".button:not(.nf-set-row), .nextflux-close-button, .tabs__tab, .switch, .nf-board-chip, .nf-board-cite";
const DISABLED = ':disabled, [data-disabled="true"], [aria-disabled="true"]';
export function installGlassPress({ doc = document } = {}) {
  const win = doc.defaultView;
  let enabled = doc.documentElement?.dataset?.nfPerf !== "true";
  let pressed = null;
  let frame = null;
  let x, y;
  const place = (element, x, y, rect = element.getBoundingClientRect()) => {
    const gx = Math.round(x - rect.left) + "px";
    const gy = Math.round(y - rect.top) + "px";
    if (element.style.getPropertyValue("--nf-gx") !== gx) element.style.setProperty("--nf-gx", gx);
    if (element.style.getPropertyValue("--nf-gy") !== gy) element.style.setProperty("--nf-gy", gy);
  };
  const release = () => {
    if (frame !== null) win.cancelAnimationFrame(frame);
    frame = null;
    if (pressed) delete pressed.dataset.nfPressed;
    pressed = null;
  };
  const start = (event) => {
    if (!enabled) return;
    const point = event.touches ? event.touches[0] : event;
    const element = event.target?.closest?.(PRESSABLE);
    if (event.touches?.length > 1) return release();
    if (!point || !element) return;
    // Chromium can deliver pointerdown and touchstart for one contact.
    if (event.touches && pressed === element) return;
    release();
    if (element.matches(DISABLED) || element.querySelector(":scope > input:disabled")) return;
    pressed = element;
    // Measure before flagging the press, so the read uses the layout that is
    // already there instead of forcing a style pass for the new flag.
    place(element, point.clientX, point.clientY);
    element.dataset.nfPressed = "true";
  };
  const paintMove = () => {
    frame = null;
    if (!pressed?.isConnected) return release();
    const rect = pressed.getBoundingClientRect();
    if (x < rect.left - 24 || x > rect.right + 24 || y < rect.top - 24 || y > rect.bottom + 24) {
      release();
      return;
    }
    place(pressed, x, y, rect);
  };
  const move = (event) => {
    if (!pressed) return;
    const point = event.touches ? event.touches[0] : event;
    if (!point) return;
    // Coalesce pointer/touch samples without deferring press or release.
    x = point.clientX;
    y = point.clientY;
    frame ??= win.requestAnimationFrame(paintMove);
  };
  const options = { capture: true, passive: true };
  const listeners = [
    ["touchstart", start], ["touchmove", move], ["touchend", release], ["touchcancel", release],
    ["pointerdown", start], ["pointermove", move], ["pointerup", release], ["pointercancel", release],
  ];
  // A mouse released outside the page sends no pointerup here.
  const leave = (event) => { if (!event.relatedTarget) release(); };
  listeners.push(["pointerout", leave]);
  // How the reader last interacted: a tap can leave a control marked
  // focus-visible, so compact-controls.css hides focus rings after touch and
  // shows them again once a key is pressed.
  const root = doc.documentElement;
  const setInput = (type) => {
    if (root.dataset.nfInput !== type) root.dataset.nfInput = type;
  };
  const pointerInput = (event) => { if (event.pointerType) setInput(event.pointerType); };
  // System back dispatches its own Escape to close the top overlay.
  const typed = (event) => { if (event.isTrusted) setInput("keyboard"); };
  // Removing an overlay can fire pointerover under a stationary mouse.
  // Keep touch mode through focus restoration until the pointer actually moves.
  listeners.push(["touchstart", () => setInput("touch")], ["pointerdown", pointerInput],
    ["pointermove", pointerInput], ["keydown", typed]);
  listeners.push(["visibilitychange", () => { if (doc.hidden) release(); }]);
  for (const [type, handler] of listeners) doc.addEventListener(type, handler, options);
  win?.addEventListener("blur", release);
  const controller = {
    setEnabled(next) {
      enabled = Boolean(next);
      if (!enabled) release();
    },
  };
  activeGlassPressController = controller;
  return () => {
    if (activeGlassPressController === controller) activeGlassPressController = null;
    for (const [type, handler] of listeners) doc.removeEventListener(type, handler, options);
    win?.removeEventListener("blur", release);
    release();
  };
}
