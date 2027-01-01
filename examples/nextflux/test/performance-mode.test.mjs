import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { atom } from "nanostores";
import { createHighlightQueue } from "../src/reading/client.js";
import { createImageCache } from "../src/toolbox/imageCache.js";
import {
  decodeSettings,
  effectivePerformanceMode,
  effectivePerformanceTier,
  normalizePerformanceTier,
  settingsState,
} from "../src/stores/settingsStore.js";
import { hostPerformanceMode, hostPerformanceTier } from "../src/toolbox/foreground.js";

test("highlight worker terminates when idle or backgrounded and respawns cleanly", async () => {
  const foreground = atom(true);
  let created = 0;
  let terminated = 0;
  const makeWorker = () => {
    created += 1;
    const listeners = new Map();
    return {
      addEventListener(type, fn) { listeners.set(type, fn); },
      removeEventListener(type) { listeners.delete(type); },
      postMessage(msg) {
        setTimeout(() => {
          listeners.get("message")?.({ data: { type: "highlight:result", id: msg.id, html: `<pre>${msg.code}</pre>` } });
        }, 5);
      },
      terminate() { terminated += 1; },
    };
  };

  const queue = createHighlightQueue({ createWorker: makeWorker, idleMs: 25, foreground });
  const results = [];
  queue.enqueue("const x = 1;", "js", (html) => results.push(html));
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(results, ["<pre>const x = 1;</pre>"]);
  assert.equal(created, 1);
  assert.equal(terminated, 1);

  // Respawns cleanly for the next code block and terminates immediately on background.
  queue.enqueue("const y = 2;", "js", (html) => results.push(html));
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(created, 2);
  assert.equal(terminated, 1);
  foreground.set(false);
  assert.equal(terminated, 2);
  queue.dispose();
});

test("image cache setLimits tightens and evicts idle entries immediately", async () => {
  const foreground = atom(true);
  const revoked = [];
  const cache = createImageCache({
    foreground,
    load: async (url) => new Blob([url]),
    createUrl: (blob) => `blob:${blob.size}`,
    revokeUrl: (url) => revoked.push(url),
  });
  const handles = ["a", "bb", "ccc", "dddd"].map((k) => cache.acquire(k));
  await Promise.all(handles.map((h) => h.promise));
  handles.forEach((h) => h.release());
  assert.deepEqual(revoked, []);

  cache.setLimits({ maxIdle: 2, maxIdleBytes: 100, idleMs: 4000 });
  assert.deepEqual(revoked, ["blob:1", "blob:2"]);
  cache.clear();
});

test("effectivePerformanceTier follows host across all 4 tiers and supports local overrides", () => {
  const origSettings = settingsState.get();
  const origHostMode = hostPerformanceMode.get();
  const origHostTier = hostPerformanceTier.get();
  try {
    hostPerformanceMode.set(false);
    hostPerformanceTier.set("full");
    settingsState.set({ ...origSettings, performanceTier: "follow", performanceMode: false });
    assert.equal(effectivePerformanceTier.get(), "full");
    assert.equal(effectivePerformanceMode.get(), false);

    // Host switches through all 4 tiers while NextFlux follows host.
    hostPerformanceTier.set("frosted");
    assert.equal(effectivePerformanceTier.get(), "frosted");
    assert.equal(effectivePerformanceMode.get(), false);

    hostPerformanceTier.set("light");
    hostPerformanceMode.set(true);
    assert.equal(effectivePerformanceTier.get(), "light");
    assert.equal(effectivePerformanceMode.get(), true);

    hostPerformanceTier.set("extreme");
    hostPerformanceMode.set(true);
    assert.equal(effectivePerformanceTier.get(), "extreme");
    assert.equal(effectivePerformanceMode.get(), true);

    // Local explicit choice overrides host in either direction.
    settingsState.set({ ...origSettings, performanceTier: "full", performanceMode: false });
    assert.equal(effectivePerformanceTier.get(), "full");
    assert.equal(effectivePerformanceMode.get(), false);

    settingsState.set({ ...origSettings, performanceTier: "frosted", performanceMode: false });
    assert.equal(effectivePerformanceTier.get(), "frosted");
    assert.equal(effectivePerformanceMode.get(), false);

    // Legacy host boolean without tier still maps to light.
    settingsState.set({ ...origSettings, performanceTier: "follow", performanceMode: false });
    hostPerformanceTier.set("full");
    hostPerformanceMode.set(true);
    assert.equal(effectivePerformanceTier.get(), "light");
    assert.equal(effectivePerformanceMode.get(), true);

    // Legacy local boolean decode & migration.
    assert.equal(decodeSettings(JSON.stringify({ performanceMode: true })).performanceTier, "light");
    assert.equal(decodeSettings(JSON.stringify({ performanceMode: true })).performanceMode, true);
    assert.equal(decodeSettings(JSON.stringify({})).performanceTier, "follow");
    assert.equal(decodeSettings(JSON.stringify({})).performanceMode, false);
    assert.equal(decodeSettings(JSON.stringify({ performanceTier: "frosted" })).performanceTier, "frosted");
    assert.equal(decodeSettings(JSON.stringify({ performanceTier: "frosted" })).performanceMode, false);
    assert.equal(decodeSettings(JSON.stringify({ performanceTier: "extreme" })).performanceTier, "extreme");
    assert.equal(decodeSettings(JSON.stringify({ performanceTier: "extreme" })).performanceMode, true);
    assert.equal(normalizePerformanceTier("bogus", false), "follow");
    assert.equal(normalizePerformanceTier("bogus", true), "light");
  } finally {
    hostPerformanceTier.set(origHostTier);
    hostPerformanceMode.set(origHostMode);
    settingsState.set(origSettings);
  }
});

// 2.1.x moved the lens runtime from src/design/lens.js to src/ui/liquid-glass.js.
test("lens.js bounds SVG filter region and releases canvas backing store", () => {
  const src = readFileSync(new URL("../src/ui/liquid-glass.js", import.meta.url), "utf8");
  assert.match(src, /MAX_REGION\s*=\s*2048/);
  assert.match(src, /SPARE_MAPS\s*=\s*4/);
  assert.match(src, /canvas\.width\s*=\s*0;\s*\n\s*canvas\.height\s*=\s*0;/);
  assert.match(src, /export function setLiquidGlassEnabled/);
});

// The performance tiers live in src/ui/v2.css after the v2 UI redesign.
test("performance.css defines valid frosted blur, solid light surfaces, and zero-motion extreme tier", () => {
  const css = readFileSync(new URL("../src/ui/v2.css", import.meta.url), "utf8");
  assert.match(css, /html\[data-nf-perf-tier="frosted"\]/);
  assert.match(css, /blur\(12px\)/);
  assert.doesNotMatch(css, /html\[data-nf-perf-tier="frosted"\][^}]*--ds-lens:\s*none/);
  assert.match(css, /html\[data-nf-perf="true"\]/);
  assert.match(css, /backdrop-filter:\s*none\s*!important/);
  assert.match(css, /html\[data-nf-perf-tier="extreme"\]/);
  assert.match(css, /transition-duration:\s*0ms\s*!important/);
});
