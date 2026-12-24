import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { atom } from "nanostores";
import { createHighlightQueue } from "../src/reading/client.js";
import { createImageCache } from "../src/toolbox/imageCache.js";
import { decodeSettings, effectivePerformanceMode, settingsState } from "../src/stores/settingsStore.js";
import { hostPerformanceMode } from "../src/toolbox/foreground.js";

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

test("effectivePerformanceMode activates from either local setting or ToolBox host", () => {
  const origSettings = settingsState.get();
  const origHost = hostPerformanceMode.get();
  try {
    hostPerformanceMode.set(false);
    settingsState.set({ ...origSettings, performanceMode: false });
    assert.equal(effectivePerformanceMode.get(), false);

    hostPerformanceMode.set(true);
    assert.equal(effectivePerformanceMode.get(), true);

    hostPerformanceMode.set(false);
    assert.equal(effectivePerformanceMode.get(), false);

    settingsState.set({ ...origSettings, performanceMode: true });
    assert.equal(effectivePerformanceMode.get(), true);

    assert.equal(decodeSettings(JSON.stringify({ performanceMode: true })).performanceMode, true);
    assert.equal(decodeSettings(JSON.stringify({})).performanceMode, false);
  } finally {
    hostPerformanceMode.set(origHost);
    settingsState.set(origSettings);
  }
});

test("lens.js bounds SVG filter region and releases canvas backing store", () => {
  const src = readFileSync(new URL("../src/design/lens.js", import.meta.url), "utf8");
  assert.match(src, /MAX_REGION\s*=\s*2048/);
  assert.match(src, /SPARE_MAPS\s*=\s*2/);
  assert.match(src, /canvas\.width\s*=\s*0;\s*\n\s*canvas\.height\s*=\s*0;/);
  assert.match(src, /export function setLensEnabled/);
});

test("performance.css scopes blur stripping strictly to data-nf-perf=true", () => {
  const css = readFileSync(new URL("../src/design/performance.css", import.meta.url), "utf8");
  assert.match(css, /html\[data-nf-perf="true"\]/);
  assert.match(css, /backdrop-filter:\s*none\s*!important/);
});
